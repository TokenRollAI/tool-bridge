import {
  type WorkspaceLink, type WorkspaceLinkChange, workspaceLinkChangeSchema, workspaceLinkLimit,
  type WorkspaceLinks, workspaceLinksInput, workspaceLinksSchema,
} from '@tool-bridge/core/protocol'
import { type CallContext, check, isTBError, TBError } from '@tool-bridge/core'
import type { AppContext, TbAppDeps, TbHono } from './deps'
import { verifyMaterialSource, verifyTaskMaterials } from './workspaceMaterial'
import { workspaceBody } from './routes/workspaceTool'
import { runHandler } from './responses'

const conflict = () => new TBError('conflict', 'Workspace link or revision changed')
const invalid = () => new TBError('invalid_argument', 'Invalid workspace link request')
type Pair = Pick<WorkspaceLink, 'left' | 'right'>

async function current(c: AppContext) {
  const original = c.get('ctx')
  const actor = await c.get('authenticate')()
  if (!actor || actor.keyId !== original.keyId || actor.owner !== original.owner) throw TBError.unauthenticated()
  return actor
}

function canRead(ctx: CallContext, pair: Pair) {
  return check(ctx, pair.left.path, 'read').allow && check(ctx, pair.right.path, 'read').allow
}

async function readable(deps: TbAppDeps, ctx: CallContext, pair: Pair) {
  if (!canRead(ctx, pair)) return false
  // A missing or replaced registration must not reveal even the other endpoint.
  const results = await Promise.allSettled([pair.left, pair.right].map(ref => verifyMaterialSource(deps, ctx, ref)))
  return results.every(result => result.status === 'fulfilled')
}

async function visible(c: AppContext, deps: TbAppDeps, record: WorkspaceLinks): Promise<WorkspaceLinks> {
  const actor = await current(c)
  const allowed = new Set<string>()
  // Check at most four registrations concurrently. Versions describe the
  // original decision and are dereferenced only on propose, confirm or open.
  for (let i = 0; i < record.items.length; i += 2) {
    await Promise.all(record.items.slice(i, i + 2).map(async (item) => {
      if (await readable(deps, actor, item)) allowed.add(item.id)
    }))
  }
  const latest = await current(c)
  const items: WorkspaceLink[] = []
  const unavailable: string[] = []
  for (const item of record.items) {
    if (allowed.has(item.id) && canRead(latest, item)) items.push(item)
    else unavailable.push(item.id)
  }
  return { revision: record.revision, items, unavailable }
}

function readRecord(raw: unknown, keyId: string): WorkspaceLinks {
  if (raw === null) return { revision: 0, items: [], unavailable: [] }
  const parsed = workspaceLinksSchema.safeParse(raw)
  if (!parsed.success || !parsed.data.revision || parsed.data.unavailable.length
    || parsed.data.items.some(item => item.proposedBy !== keyId || (item.status === 'confirmed' && item.confirmedBy !== keyId))) {
    throw new TBError('unavailable', 'Invalid private workspace link record')
  }
  return parsed.data
}

async function changeLinks(c: AppContext, deps: TbAppDeps, previous: WorkspaceLinks, change: WorkspaceLinkChange) {
  if (previous.revision !== change.revision) throw conflict()
  const actor = await current(c)
  const entries = new Map(previous.items.map(item => [item.id, item]))
  if (change.action === 'remove') {
    // Only the private record is touched. No access to either source is needed.
    if (!entries.delete(change.id)) throw TBError.notFound()
  } else {
    const pair = change.action === 'propose' ? change : entries.get(change.id)
    if (!pair || !await readable(deps, actor, pair)) throw TBError.notFound()
    if ('status' in pair && pair.status !== 'proposed') throw conflict()
    try {
      await verifyTaskMaterials(deps, actor, [pair.left, pair.right])
    } catch (error) {
      // Registry errors can contain the exact private path. Never pass them
      // through a confirmation request made with only a link ID.
      if (!await readable(deps, await current(c), pair)) throw TBError.notFound()
      if (isTBError(error) && error.code === 'conflict') throw conflict()
      if (isTBError(error) && error.code === 'not_found') throw TBError.notFound()
      throw new TBError('unavailable', 'Cannot verify workspace link materials')
    }
    if (!await readable(deps, await current(c), pair)) throw TBError.notFound()
    const now = new Date().toISOString()
    if ('status' in pair) {
      entries.set(pair.id, { ...pair, status: 'confirmed', confirmedBy: actor.keyId, confirmedAt: now })
    } else {
      const { left, right } = pair
      for (const item of entries.values()) {
        if ((item.left.sourceId === left.sourceId && item.right.sourceId === right.sourceId)
          || (item.left.sourceId === right.sourceId && item.right.sourceId === left.sourceId)) throw conflict()
      }
      if (entries.size >= workspaceLinkLimit) throw new TBError('invalid_argument', 'At most 24 private workspace links')
      const id = crypto.randomUUID()
      entries.set(id, { id, left, right, status: 'proposed', proposedBy: actor.keyId, proposedAt: now })
    }
    if (!canRead(await current(c), pair)) throw TBError.notFound()
  }
  // Keep the revision even when no links remain. A stale client cannot
  // recreate the initial state by removing the last item.
  return readRecord({ revision: previous.revision + 1, items: [...entries.values()], unavailable: [] }, actor.keyId)
}

async function links(c: AppContext, deps: TbAppDeps, change?: WorkspaceLinkChange) {
  const store = c.get('store')
  const actor = await current(c)
  const key = 'workspace:links:' + actor.keyId
  const previous = readRecord(await store.get(key), actor.keyId)
  if (!change) return visible(c, deps, previous)
  if (!store.compareAndSwap) throw TBError.unimplemented('Atomic workspace link updates are unavailable')
  const next = await changeLinks(c, deps, previous, change)
  if (!await store.compareAndSwap(key, previous.revision || null, next)) throw conflict()
  return visible(c, deps, next)
}

export function registerWorkspaceLinks(app: TbHono, deps: TbAppDeps) {
  app.post('/~workspace/links/list', c => runHandler(async () => {
    if (!workspaceLinksInput.safeParse(await workspaceBody(c, deps)).success) throw invalid()
    return c.json(await links(c, deps))
  }))
  app.post('/~workspace/links/change', c => runHandler(async () => {
    const input = workspaceLinkChangeSchema.safeParse(await workspaceBody(c, deps))
    if (!input.success) throw invalid()
    return c.json(await links(c, deps, input.data))
  }))
}
