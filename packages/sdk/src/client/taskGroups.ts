import type { AgentTask } from '@tool-bridge/core/protocol'

type Summary = Pick<AgentTask, 'id' | 'updatedAt' | 'state'>
type Box = 'inbox' | 'sent'

function priority(state: AgentTask['state'], box: Box) {
  if (state === 'needs_review') return 0
  if (box === 'sent' && (state === 'declined' || state === 'expired')) return 1
  if (box === 'inbox' && state === 'pending') return 2
  return 3
}

// 失效和待核查由读取时推导，两次响应可能拥有相同的 updatedAt。
function isNewer(task: Summary, previous: Summary) {
  const delta = Date.parse(task.updatedAt) - Date.parse(previous.updatedAt)
  if (delta !== 0) return delta > 0
  return (previous.state === 'pending' && task.state !== 'pending')
    || (previous.state === 'claimed' && ['needs_review', 'declined', 'completed'].includes(task.state))
}

/**
 * Group the loaded pages for one login. This does not fetch pages or check
 * permissions. Project away any private fields before passing a summary.
 */
export function groupAgentTasks<T extends Summary>({ sent, inbox, more }: {
  inbox: readonly T[]
  /** Mark a perspective incomplete if a page is missing, unavailable or has a cursor. */
  more?: Partial<Record<Box, boolean>>
  sent: readonly T[]
}) {
  // 同一身份可以兼任双方。先合并可见范围，状态采用较新的快照。
  const tasks = new Map<string, { inbox: boolean, sent: boolean, task: T }>()
  for (const box of ['sent', 'inbox'] as const) {
    for (const task of box === 'sent' ? sent : inbox) {
      const item = tasks.get(task.id) ?? { task, sent: false, inbox: false }
      item[box] = true
      if (isNewer(task, item.task)) item.task = task
      tasks.set(task.id, item)
    }
  }

  const all = Array.from(tasks.values(), ({ task, sent, inbox }) => {
    const box: Box = inbox && (!sent || task.state === 'pending' || task.state === 'claimed') ? 'inbox' : 'sent'
    // A sender can also control the recipient. Absence from an incomplete
    // page cannot establish that somebody else is responsible.
    const unresolved = (!inbox && !!more?.inbox && task.state === 'pending')
      || (!sent && !!more?.sent && (task.state === 'declined' || task.state === 'expired'))
    return { task, box, priority: priority(task.state, box), unresolved }
  }).sort((a, b) => Date.parse(b.task.updatedAt) - Date.parse(a.task.updatedAt))

  return {
    attention: all.filter(row => row.priority < 3).sort((a, b) => a.priority - b.priority),
    active: all.filter(({ task, box, unresolved }) => task.state === 'claimed' || (task.state === 'pending' && box === 'sent' && !unresolved)),
    unresolved: all.filter(row => row.unresolved),
    delivered: all.filter(({ task }) => task.state === 'completed'),
    all,
  }
}
