import { formatResourceUri, parseResourceUri, type ResourceHit, type WorkspaceMaterial } from '@tool-bridge/sdk/client'
import { realpathSync, statSync } from 'node:fs'
import { loadWorkspace, saveWorkspace, type Workspace, type WorkspaceEntry } from './store'
import { describeTool, readMaterial, safeJson } from './material'
import { CliError, type Target, withClient } from '../http'
import { boundProject, workspaceInfo } from './project'
import { uniqueResource } from '../commands/discover'
import { projectPath } from '../project/client'

const changed = () => new CliError('Workspace or resource changed. Check tb workspace show before continuing.', 'conflict')

// Only local, fixed guidance may be forwarded to an MCP client.
export class WorkspaceNotice extends CliError {}

export function canonicalUri(input: string) {
  const ref = parseResourceUri(input)
  if (!ref) throw new CliError('Expected a bound resource URI. See tb workspace show.', 'invalid_argument')
  return formatResourceUri(ref.kind, ref.name, ref.selector)
}

// Disambiguate only at bind time. Subsequent lookups always restrict the
// gateway to the original physical node, never a new winner for a short name.
async function locate(target: Target, input: string, path?: string) {
  const ref = parseResourceUri(input)
  const deviceProject = ref?.kind === 'device' && ref.selector !== undefined
  const physical = deviceProject ? projectPath(`device/${ref.name}/${ref.selector}`) : undefined
  if (physical && path && physical !== path) throw changed()
  const projectOnly = !ref || !!physical
  const hit = await uniqueResource(target, {
    query: input, path: physical ?? path,
    ...(projectOnly && { project: true, kind: 'context' }),
  })
  if (path && hit.path !== path) throw changed()
  if (hit.project) {
    if (!hit.path || !hit.deviceId || hit.kind !== 'context' || hit.selector
      || hit.path !== `device/${hit.deviceId}/projects/${hit.name}`
      || (physical && hit.path !== physical) || (!physical && hit.name !== (ref?.name ?? input.toLowerCase()))
      || (ref && !physical && (ref.kind !== 'context' || ref.selector))) throw changed()
    projectPath(hit.path)
  } else if (!ref || projectOnly || hit.uri !== canonicalUri(input)
    || (hit.kind === 'agent' ? !hit.keyId : !hit.path)) throw changed()
  return hit
}

