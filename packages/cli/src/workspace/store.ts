import { formatResourceUri, parseResourceUri, RESOURCE_KINDS, type ResourceHit } from '@tool-bridge/sdk/client'
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { lstatSync, realpathSync, unlinkSync } from 'node:fs'
import writeFileAtomic from 'write-file-atomic'
import lockfile from 'proper-lockfile'
import { z } from 'zod/v4'
import { directory, maxBytes, privateRecord, privateStorage, protect, separate, stat, storage } from './files'
import { projectOrigin } from '../project/address'
import { CliError, type Target } from '../http'

export { directory }

export interface WorkspaceEntry {
  agentId?: string
  binding?: string
  deviceId?: string
  keyId?: string
  kind: ResourceHit['kind']
  path?: string
  registration?: string
  sourceId?: string
  uri: string
}

export interface Workspace {
  entries: WorkspaceEntry[]
  id: string
  root: string
}

const kind = 'tool-bridge.workspace.v1'
const text = z.string().min(1).max(512).regex(/^[^\p{Cc}\p{Cs}]+$/u)
const entry = z.strictObject({
  uri: text, kind: z.enum(RESOURCE_KINDS), path: text.optional(), deviceId: text.optional(),
  sourceId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  keyId: z.uuid().optional(), agentId: z.uuid().optional(), binding: z.uuid().optional(), registration: z.uuid().optional(),
}).refine((value) => {
  try {
    if (value.registration && !value.binding) return false
    const ref = parseResourceUri(value.uri)
    if (!ref || formatResourceUri(ref.kind, ref.name, ref.selector) !== value.uri) return false
    if (value.sourceId && (value.kind !== 'tool' || !ref.selector || ref.selector.includes('/'))) return false
    if (value.kind === 'agent') return ref.kind === 'agent' && !!value.keyId && !value.binding && !value.path && !value.deviceId
    if (!value.path || value.keyId || value.agentId) return false
    if (value.binding) {
      return value.kind === 'context' && ref.kind === 'device' && ref.name === value.deviceId
        && /^projects\/[a-z0-9][a-z0-9._-]{0,62}$/.test(ref.selector ?? '')
        && value.path === 'device/' + ref.name + '/' + ref.selector
    }
    return ref.kind === value.kind
  } catch {
    return false
  }
})

const saved = z.strictObject({
  kind: z.literal(kind), root: z.string().refine(isAbsolute), directory: z.string(),
  id: z.uuid(), entries: z.array(entry).min(1).max(24), mac: z.string().regex(/^[a-f0-9]{64}$/),
}).refine(({ entries }) => new Set(entries.map(e => e.uri)).size === entries.length)

export function isWorkspaceFile(text: string) {
  if (!text.includes(kind)) return false
  try {
    return JSON.parse(text)?.kind === kind
  } catch {
    return false
  }
}

function recordPath(dir: string, root: string) {
  return join(dir, createHash('sha256').update(root).digest('hex') + '.json')
}

// One canonical record per physical path. A different login cannot silently
// shadow this record or inherit an ancestor. No login credential is persisted.
function mac(target: Target, record: Omit<z.infer<typeof saved>, 'mac'>) {
  if (!target.sk || !target.baseUrl) throw new CliError('Log in to this gateway first.', 'permission_denied')
  return createHmac('sha256', target.sk).update(JSON.stringify([projectOrigin(target.baseUrl), record])).digest()
}

function read(target: Target, root: string, file: string, clear = false): Workspace | undefined {
  const current = privateRecord(file, saved)
  if (!current) return
  const { mac: proof, ...record } = current.data
  if (record.root !== root || !timingSafeEqual(mac(target, record), Buffer.from(proof, 'hex'))) {
    throw new CliError('Workspace belongs to another login or gateway, or its record changed.', 'permission_denied')
  }
  if (!clear && record.directory !== directory(root)) {
    throw new CliError('Workspace directory was replaced. Unbind it at the root before binding again.', 'conflict')
  }
  return { root, id: record.id, entries: record.entries }
}

export function loadWorkspace(target: Target, cwd = process.cwd()): Workspace | undefined {
  return protect(() => {
    let root = realpathSync(cwd)
    directory(root)
    const dir = storage()
    if (!stat(dir)) return
    while (true) {
      const current = read(target, root, recordPath(dir, root))
      if (current) {
        separate(root)
        return current
      }
      if (stat(join(root, '.git')) || dirname(root) === root) return
      root = dirname(root)
    }
  })
}

