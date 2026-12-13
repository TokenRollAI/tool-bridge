import {
  type CallContext, canonicalizePath, check, derivePresence, isContextExpired, isTBError,
  KEY_DEVICE_META, KEY_NODE, NodeRegistryStore, SKRegistryStore, type StateStore, TBError,
  TOOL_SEARCH_AUDIT_NODE_LIMIT, type TreeNode,
} from '@tool-bridge/core'
import {
  type DiscoverInput, type DiscoverResult, formatResourceUri, parseResourceUri,
  type ResourceHit, type ResourceKind, type ResourceUri,
} from '@tool-bridge/core/protocol'
import { z } from 'zod/v4'
import { deviceMarkerOf, type DeviceNodeMarker, deviceToolMarker } from './deviceNodes'
import { listAgents } from './agentProfiles'
import { filterListVisible } from './paths'

const deviceMeta = z.object({
  keyId: z.string(), mountPath: z.string(), deviceId: z.string(), advertisedPaths: z.array(z.string()).optional(),
})
const agentScanLimit = 500
const projectCommands = ['info', 'list', 'read', 'grep', 'edit', 'run']
const projectPath = /^device\/([a-z0-9_][a-z0-9._-]*)\/projects\/[a-z0-9][a-z0-9._-]{0,62}$/
const fold = (value: string) => value.toLowerCase().normalize('NFC')

function address(kind: ResourceKind, name: string, selector?: string): ResourceHit | undefined {
  try {
    const uri = formatResourceUri(kind, name, selector)
    // A legacy HTBP node may have a name that cannot be represented by a portable URI.
    // Keep it accessible by path without poisoning the whole discovery response.
    if (uri.length > 512) return
    return { kind, name: fold(name), uri, ...(selector ? { selector } : {}) }
  } catch (error) {
    if (isTBError(error) && error.code === 'invalid_argument') return
    throw error
  }
}

function ownerOf(node: TreeNode): DeviceNodeMarker | null {
  if (node.config?.kind === 'device' || (node.config?.kind === 'context' && node.config.provider === 'device-fs')) {
    const deviceId = node.config.kind === 'device' ? node.config.deviceId : node.config.providerConfig?.deviceId
    if (typeof deviceId === 'string') return { deviceId, mountPath: node.path.slice(0, node.path.lastIndexOf('/')) }
  }
  if (node.config?.kind === 'context') return deviceMarkerOf(node.config.providerConfig)
  return deviceToolMarker(node)
}

export function projectOf(node: TreeNode, marker: DeviceNodeMarker | null): boolean {
  // A path that happens to look like a project is not a registered project tool.
  return !!marker && node.kind === 'tool' && marker.mountPath === 'device/' + marker.deviceId
    && projectPath.test(node.path)
    && node.path.startsWith(marker.mountPath + '/')
    && projectCommands.every(command => marker.cmds?.some(c => c.name === command))
}

function kindOf(node: TreeNode, project: boolean): ResourceKind | undefined {
  if (project || node.kind === 'context') return 'context'
  if (node.kind === 'skillhub') return 'skill'
  if (node.kind === 'directory') return node.deviceId ? 'device' : undefined
  if (node.kind === 'topic' || node.kind === 'remote') return
  return 'tool'
}

interface Source {
  marker: DeviceNodeMarker | null
  node: TreeNode
  root?: TreeNode
}

function parseDeviceMeta(data: unknown) {
  const parsed = deviceMeta.safeParse(data)
  if (!parsed.success) throw new TBError('unavailable', 'Device registration unavailable')
  return parsed.data
}

function currentMount(
  node: TreeNode, marker: DeviceNodeMarker, root: TreeNode | undefined, meta: z.infer<typeof deviceMeta> | undefined,
) {
  const mount = canonicalizePath(marker.mountPath)
  if (!root || root.path !== mount || root.deviceId !== marker.deviceId || root.registeredBy !== node.registeredBy
    || !node.path.startsWith(mount + '/')) return false
  return !meta || (meta.deviceId === marker.deviceId && meta.keyId === root.registeredBy
    && canonicalizePath(meta.mountPath) === mount
    && (!meta.advertisedPaths || meta.advertisedPaths.includes(node.path.slice(mount.length + 1))))
}

