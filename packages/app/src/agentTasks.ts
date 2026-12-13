import {
  type AgentTask, agentTaskSchema, parseAgentTarget, type SessionProof, type TaskCreateInput, type TaskListInput, type TaskReviewInput,
} from '@tool-bridge/core/protocol'
import {
  agentPath, type AgentTaskRecord, type CallContext, check, type StateStore, TASK_PREFIX,
  taskBoxPrefix, taskRequestKey, TBError,
} from '@tool-bridge/core'
import { z } from 'zod/v4'
import type { AppContext, TbAppDeps } from './deps'
import { type AgentRecord, controlsAgent, liveSession, readAgent, requireLease } from './agentProfiles'
import { readReview, verifyProject } from './projectReview'
import { wakeInbox } from './inboxSignals'

const taskRecord = z.strictObject({
  recipientKeyId: z.uuid(), revision: z.int().positive(), task: agentTaskSchema,
  projectDeviceKeyId: z.string().min(1).optional(), projectBinding: z.uuid().optional(),
}).refine(record => Boolean(record.task.project) === Boolean(record.projectDeviceKeyId)
  && Boolean(record.task.project && record.task.claimantId) === Boolean(record.projectBinding))
const taskLifetime = 24 * 60 * 60 * 1000
const changed = () => new TBError('conflict', 'Task or session changed. Check the current task before continuing.')

function canSend(ctx: CallContext, name: string) {
  return check(ctx, agentPath(name), 'read').allow && check(ctx, agentPath(name), 'call').allow
}

function canRead(ctx: CallContext, record: AgentTaskRecord, name: string) {
  return (ctx.keyId === record.task.senderId && canSend(ctx, name))
    || (ctx.keyId === record.recipientKeyId && check(ctx, agentPath(name), 'register').allow)
}

// Expiry is a projection. It must never put an accepted task back into circulation.
// No read path writes a new state or extends a lease.
function project(task: AgentTask, agent: AgentRecord, now = Date.now()): AgentTask {
  const overdue = Date.parse(task.expiresAt) <= now
  if (task.state === 'claimed' && (overdue || !liveSession(agent, task.claimantId!, now))) {
    return { ...task, state: 'needs_review' }
  }
  if (task.state === 'pending') {
    const { sessionId } = parseAgentTarget(task.to)
    if (overdue || (sessionId && !liveSession(agent, sessionId, now))) return { ...task, state: 'expired' }
  }
  return task
}

function parseRecord(raw: unknown, id: string) {
  const result = taskRecord.safeParse(raw)
  if (!result.success || result.data.task.id !== id) throw new TBError('unavailable', 'Invalid task record')
  return result.data
}

async function getBoundTask(store: StateStore, ctx: CallContext, id: string) {
  const raw = await store.get(TASK_PREFIX + id)
  if (!raw) throw TBError.notFound()
  const record = parseRecord(raw, id)
  const { name } = parseAgentTarget(record.task.to)
  if (!canRead(ctx, record, name)) throw TBError.notFound()
  const agent = await readAgent(store, name)
  if (agent?.id !== record.task.recipientId || agent.keyId !== record.recipientKeyId) throw TBError.notFound()
  return { agent, record, task: project(record.task, agent) }
}

export async function getTask(store: StateStore, ctx: CallContext, id: string) {
  return (await getBoundTask(store, ctx, id)).task
}

export async function listTasks(
  store: StateStore, ctx: CallContext, input: TaskListInput,
  pending?: { agentId: string, sessionId?: string, signal: AbortSignal },
) {
  const prefix = taskBoxPrefix(input.box, ctx.keyId)
  if (input.cursor && !/^\d{13}:[a-f0-9-]{36}$/.test(input.cursor)) {
    throw new TBError('invalid_argument', 'Invalid task cursor')
  }
  const limit = input.limit ?? 50
  const agents = new Map<string, AgentRecord>()
  const items: AgentTask[] = []
  let cursor = input.cursor ? prefix + input.cursor : undefined
  let lastVisible: string | undefined
  do {
    pending?.signal.throwIfAborted()
    const page = await store.list(prefix, { cursor, limit: Math.min(100, limit + 1) })
    const ids = page.items.map(row => z.uuid().parse(row.value))
    if (!ids.length) break
    const rows = await store.getMany(ids.map(id => TASK_PREFIX + id))
    for (const [i, id] of ids.entries()) {
      const record = parseRecord(rows.get(TASK_PREFIX + id), id)
      const { task } = record
      // Newest first, fixed 24 h lifetime. No older pending item can still be live.
      if (pending && Date.parse(task.expiresAt) <= Date.now()) return { items }
      const { name, sessionId } = parseAgentTarget(task.to)
      if (pending && (task.state !== 'pending' || task.recipientId !== pending.agentId
        || (sessionId && sessionId !== pending.sessionId))) continue
      if (!canRead(ctx, record, name)) continue
      if (input.box === 'sent' ? ctx.keyId !== task.senderId : ctx.keyId !== record.recipientKeyId) continue
      const agent = agents.get(name) ?? await readAgent(store, name)
      if (agent?.id !== task.recipientId || agent.keyId !== record.recipientKeyId) continue
      agents.set(name, agent)
      const item = project(task, agent)
      if (pending && item.state !== 'pending') continue
      if (items.length === limit) return { items, cursor: lastVisible }
      items.push(item)
      lastVisible = page.items[i]!.key.slice(prefix.length)
    }
    cursor = page.cursor
  } while (cursor)
  return { items }
}

