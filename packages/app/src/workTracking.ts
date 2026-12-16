import {
  agentTaskSchema, validWorkDecision, type WorkChange, workDecisionSchema, workGoalSchema, type WorkItem, type WorkSnapshot,
} from '@tool-bridge/core/protocol'
import { TBError } from '@tool-bridge/core'
import { z } from 'zod/v4'
import type { AppContext } from './deps'
import { sentTaskSummaries } from './agentTasks'

const limit = 100
const utc = z.iso.datetime({ precision: 3 })
const entry = z.strictObject({
  id: z.uuid().lowercase(), goal: workGoalSchema, decision: workDecisionSchema,
  followAt: utc.optional(), decidedAt: utc.optional(),
  decidedFor: z.strictObject({ state: agentTaskSchema.shape.state, updatedAt: agentTaskSchema.shape.updatedAt }).optional(),
}).refine(item => item.decision === 'open'
  ? item.decidedAt === undefined && !item.decidedFor
  : item.decidedAt !== undefined && item.followAt === undefined && !!item.decidedFor
    && validWorkDecision({ state: item.decidedFor.state, decision: item.decision }))
const record = z.strictObject({
  revision: z.int().positive(),
  items: z.array(entry).max(limit).refine(items => new Set(items.map(item => item.id)).size === items.length),
})
const invalid = () => new TBError('unavailable', 'Invalid follow-up record')
const conflict = () => new TBError('conflict', 'Follow-up or task changed. Refresh before continuing.')
const active = (state: WorkItem['state']) => state === 'pending' || state === 'claimed'

function readRecord(raw: unknown) {
  if (raw === null) return { revision: 0, items: [] }
  const parsed = record.safeParse(raw)
  if (!parsed.success) throw invalid()
  return parsed.data
}

export async function workSnapshot(c: AppContext, change?: WorkChange): Promise<WorkSnapshot> {
  const store = c.get('store')
  const key = 'agent:work:' + c.get('ctx').keyId
  const previous = readRecord(await store.get(key))
  if (change && previous.revision !== change.revision) throw conflict()
  const entries = new Map(previous.items.map(item => [item.id, item]))

  // Forgetting an unavailable task needs no access to its former contents.
  // Form the final ID set before issuing bounded task reads.
  if (change?.action === 'untrack') {
    for (const id of change.ids) {
      if (!entries.delete(id)) throw TBError.notFound()
    }
  }
  const ids = new Set(entries.keys())
  if (change?.action === 'track') {
    for (const id of change.ids) ids.add(id)
    if (ids.size > limit) throw new TBError('invalid_argument', 'Track at most 100 tasks')
  }
  const { tasks, observedAt } = await sentTaskSummaries(c, [...ids])
  if (change?.action === 'clearUnavailable') {
    if (change.keep.length !== tasks.size || change.keep.some(id => !tasks.has(id)) || tasks.size === entries.size) throw conflict()
    for (const id of entries.keys()) if (!tasks.has(id)) entries.delete(id)
  }
  if (change?.action === 'track') {
    for (const id of change.ids) {
      const task = tasks.get(id)
      if (!task) throw TBError.notFound()
      if (change.followAt != null && !active(task.state)) {
        throw new TBError('invalid_argument', 'Only pending or claimed tasks can have a follow-up time')
      }
      const next: z.infer<typeof entry> = { id, decision: 'open', ...entries.get(id), goal: change.goal }
      if (change.followAt === null || !active(task.state)) delete next.followAt
      else if (change.followAt !== undefined) next.followAt = new Date(change.followAt).toISOString()
      entries.set(id, next)
    }
  } else if (change?.action === 'review') {
    const item = entries.get(change.id)
    const task = tasks.get(change.id)
    if (!item || !task) throw TBError.notFound()
    if (task.state !== change.state || task.updatedAt !== change.updatedAt) throw conflict()
    item.decision = change.decision
    if (item.decision === 'open') {
      delete item.decidedAt
      delete item.decidedFor
    } else {
      item.decidedAt = observedAt
      item.decidedFor = { state: task.state, updatedAt: task.updatedAt }
    }
    if (!active(task.state)) delete item.followAt
  }

  let visible = { tasks, observedAt }
  const revision = previous.revision + (change ? 1 : 0)
  if (change) {
    if (!store.compareAndSwap) throw TBError.unimplemented('Atomic follow-up updates are unavailable')
    // Keep an empty record after the last removal so stale windows can never
    // reuse revision zero. CAS failure always requires a fresh user decision.
    const next = record.safeParse({ revision, items: [...entries.values()] })
    if (!next.success) throw invalid()
    if (!await store.compareAndSwap(key, previous.revision || null, next.data)) throw conflict()
    // Never echo the pre-commit view. Access may have changed during CAS.
    visible = await sentTaskSummaries(c, [...entries.keys()])
  }
  const items: WorkItem[] = []
  for (const { id, goal, followAt, decision, decidedAt, decidedFor } of entries.values()) {
    const task = visible.tasks.get(id)
    if (!task) continue
    const same = decidedFor && decidedFor.state === task.state && decidedFor.updatedAt === task.updatedAt
    items.push({
      id, goal, ...task, ...(followAt && active(task.state) && { followAt }),
      ...(same ? { decision, decidedAt } : { decision: 'open' as const }),
    })
  }
  return { revision, observedAt: visible.observedAt, items, unavailable: entries.size - items.length }
}