// Device metadata is gateway-owned. Never dereference a plugin config, issue a
// device operation or refresh an upstream catalog in response to discovery.
async function sources(store: StateStore, registry: NodeRegistryStore, nodes: TreeNode[]): Promise<Source[]> {
  const rows = nodes.map(node => ({ node, marker: ownerOf(node) }))
  const devices = rows.flatMap(row => row.marker ? [row.marker] : [])
  const mounts = new Set(devices.map(m => canonicalizePath(m.mountPath)))
  const roots = new Map(nodes.filter(n => n.deviceId).map(n => [n.path, n]))
  const missing = [...mounts].filter(path => !roots.has(path))
  for (let i = 0; i < missing.length; i += 100) {
    for (const [path, node] of await registry.getMany(missing.slice(i, i + 100))) roots.set(path, node)
  }
  const keys = [...new Set(rows.flatMap(({ marker, node }) => {
    const id = marker?.deviceId ?? node.deviceId
    return id ? [KEY_DEVICE_META + id] : []
  }))]
  const metadata = new Map<string, z.infer<typeof deviceMeta>>()
  for (let i = 0; i < keys.length; i += 100) {
    for (const [key, data] of await store.getMany(keys.slice(i, i + 100))) {
      metadata.set(key, parseDeviceMeta(data))
    }
  }
  const output: Source[] = []
  for (const { node, marker } of rows) {
    if (!marker) {
      if (node.deviceId) {
        const current = metadata.get(KEY_DEVICE_META + node.deviceId)
        if (current && (current.deviceId !== node.deviceId || current.keyId !== node.registeredBy
          || canonicalizePath(current.mountPath) !== node.path)) continue
      }
      output.push({ node, marker, ...(node.deviceId ? { root: node } : {}) })
      continue
    }
    const mount = canonicalizePath(marker.mountPath)
    const root = roots.get(mount)
    const meta = metadata.get(KEY_DEVICE_META + marker.deviceId)
    if (currentMount(node, marker, root, meta)) output.push({ node, marker, root })
  }
  return output
}

/** Project reads use the same device registration and visibility checks as discovery. */
export async function registeredProject(store: StateStore, ctx: CallContext, path: string) {
  // A physical project address determines all three keys. Read one snapshot
  // instead of resolving the project, its owner and the advertisement in turn.
  const deviceId = projectPath.exec(path)?.[1]
  if (!deviceId) throw TBError.notFound()
  const mount = 'device/' + deviceId
  const metaKey = KEY_DEVICE_META + deviceId
  const rows = await store.getMany([KEY_NODE + path, KEY_NODE + mount, metaKey])
  const node = rows.get(KEY_NODE + path) as TreeNode | undefined
  const root = rows.get(KEY_NODE + mount) as TreeNode | undefined
  if (!node || node.path !== path || !filterListVisible([node], ctx.scopes).length) throw TBError.notFound()
  const marker = deviceToolMarker(node)
  const meta = rows.has(metaKey) ? parseDeviceMeta(rows.get(metaKey)) : undefined
  if (!marker || !projectOf(node, marker) || !currentMount(node, marker, root, meta)) throw TBError.notFound()
  return { node, marker, advertised: meta?.advertisedPaths !== undefined }
}

function resourceFromNode({ node, root, marker }: Source, query: ResourceUri | null, now: number) {
  const config = node.config
  if ((config?.kind === 'context' || config?.kind === 'skillhub')
    && isContextExpired(node.createdAt, config.ttl, now)) return
  const project = projectOf(node, marker)
  const kind = kindOf(node, project)
  if (!kind || node.path.length > 512) return
  const name = kind === 'device' ? node.deviceId! : node.path.split('/').at(-1)!
  let selector = query?.selector
  if (query?.kind === 'device' && selector) {
    if (!marker || fold(marker.deviceId) !== query.name) return
    const relative = node.path.slice(canonicalizePath(marker.mountPath).length + 1)
    if (selector === relative) selector = undefined
    else if (kind === 'tool' && selector.startsWith(relative + '/')) selector = selector.slice(relative.length + 1)
    else return
  } else if (query && (query.kind !== kind || query.name !== fold(name))) return
  if (kind === 'tool' && selector?.includes('/')) return
  const base = address(kind, name, selector)
  if (!base) return
  return {
    ...base, path: node.path, description: node.description.slice(0, 512),
    ...(project ? { project: true } : {}),
    ...(root?.deviceId
      ? {
          deviceId: root.deviceId,
          presence: derivePresence({ online: root.online, lastSeenAt: root.lastSeenAt, now: new Date(now).toISOString() }).state,
        }
      : {}),
  }
}