function address(hit: ResourceHit) {
  return hit.project ? hit.path!.replace(/^device\//, 'device://') : hit.uri
}

// Herdr and stdio hosts keep running when a checkout is renamed. A new
// directory or a symlink at the old name must never retarget that process.
function pinDirectory(cwd: string) {
  const root = realpathSync(cwd)
  const before = statSync(root, { bigint: true })
  function verify() {
    try {
      const after = statSync(cwd, { bigint: true })
      if (realpathSync(cwd) === root && before.dev === after.dev && before.ino === after.ino
        && before.birthtimeNs === after.birthtimeNs) return
    } catch {
      // Neither the old nor the new physical path belongs in a tool error.
    }
    throw new WorkspaceNotice('The starting directory changed. Restart the workspace host in the intended directory.', 'conflict')
  }
  return { root, verify }
}

export async function resolveResources(target: Target, inputs: string[], options: { exactUri?: boolean, path?: string } = {}) {
  const { path } = options
  if (inputs.length > 24 || (path !== undefined && (inputs.length !== 1 || !path.trim()))) {
    throw new CliError('Bind up to 24 resources. Use --path only with one resource.', 'invalid_argument')
  }
  if (inputs.some(input => !input.trim() || (target.sk && input.includes(target.sk)))) {
    throw new CliError('Expected a public resource URI or project name.', 'invalid_argument')
  }
  async function resolveOne(input: string): Promise<WorkspaceEntry> {
    const hit = await locate(target, input, path)
    if (options.exactUri && address(hit) !== input) {
      throw new CliError('A project requires an explicit device://<device>/projects/<name> in .tbconfig.', 'conflict')
    }
    const { kind, deviceId, keyId, agentId } = hit
    const info = hit.project ? await workspaceInfo(target, hit.path!) : undefined
    return {
      uri: address(hit), kind, path: hit.path, deviceId, keyId, agentId,
      binding: info?.binding, registration: info?.registration,
    }
  }
  // Batch only reviewed manifests. Preserve interactive bind's fail-fast
  // sequence, and never start a new batch after a failed discovery.
  const width = options.exactUri ? 4 : 1
  const entries: WorkspaceEntry[] = []
  for (let start = 0; start < inputs.length; start += width) {
    const batch = await Promise.allSettled(inputs.slice(start, start + width).map(resolveOne))
    for (const result of batch) {
      if (result.status === 'rejected') {
        if (options.exactUri && result.reason instanceof CliError) {
          result.reason.hint = 'Check resource ' + (entries.length + 1) + ' in .tbconfig. No bindings saved.'
        }
        throw result.reason
      }
      entries.push(result.value)
    }
  }
  return entries
}

export async function bindResources(target: Target, inputs: string[], path?: string) {
  const { root, verify } = pinDirectory(process.cwd())
  const entries = await resolveResources(target, inputs, { path })
  verify()
  return saveWorkspace(target, entries, root)
}

export function workspaceSummary(workspace?: Workspace) {
  return {
    state: workspace ? 'bound' as const : 'unbound' as const,
    items: workspace?.entries.map(({ kind, uri, path, binding, sourceId }) => ({
      kind, uri, ...(sourceId && { sourceId }), ...(path && { path }), ...(binding && { project: true }),
    })) ?? [],
  }
}

async function resolveBound(target: Target, entry: WorkspaceEntry) {
  const hit = await locate(target, entry.uri, entry.path)
  if (hit.kind !== entry.kind || address(hit) !== entry.uri || hit.deviceId !== entry.deviceId
    || hit.keyId !== entry.keyId || hit.agentId !== entry.agentId || !!hit.project !== !!entry.binding) throw changed()
  return hit
}

function selectProject(entries: WorkspaceEntry[], requested?: string) {
  const uri = requested === undefined ? undefined : canonicalUri(requested)
  const projects = entries.filter(item => item.binding && (!uri || item.uri === uri))
  if (projects.length > 1) throw new CliError('Multiple projects. Specify one device URI from tb workspace show.', 'conflict')
  if (!projects[0]) throw new CliError('No matching project in this workspace.', 'not_found')
  return projects[0]
}

function grantFor(entry: WorkspaceEntry) {
  if (!entry.binding || !entry.registration) {
    throw new WorkspaceNotice('This binding predates device identity checks. Ask the user to verify the device, then unbind and bind this project again.', 'conflict')
  }
  return { binding: entry.binding, registration: entry.registration }
}

type LiveReader = ReturnType<typeof boundProject>

// Scope a long-lived stdio host to its initial working directory and login.
// A deliberate resources refresh can pick up new local bindings. A file
// request never follows a rebind, even if it happens during device I/O.
export function workspaceReader(account: () => Target, cwd = process.cwd()) {
  const { root, verify } = pinDirectory(cwd)
  let target = account()
  function current(refresh = false) {
    verify()
    const now = account()
    if (refresh && !target.sk && now.sk) target = now
    if (now.baseUrl !== target.baseUrl || now.sk !== target.sk) {
      throw new WorkspaceNotice('Saved login changed. Restore the original login or restart the workspace host for the intended account.', 'conflict')
    }
    let value: Workspace | undefined
    try {
      value = now.sk ? loadWorkspace(now, root) : undefined
    } catch (error) {
      if (error instanceof CliError && error.code === 'permission_denied') {
        throw new WorkspaceNotice('Cannot verify the local binding with this login. Restore the original login and restart the host. If access was lost, ask the user to review tb workspace unbind --help at the binding root.', 'permission_denied')
      }
      throw error
    }
    verify()
    return value
  }
  let pinned: string | undefined
  try {
    pinned = current()?.id
  } catch (error) {
    // Keep stdio usable for diagnostics. No binding can be used before an
    // explicit, successful resources refresh after a failed initial check.
    if (!(error instanceof CliError)) throw error
  }
  async function scoped<T>(fn: (entries: WorkspaceEntry[], id: string) => Promise<T>) {
    const workspace = current()
    if (!workspace) throw new CliError('No workspace bound in this directory.', 'not_found')
    if (workspace.id !== pinned) throw changed()
    const value = await fn(workspace.entries, workspace.id)
    if (current()?.id !== workspace.id) throw changed()
    if (target.sk && JSON.stringify(value)?.includes(target.sk)) throw new CliError('Refusing to return a credential.', 'unavailable')
    return value
  }
  function selected<T>(
    input: string, kind: 'tool' | 'context', run: (address: { path: string, uri: string }, sourceId?: string) => Promise<T>,
  ) {
    return scoped(async (entries, id) => {
      const uri = canonicalUri(input)
      const entry = entries.find(e => e.uri === uri)
      if (!entry?.path || entry.kind !== kind || entry.binding || !parseResourceUri(uri)?.selector) {
        throw new CliError('Bind this exact resource and selector first.', 'not_found')
      }
      await resolveBound(target, entry)
      // A concurrent resources refresh can advance pinned. This request belongs to the original binding.
      if (current()?.id !== id) throw changed()
      const result = await run({ uri, path: entry.path }, entry.sourceId)
      safeJson(target, result)
      return result
    })
  }
  return {
    inspect: (uri: string) => selected(uri, 'tool', address =>
      withClient(target, client => client.workspace.resolveTool(address))),
    call: (uri: string, args: Record<string, unknown>, expected?: string) => selected(uri, 'tool', (address, sourceId) => {
      if (!sourceId || (expected !== undefined && expected !== sourceId)) {
        throw new CliError('No matching read-only approval. Review tb workspace pin before calling.', 'conflict')
      }
      safeJson(target, args)
      return withClient(target, client => client.workspace.callTool({ ...address, sourceId, arguments: args }))
    }),
    material: (uri: string) => selected(uri, 'context', address =>
      withClient(target, client => client.workspace.material(address))),
    open: (ref: WorkspaceMaterial) => selected(ref.uri, 'context', (address) => {
      if (ref.path !== address.path) throw changed()
      return withClient(target, client => client.workspace.open(ref))
    }),
    resources() {
      const workspace = current(true)
      pinned = workspace?.id
      return workspaceSummary(workspace)
    },
    get: (input: string) => scoped(async (entries, id) => {
      const uri = canonicalUri(input)
      const entry = entries.find(e => e.uri === uri)
      if (!entry) throw new CliError('Resource is not bound in this workspace.', 'not_found')
      const hit = await resolveBound(target, entry)
      if (current()?.id !== id) throw changed()
      if (entry.kind === 'tool') return describeTool(target, entry)
      if (hit.selector && (entry.kind === 'context' || entry.kind === 'skill')) return readMaterial(target, entry)
      if (entry.binding) {
        const expected = grantFor(entry)
        const info = await workspaceInfo(target, entry.path!)
        if (info.binding !== expected.binding || info.registration !== expected.registration) throw changed()
      }
      return { uri, kind: hit.kind, path: hit.path, presence: hit.presence, description: hit.description, project: hit.project }
    }),
    project: <T>(uri: string | undefined, fn: (reader: LiveReader, identity: string) => Promise<T>) => scoped(async (entries, id) => {
      const entry = selectProject(entries, uri)
      return fn(boundProject(target, entry.path!, grantFor(entry)), id + '/' + entry.uri)
    }),
  }
}

export type WorkspaceReader = ReturnType<typeof workspaceReader>
