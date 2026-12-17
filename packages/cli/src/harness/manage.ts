import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod/v4'
import {
  available, executable, fragments, type Host, hosts, invalid, invocation, type Launch, launcher, location,
  type Options, paths, type Role, select, settings, type Settings,
} from './adapter'
import { applyChanges, type Change, digest, fits, readFile, receiptRoot, safeFailure, withInstallLock } from './files'
import { readHistory } from '../activity/historyStore'
import { directory, stat } from '../workspace/files'
import { edit, insertions } from './edit'
import { CliError } from '../cliError'

export type Action = 'ls' | 'doctor' | 'install' | 'repair' | 'uninstall'
const both: Role[] = ['activity', 'mcp']
const entry = z.strictObject({
  path: z.string(), created: z.boolean(), setup: settings,
  tb: z.strictObject({ command: z.string(), args: z.array(z.string()).max(1) }),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  undo: z.strictObject({
    ranges: z.array(z.tuple([z.int().nonnegative(), z.int().positive()])).max(48),
    before: z.string(), after: z.string(),
  }).optional(),
})
const receipt = z.strictObject({
  version: z.literal(1), owner: z.string(),
  activity: entry.optional(), mcp: entry.optional(),
})
type Entry = z.infer<typeof entry>
type Receipt = z.infer<typeof receipt>

// An untouched file can be restored byte for byte without saving even a
// partial copy of a user's settings. Otherwise use a structural removal.
function restore(saved: Entry, text: string | undefined, fallback: string | undefined) {
  if (!saved.undo || !text || digest(text) !== saved.undo.after) return fallback
  let base = text
  for (const [offset, length] of saved.undo.ranges.slice().reverse()) {
    base = base.slice(0, offset) + base.slice(offset + length)
  }
  return digest(base) === saved.undo.before ? base : fallback
}

function load(text: string | undefined, owner: string): Receipt {
  if (text === undefined) return { version: 1, owner }
  const data = receipt.parse(JSON.parse(text))
  if (data.owner !== owner) throw new CliError('Harness record does not match this location.', 'conflict')
  return data
}

function hostNames(name?: string): Host[] {
  if (!name) return [...hosts]
  const host = z.enum(hosts).safeParse(name)
  if (!host.success) invalid('Choose codex, claude, pi or agy.')
  return [host.data]
}

interface Step {
  change: 'none' | 'add' | 'remove' | 'repair' | 'update' | 'blocked'
  launch?: Launch
  mode?: 'announce-only' | 'history' | 'history+announce'
  observed?: { count: number, latest?: string }
  path: string
  reason?: string
  role: Role
  status: string
}

function mode(setup: Settings) {
  return setup.announceOnly ? 'announce-only' : setup.announce ? 'history+announce' : 'history'
}

function observations(host: Host, setup: Settings) {
  const items = readHistory(setup.workspace).events.filter(item => item.source === host && item.project === setup.project)
  return { count: items.length, latest: items[0]?.updatedAt }
}

interface Plan {
  action: Action
  approval?: string
  blocked: boolean
  changes: Change[]
  items: { host: Host, program?: string, steps: Step[] }[]
  root: string
  scope: string
}