async function agentHits(store: StateStore, ctx: CallContext, now: number) {
  const items: ResourceHit[] = []
  const add = (owner: string, keyId: string) => {
    if (!owner.startsWith('agent:') || !z.uuid().safeParse(keyId).success) return
    const hit = address('agent', owner.slice(6))
    if (hit) items.push({ ...hit, keyId })
  }
  // Do not infer a roster from shared owners. A non-admin knows only its authenticated key.
  if (!check(ctx, 'system/sk', 'admin').allow || !check(ctx, 'system/sk', 'read').allow) {
    add(ctx.owner, ctx.keyId)
    return { items, truncated: false }
  }
  const keys = new SKRegistryStore(store)
  let cursor: string | undefined
  let remaining = agentScanLimit
  do {
    const limit = Math.min(remaining, 200)
    const page = await keys.list({ cursor, limit })
    for (const key of page.items) {
      if (!key.disabled && (!key.expiresAt || Date.parse(key.expiresAt) > now)) add(key.owner, key.id)
    }
    remaining -= limit
    cursor = page.cursor
  } while (cursor && remaining > 0)
  return { items, truncated: !!cursor }
}

/** A read-only snapshot of locally registered resources. Selectors are requests,
 * not proof of an entry, a command contract, or an effective device grant. */
export async function discoverResources(
  store: StateStore, ctx: CallContext, input: DiscoverInput,
): Promise<DiscoverResult> {
  const now = Date.now()
  const query = input.query ? parseResourceUri(input.query) : null
  const keyword = query ? '' : fold(input.query?.trim() ?? '')
  const kind = query?.kind === 'device' && query.selector ? input.kind : query?.kind ?? input.kind
  const limit = input.limit ?? 20
  const matches: ResourceHit[] = []
  let partial = false
  const add = (hit: ResourceHit) => {
    if (input.kind && hit.kind !== input.kind) return
    if (input.project && !hit.project) return
    if (query?.kind === 'agent' && (hit.name !== query.name || hit.kind !== 'agent')) return
    if (keyword && hit.name !== keyword) {
      if (input.exact || ![hit.name, hit.path, hit.description, hit.deviceId].some(s => s && fold(s).includes(keyword))) return
    }
    matches.push(hit)
  }
  if (kind !== 'agent') {
    const registry = new NodeRegistryStore(store)
    const snapshot = input.path
      ? { items: [...(await registry.getMany([input.path])).values()], truncated: false }
      : await registry.rootSnapshot(TOOL_SEARCH_AUDIT_NODE_LIMIT)
    partial = snapshot.truncated
    const visible = filterListVisible(snapshot.items, ctx.scopes)
    for (const source of await sources(store, registry, visible)) {
      const hit = resourceFromNode(source, query, now)
      if (hit) add(hit)
    }
  }
  if ((!kind || kind === 'agent') && !input.project && !input.path && (!query || query.kind === 'agent')) {
    const agents = await agentHits(store, ctx, now)
    const registered = await listAgents(store, ctx, { limit: agentScanLimit }, agentScanLimit)
    partial ||= agents.truncated || !!registered.truncated || !!registered.cursor
    const profiles = new Set<string>()
    for (const profile of registered.items) {
      const { id, name, uri, keyId, description, presence } = profile
      profiles.add(uri + ':' + keyId)
      add({ kind: 'agent', agentId: id, name, uri, keyId, description, presence })
    }
    for (const hit of agents.items) {
      if (!profiles.has(hit.uri + ':' + hit.keyId)) add(hit)
    }
  }
  matches.sort((a, b) => Number(b.name === keyword) - Number(a.name === keyword)
    || a.uri.localeCompare(b.uri) || (a.path ?? a.keyId ?? '').localeCompare(b.path ?? b.keyId ?? ''))
  partial ||= matches.length > limit
  const state = partial
    ? 'partial'
    : !matches.length
        ? 'not_found'
        : matches.length > 1 && (query || input.exact) ? 'ambiguous' : 'found'
  return { state, partial, items: matches.slice(0, limit) }
}