function update(
  target: Target, cwd: string, clear: boolean,
  change: (entries: WorkspaceEntry[]) => WorkspaceEntry[],
): Workspace | undefined {
  return protect(() => {
    const root = realpathSync(cwd)
    const identity = directory(root)
    const file = recordPath(storage(root), root)
    const unlock = lockfile.lockSync(file, { realpath: false })
    try {
      const current = read(target, root, file, clear)
      const entries = change(current?.entries ?? [])
      if (identity !== directory(root) || realpathSync(cwd) !== root) {
        throw new CliError('Workspace directory changed. Check the target and retry.', 'conflict')
      }
      if (!entries.length) {
        unlinkSync(file)
        return
      }
      if (entries.length > 24) throw new CliError('A workspace supports up to 24 resources.', 'invalid_argument')
      if (current && JSON.stringify(entries) === JSON.stringify(current.entries)) return current
      const id = randomUUID()
      const record = { kind, root, directory: identity, id, entries } as const
      const data = JSON.stringify({ ...record, mac: mac(target, record).toString('hex') })
      if (Buffer.byteLength(data) > maxBytes) throw new CliError('Workspace record is too large.', 'invalid_argument')
      writeFileAtomic.sync(file, data, { mode: 0o600 })
      return { root, id, entries }
    } finally {
      unlock()
    }
  })
}

export function saveWorkspace(target: Target, entries: WorkspaceEntry[], cwd = process.cwd(), check?: () => void): Workspace {
  const parsed = z.array(entry).min(1).max(24).safeParse(entries)
  if (!parsed.success || (target.sk && target.sk.length >= 8 && JSON.stringify(parsed.data).includes(target.sk))) {
    throw new CliError('Expected 1–24 public workspace resource addresses.', 'invalid_argument')
  }
  return update(target, cwd, false, (existing) => {
    check?.()
    const merged = new Map(existing.map(e => [e.uri, e]))
    for (const next of parsed.data) {
      const previous = merged.get(next.uri)
      // Reapplying a declaration cannot grant, change, or remove a prior call approval.
      if (previous?.sourceId && !next.sourceId) next.sourceId = previous.sourceId
      if (previous && JSON.stringify(entry.parse(previous)) !== JSON.stringify(entry.parse(next))) {
        throw new CliError('This URI already identifies a different resource. Unbind it before switching.', 'conflict')
      }
      merged.set(next.uri, next)
    }
    return [...merged.values()]
  })!
}

export function approveWorkspaceTool(target: Target, workspace: Workspace, uri: string, sourceId: string) {
  return update(target, workspace.root, false, (entries) => {
    if (loadWorkspace(target)?.id !== workspace.id || !entries.some(item => item.uri === uri && item.kind === 'tool')) {
      throw new CliError('Workspace changed before approval.', 'conflict')
    }
    return entries.map(item => item.uri === uri ? entry.parse({ ...item, sourceId }) : item)
  })!
}

export function removeWorkspace(target: Target, uri?: string, cwd = process.cwd()): Workspace | undefined {
  return update(target, cwd, uri === undefined, (existing) => {
    const keep = uri === undefined ? [] : existing.filter(e => e.uri !== uri)
    if (keep.length === existing.length) throw new CliError('No matching resource bound in this directory.', 'not_found')
    return keep
  })
}

// Recovery when the original login is gone. Never trust an unsigned entry
// as authority to choose a path, return data, or change a remote resource.
export function forgetWorkspace(cwd = process.cwd()): void {
  protect(() => {
    const root = realpathSync(cwd)
    const dir = storage()
    separate(root)
    const file = recordPath(dir, root)
    const missing = () => new CliError('No workspace bound in this directory.', 'not_found')
    if (!stat(file)) throw missing()
    const unlock = lockfile.lockSync(file, { realpath: false })
    try {
      const current = privateRecord(file, saved)
      if (!current) throw missing()
      const { data, info } = current
      const after = lstatSync(file)
      privateStorage(after, false)
      if (data.root !== root || root !== realpathSync(cwd) || data.directory !== directory(resolve(cwd))
        || info.dev !== after.dev || info.ino !== after.ino || info.ctimeMs !== after.ctimeMs) {
        throw new CliError('Workspace record or directory changed. Nothing was removed.', 'conflict')
      }
      unlinkSync(file)
    } finally {
      unlock()
    }
  })
}