function plan(action: Action, name: string | undefined, opts: Options, tb: Launch): Plan {
  const inspect = action === 'ls' || action === 'doctor'
  if (name && opts.all) invalid('Choose one host or --all.')
  if (!inspect && !name && !opts.all) invalid('Specify a host or --all.')
  const where = location(opts, action === 'uninstall' || inspect)
  const selected = action === 'install' ? select(opts, where) : undefined
  const roles = selected?.roles ?? (opts.activity || opts.mcp
    ? both.filter(role => role === 'activity' ? opts.activity : opts.mcp)
    : both)
  const summary: Plan = { action, scope: where.scope, root: where.root, items: [], changes: [], blocked: false }
  const observationsForApproval: unknown[] = [directory(where.root)]
  const targets = new Set<string>()
  for (const host of hostNames(name)) {
    const program = executable(host)
    const owner = digest([where.scope, where.root, host])
    const record = readFile(join(receiptRoot(), host + '-' + where.scope + '-' + owner + '.json'))
    if (!inspect && opts.all && (action === 'install' ? !program : !record.text)) continue
    const data = load(record.text, owner)
    const otherScope = where.scope === 'global' ? 'project' : 'global'
    const overlaps = new Set<Role>()
    if ((action === 'install' || action === 'repair') && stat(receiptRoot())) {
      const prefix = host + '-' + otherScope + '-'
      for (const file of readdirSync(receiptRoot())) {
        if (!file.startsWith(prefix) || !/^[a-f0-9]{64}\.json$/.test(file.slice(prefix.length))) continue
        const sibling = load(readFile(join(receiptRoot(), file)).text, file.slice(prefix.length, -5))
        for (const key of both) if (sibling[key]) overlaps.add(key)
      }
    }
    const target = paths(host, where)
    const steps: Step[] = []
    summary.items.push({ host, program, steps })
    observationsForApproval.push(record)
    for (const role of roles) {
      const path = target[role]
      if (targets.has(path)) throw new CliError('Multiple hosts target the same configuration file.', 'conflict')
      targets.add(path)
      const saved = data[role]
      const step: Step = { path, role, status: 'unmanaged', change: 'none' }
      steps.push(step)
      const block = (reason: string) => {
        step.status = 'conflict'
        step.change = 'blocked'
        step.reason = reason
        summary.blocked = true
      }
      if (saved && saved.path !== path) {
        block('Host settings directory changed. Restore the original directory first.')
        continue
      }
      if (!saved && !selected) continue
      if (overlaps.has(role)) {
        block('This feature is already managed in ' + otherScope + ' scope. Avoid duplicate hooks and overlapping grants.')
        continue
      }
      const before = readFile(path)
      observationsForApproval.push(before)
      const current = saved && invocation(saved.tb, role, host, saved.setup)
      const owned = current && fragments(host, role, current)
      if (saved && current && owned) {
        if (role === 'activity') step.mode = mode(saved.setup)
        if (digest(owned) !== saved.digest) {
          block('Adapter definition changed. Review with the original CLI version.')
          continue
        }
        step.launch = current
        const check = edit(before.text, owned, 'inspect')
        if (check.state === 'conflict') {
          block('Managed settings changed or the file cannot be safely edited. Check the original entry.')
          continue
        }
        step.status = check.state === 'present' ? 'configured' : check.state === 'absent' ? 'missing' : 'partial'
        if (!available(saved.tb)) step.status = 'launcher-missing'
        if (role === 'mcp' && saved.setup.history && saved.setup.workspace !== where.manifest?.workspace) {
          step.status = 'label-mismatch'
        }
        if (action === 'doctor' && role === 'activity' && !saved.setup.announceOnly) {
          step.observed = observations(host, saved.setup)
        }
      }
      if (inspect) continue
      if (action === 'uninstall') {
        if (!saved || !owned) continue
        const result = edit(before.text, owned, 'uninstall')
        if (result.state === 'conflict') {
          block('Cannot remove only the managed settings.')
          continue
        }
        const removeFile = saved.created && before.text === edit(undefined, owned, 'install').text
        const after = removeFile ? undefined : restore(saved, before.text, result.text)
        if (after !== before.text) summary.changes.push({ before, after })
        delete data[role]
        step.change = 'remove'
        continue
      }

      if (!program) {
        block('Host not found on PATH.')
        continue
      }
      // --all fills gaps. An existing opt-in (or opt-out) belongs to that
      // host. Only a targeted install can change its collection or grants.
      const setup = saved && opts.all ? saved.setup : selected?.setup ?? saved!.setup
      if (selected && saved && opts.all && digest(invocation(saved.tb, role, host, selected.setup)) !== digest(current)) {
        step.reason = 'Keeping this host’s existing choices. Use a single-host install to change them.'
      }
      if (role === 'mcp' && setup.history && setup.workspace !== where.manifest?.workspace) {
        block('Workspace label changed. Check .tbconfig and the approved history label.')
        continue
      }
      const call = invocation(tb, role, host, setup)
      if (role === 'activity') step.mode = mode(setup)
      step.launch = call
      const desired = fragments(host, role, call)
      const next: Entry = { path, setup, tb, digest: digest(desired), created: saved?.created ?? before.text === undefined }
      let base = before.text
      if (saved && saved.digest !== next.digest && owned) {
        const removed = edit(base, owned, 'uninstall')
        if (removed.state === 'conflict') {
          block('Cannot replace modified settings.')
          continue
        }
        base = restore(saved, before.text, removed.text)
        step.change = 'update'
      }
      const result = edit(base, desired, saved ? 'repair' : 'install')
      if (result.state === 'conflict' || ((!saved || step.change === 'update') && result.state !== 'absent')) {
        block('Existing entry is not owned by this installation. Review it before installing.')
        continue
      }
      if (step.change !== 'update' && saved && result.state === 'present') continue
      if (result.text !== undefined && !fits(path, result.text)) {
        block('The resulting settings would exceed the 8 MiB file limit.')
        continue
      }
      if (result.text === undefined || edit(result.text, desired, 'inspect').state !== 'present') {
        block('Cannot verify the proposed settings.')
        continue
      }
      if (step.change === 'none') step.change = saved ? 'repair' : 'add'
      if (base !== undefined && !next.created) {
        const ranges = insertions(base, desired)
        if (ranges) next.undo = { ranges, before: digest(base), after: digest(result.text) }
      }
      data[role] = next
      if (before.text !== result.text) summary.changes.push({ before, after: result.text })
    }
    if (steps.some(item => item.change !== 'none' && item.change !== 'blocked')) {
      const after = data.activity || data.mcp ? JSON.stringify(data) : undefined
      if (after && !fits(record.path, after)) invalid('Harness installation record exceeds the local size limit.')
      summary.changes.push({ before: record, after })
    }
  }
  if (action === 'install' && !summary.items.length) invalid('No supported host found on PATH.')
  if (summary.changes.length && !summary.blocked) {
    summary.approval = digest([action, where, summary.items, observationsForApproval, summary.changes])
  }
  return summary
}

// Never print an existing configuration file, a diff containing its contents,
// or the private ownership records. The CLI displays only our own command.
export async function manage(action: Action, name: string | undefined, opts: Options, launch?: Launch) {
  try {
    const tb = launch ?? launcher()
    const { changes, ...preview } = plan(action, name, opts, tb)
    if (opts.approve === undefined) return { ...preview, applied: false, files: changes.length }
    if (!preview.approval || preview.approval !== opts.approve) {
      throw new CliError('Approval is stale or there is no applicable change. Review the plan again.', 'conflict')
    }
    return await withInstallLock(() => {
      const next = plan(action, name, opts, tb)
      if (next.approval !== opts.approve) throw new CliError('Settings changed. Review again.', 'conflict')
      applyChanges(next.changes)
      return { ...preview, approval: undefined, applied: true, files: changes.length }
    })
  } catch (error) {
    return safeFailure(error)
  }
}
