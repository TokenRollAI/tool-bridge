import type { WorkItem, WorkSnapshot } from '@tool-bridge/core/protocol'

const reasons = ['verify', 'changes', 'due', 'review', 'active', 'accepted', 'checked', 'cancelled'] as const
const statuses = ['attention', 'active', 'accepted', 'closed'] as const
export type WorkReason = typeof reasons[number]
export interface WorkGoal {
  goal: string
  items: (WorkItem & { reason: WorkReason })[]
  mixed: boolean
  status: typeof statuses[number]
}

function why(item: WorkItem, now: number): WorkReason {
  if (item.decision !== 'open') return item.decision
  switch (item.state) {
    case 'pending':
    case 'claimed':
      return item.followAt && Date.parse(item.followAt) <= now ? 'due' : 'active'
    case 'completed': return 'review'
    case 'cancelled': return 'cancelled'
    default: return 'verify'
  }
}

function compareItems(a: WorkGoal['items'][number], b: WorkGoal['items'][number]) {
  return reasons.indexOf(a.reason) - reasons.indexOf(b.reason)
    || Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    || a.id.localeCompare(b.id)
}

/**
 * Only explicit, exact labels unite sent tasks. This is a view of authorized
 * rows at the gateway's observation time. Check snapshot.unavailable before
 * treating the visible counts as a complete ledger.
 */
export function groupWork(snapshot: WorkSnapshot) {
  const now = Date.parse(snapshot.observedAt)
  const byGoal = new Map<string, WorkGoal['items']>()
  for (const item of snapshot.items) {
    const group = byGoal.get(item.goal) ?? []
    group.push({ ...item, reason: why(item, now) })
    byGoal.set(item.goal, group)
  }

  const counts = { total: byGoal.size, attention: 0, active: 0, accepted: 0, closed: 0 }
  const goals = Array.from(byGoal, ([goal, items]): WorkGoal => {
    items.sort(compareItems)
    const reasons = new Set(items.map(item => item.reason))
    const mixed = reasons.has('accepted') && reasons.has('changes')
    const status = reasons.has('verify') || reasons.has('changes') || reasons.has('due') || reasons.has('review')
      ? 'attention'
      : reasons.has('active') ? 'active' : reasons.has('accepted') ? 'accepted' : 'closed'
    counts[status]++
    return { goal, status, items, mixed }
  }).sort((a, b) => statuses.indexOf(a.status) - statuses.indexOf(b.status)
    || compareItems(a.items[0]!, b.items[0]!))

  return { goals, counts }
}
