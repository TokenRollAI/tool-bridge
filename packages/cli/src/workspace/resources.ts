import { formatResourceUri, parseResourceUri, type ResourceHit } from '@tool-bridge/sdk/client'
import { realpathSync, statSync } from 'node:fs'
import { loadWorkspace, saveWorkspace, type Workspace, type WorkspaceEntry } from './store'
import { openProject, projectPath } from '../project/client'
import { describeTool, readMaterial } from './material'
import { uniqueResource } from '../commands/discover'
import { CliError, type Target } from '../http'

const changed = () => new CliError('Workspace or resource changed. Check tb workspace show before continuing.', 'conflict')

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
    throw new CliError('The starting directory changed. Restart the workspace host in the intended directory.', 'conflict')
  }
  return { root, verify }
}

export async function bindResources(target: Target, inputs: string[], path?: string) {
  if (inputs.length > 24 || (path !== undefined && (inputs.length !== 1 || !path.trim()))) {
    throw new CliError('Bind up to 24 resources. Use --path only with one resource.', 'invalid_argument')
  }
  const { root, verify } = pinDirectory(process.cwd())
  const entries: WorkspaceEntry[] = []
  for (const input of inputs) {
    if (!input.trim() || (target.sk && input.includes(target.sk))) {
      throw new CliError('Expected a public resource URI or project name.', 'invalid_argument')
    }
    const hit = await locate(target, input, path)
    const { kind, deviceId, keyId, agentId } = hit
    const binding = hit.project ? (await openProject(target, hit.path!)).info.binding : undefined
    entries.push({ uri: address(hit), kind, path: hit.path, deviceId, keyId, agentId, binding })
  }
  verify()
  return saveWorkspace(target, entries, root)
}

export function workspaceSummary(workspace?: Workspace) {
  return {
    state: workspace ? 'bound' as const : 'unbound' as const,
    items: workspace?.entries.map(({ kind, uri, path, binding }) => ({
      kind, uri, ...(path && { path }), ...(binding && { project: true }),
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

type LiveReader = Pick<Awaited<ReturnType<typeof openProject>>, 'list' | 'read' | 'grep'>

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
    if (now.baseUrl !== target.baseUrl || now.sk !== target.sk) throw changed()
    const value = now.sk ? loadWorkspace(now, root) : undefined
    verify()
    return value
  }
  let pinned = current()?.id
  async function scoped<T>(fn: (entries: WorkspaceEntry[]) => Promise<T>) {
    const workspace = current()
    if (!workspace) throw new CliError('No workspace bound in this directory.', 'not_found')
    if (workspace.id !== pinned) throw changed()
    const value = await fn(workspace.entries)
    if (current()?.id !== workspace.id) throw changed()
    if (target.sk && JSON.stringify(value)?.includes(target.sk)) throw new CliError('Refusing to return a credential.', 'unavailable')
    return value
  }
  return {
    resources() {
      const workspace = current(true)
      pinned = workspace?.id
      return workspaceSummary(workspace)
    },
    get: (input: string) => scoped(async (entries) => {
      const uri = canonicalUri(input)
      const entry = entries.find(e => e.uri === uri)
      if (!entry) throw new CliError('Resource is not bound in this workspace.', 'not_found')
      const hit = await resolveBound(target, entry)
      if (entry.kind === 'tool') return describeTool(target, entry)
      if (hit.selector && (entry.kind === 'context' || entry.kind === 'skill')) return readMaterial(target, entry)
      if (entry.binding) await openProject(target, entry.path!, entry.binding)
      return { uri, kind: hit.kind, path: hit.path, presence: hit.presence, description: hit.description, project: hit.project }
    }),
    project: <T>(uri: string | undefined, fn: (reader: LiveReader) => Promise<T>) => scoped(async (entries) => {
      const entry = selectProject(entries, uri)
      await resolveBound(target, entry)
      const { read, list, grep } = await openProject(target, entry.path!, entry.binding)
      return fn({ read, list, grep })
    }),
  }
}

export type WorkspaceReader = ReturnType<typeof workspaceReader>