async function commit(store: StateStore, agent: AgentRecord, next: AgentTaskRecord, lease?: string) {
  if (!store.commitAgentTask) throw TBError.unimplemented('Atomic task transitions are unavailable')
  const before = lease && lease < next.task.expiresAt ? lease : next.task.expiresAt
  const result = await store.commitAgentTask({ agentName: agent.name, agentRevision: agent.revision, next, before })
  if (result === 'denied') throw TBError.notFound()
  if (result) wakeInbox(store, agent.id)
  return result
}

export async function createTask(deps: TbAppDeps, ctx: CallContext, input: TaskCreateInput) {
  const store = deps.state
  const { name, sessionId } = parseAgentTarget(input.to)
  const requestKey = taskRequestKey(ctx.keyId, input.requestId)
  const replay = async () => {
    const id = await store.get(requestKey)
    if (id === null) return null
    const original = await getTask(store, ctx, z.uuid().parse(id))
    if (original.to !== input.to || original.instruction !== input.instruction
      || original.reference !== input.reference || original.version !== input.version || original.project?.uri !== input.project) {
      throw new TBError('conflict', 'Request ID was used with different inputs')
    }
    return original
  }
  const existing = await replay()
  if (existing) return existing
  if (!canSend(ctx, name)) throw TBError.notFound()
  const agent = await readAgent(store, name)
  if (!agent) throw TBError.notFound()
  const now = new Date().toISOString()
  const lease = sessionId && liveSession(agent, sessionId)
  if (sessionId && !lease) throw TBError.notFound()
  const { project, ...details } = input
  const verified = project ? await verifyProject(deps, ctx, project) : undefined
  const task: AgentTask = {
    ...details, ...(verified && { project: verified.project }), id: crypto.randomUUID(), state: 'pending', recipientId: agent.id, senderId: ctx.keyId,
    createdAt: now, updatedAt: now, expiresAt: new Date(Date.parse(now) + taskLifetime).toISOString(),
  }
  const record = { revision: 1, task, recipientKeyId: agent.keyId, ...(verified && { projectDeviceKeyId: verified.deviceKeyId }) }
  if (await commit(store, agent, record, lease ? lease.expiresAt : undefined)) return task
  const winner = await replay()
  if (winner) return winner
  throw changed()
}

type Transition
  = | { action: 'cancel' }
    | { action: 'claim', session: SessionProof }
    | { action: 'complete' | 'decline', report: string, session: SessionProof }

export async function transitionTask(deps: TbAppDeps, ctx: CallContext, id: string, change: Transition) {
  const store = deps.state
  const { agent, record, task } = await getBoundTask(store, ctx, id)
  const next: AgentTask = { ...task, updatedAt: new Date().toISOString() }
  let lease: string | undefined
  if (change.action === 'cancel') {
    if (task.senderId !== ctx.keyId || !canSend(ctx, agent.name)) throw TBError.notFound()
    if (task.state === 'cancelled') return task
    if (task.state !== 'pending') throw changed()
    const { sessionId } = parseAgentTarget(task.to)
    if (sessionId) {
      const target = liveSession(agent, sessionId)
      if (!target) throw changed()
      lease = target.expiresAt
    }
    next.state = 'cancelled'
  } else {
    if (!controlsAgent(ctx, agent)) throw TBError.notFound()
    const session = await requireLease(ctx, agent, change.session)
    lease = session.expiresAt
    const { sessionId } = parseAgentTarget(task.to)
    if (sessionId && sessionId !== session.id) throw TBError.notFound()
    if (change.action === 'claim') {
      if (task.state === 'claimed' && task.claimantId === session.id) return task
      if (task.state !== 'pending') throw changed()
      next.state = 'claimed'
      next.claimantId = session.id
    } else {
      if (task.claimantId !== session.id) throw changed()
      next.state = change.action === 'complete' ? 'completed' : 'declined'
      if (task.state === next.state && task.report === change.report) return task
      if (task.state !== 'claimed') throw changed()
      next.report = change.report
    }
  }
  const update = { ...record, revision: record.revision + 1, task: next }
  if (task.project && (change.action === 'claim' || change.action === 'complete')) {
    const verified = await verifyProject(deps, ctx, task.project.uri, record)
    update.projectBinding = verified.binding
  }
  if (await commit(store, agent, update, lease)) return next
  throw changed()
}

// Recheck task and window after device I/O. A late response must not return
// content to a revoked caller or to a window whose work has already ended.
export async function reviewTask(c: AppContext, deps: TbAppDeps, input: TaskReviewInput) {
  const caller = c.get('ctx')
  const authorize = async (ctx: CallContext) => {
    const { agent, record, task } = await getBoundTask(deps.state, ctx, input.id)
    if (!task.project) throw new TBError('invalid_argument', 'This task has no verified project')
    if (task.state !== 'claimed' || task.claimantId !== input.session.sessionId) throw changed()
    await requireLease(ctx, agent, input.session)
    const path = task.project.uri.replace('device://', 'device/')
    if (!check(ctx, path, 'read').allow || !check(ctx, path, 'call').allow) throw TBError.notFound()
    return record
  }
  const record = await authorize(caller)
  const result = await readReview(deps, caller, record, input)
  const current = await c.get('authenticate')()
  if (!current || current.keyId !== caller.keyId || current.owner !== caller.owner) throw TBError.unauthenticated()
  if ((await authorize(current)).revision !== record.revision) throw changed()
  return result
}
