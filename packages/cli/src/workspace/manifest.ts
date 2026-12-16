import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { createHmac } from 'node:crypto'
import { parseDocument } from 'yaml'
import { z } from 'zod/v4'
import { directory, loadWorkspace, saveWorkspace } from './store'
import { canonicalUri, resolveResources } from './resources'
import { projectNameSchema } from '../project/address'
import { overlapsToolBridgeConfig } from '../config'
import { CliError, type Target } from '../http'

const manifest = z.strictObject({
  version: z.literal(1),
  workspace: projectNameSchema,
  resources: z.array(z.string().min(1).max(512)).max(24).default([]),
})
const maxBytes = 16 * 1024
// This is also used offline: redact recognizable bearer material even when
// there is no current login to compare against.
const sensitive = /\p{Cf}|tbk_|(?:^|[^a-z0-9])(?:sk-|sk_(?:live|test)_|gh[pousr]_|github_pat_|xox[baprs]-|(?:AKIA|ASIA)[a-z0-9]{16}|eyJ[\w-]+\.eyJ[\w-]+\.|bearer\s|(?:token|password|secret|access_token|api_key)=)|\/~store\/(?:refs|shares|uploads)\//iu

// Only declarations are portable. Never follow links, load plugins, expand
// environment variables, select accounts or use project code to parse them.
function readManifest(file: string, key?: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) {
    throw new CliError('Expected a regular, unlinked .tbconfig up to 16 KiB.', 'invalid_argument')
  }
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.dev !== stat.dev || info.ino !== stat.ino || info.nlink !== 1) throw new Error()
    const bytes = Buffer.alloc(maxBytes + 1)
    const length = readSync(fd, bytes)
    if (length !== info.size || length > maxBytes) throw new Error()
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length))
    if (key && source.includes(key)) throw new Error()
    const doc = parseDocument(source, { schema: 'core', prettyErrors: false })
    if (doc.errors.length || doc.warnings.length) throw new Error()
    const data = manifest.parse(doc.toJS({ maxAliasCount: 0 }))
    const resources = data.resources.map(canonicalUri)
    const decoded = [data.workspace, ...resources.map(decodeURIComponent)]
    if (new Set(resources).size !== resources.length || resources.some(uri => uri.length > 512)
      || decoded.some(value => sensitive.test(value) || (key && value.toLowerCase().includes(key.toLowerCase())))) throw new Error()
    return { ...data, resources }
  } finally {
    closeSync(fd)
  }
}

function findManifest(key?: string) {
  try {
    let root = realpathSync(process.cwd())
    while (true) {
      const data = readManifest(join(root, '.tbconfig'), key)
      if (data) {
        if (overlapsToolBridgeConfig(root)) throw new CliError('Workspace overlaps Tool Bridge configuration.', 'invalid_argument')
        return { root, ...data }
      }
      if (lstatSync(join(root, '.git'), { throwIfNoEntry: false }) || root === dirname(root)) break
      root = dirname(root)
    }
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError('Invalid .tbconfig. Expected version: 1, a lowercase workspace name and up to 24 distinct public resource URIs.', 'invalid_argument')
  }
  throw new CliError('No .tbconfig here or up to the repository root. Try tb workspace init . --config-only.', 'not_found')
}

export function workspacePlan(target: Target) {
  const spec = findManifest(target.sk)
  const current = target.sk ? loadWorkspace(target) : undefined
  const gateway = target.baseUrl ?? null
  const existing = current?.entries.map(entry => entry.uri) ?? []
  const blocked = current && current.root !== spec.root && !spec.root.startsWith(current.root + sep)
  const conflict = blocked || (current?.root === spec.root && existing.some(uri => !spec.resources.includes(uri)))
  // A review fingerprint binds the normalized public request to this login,
  // checkout and prior local selection. It is not a credential or a grant.
  const approval = !conflict && spec.resources.length && target.sk && gateway
    ? createHmac('sha256', target.sk).update(JSON.stringify([
        'tb.workspace.plan.v1', spec, directory(spec.root), gateway, current?.id,
      ])).digest('hex')
    : null
  return { ...spec, gateway, existingRoot: current?.root, existing, conflict: !!conflict, approval }
}

export async function applyWorkspace(target: Target, approval: string) {
  const plan = workspacePlan(target)
  if (!plan.resources.length) throw new CliError('No resources requested. This workspace is local only.', 'invalid_argument')
  if (plan.conflict) throw new CliError('Conflicting local bindings. Check tb workspace show and unbind unwanted entries explicitly.', 'conflict')
  const changed = () => new CliError('Plan changed or approval does not match. Review tb workspace plan again.', 'conflict')
  if (plan.approval !== approval) throw changed()
  const entries = await resolveResources(target, plan.resources, { exactUri: true })
  return saveWorkspace(target, entries, plan.root, () => {
    if (workspacePlan(target).approval !== approval) throw changed()
  })
}
