import type { AgentTask } from '@tool-bridge/sdk/client'

export type Box = 'inbox' | 'sent'
export type Summary = Pick<AgentTask, 'id' | 'instruction' | 'state' | 'to' | 'updatedAt'>
export const views = { attention: '待处理', active: '进行中', delivered: '已交付', all: '全部' }
export type View = keyof typeof views

function describe(task: Summary, box: Box) {
  const received = box === 'inbox'
  switch (task.state) {
    case 'needs_review': return { label: '待核查', next: '先核实已做的工作', priority: 0 }
    case 'declined': return { label: '已拒绝', next: received ? '查看回复' : '查看原因，决定是否改派', priority: received ? 3 : 1 }
    case 'expired': return { label: '已失效', next: received ? '查看原委托' : '确认是否仍需委托', priority: received ? 3 : 1 }
    case 'pending': return received
      ? { label: '待领取', next: task.to.startsWith('session://') ? '在指定会话核对并领取' : '核对要求后领取', priority: 2 }
      : { label: '待领取', next: '等待对方领取', priority: 3 }
    case 'claimed': return { label: '进行中', next: received ? '在领取会话中交付' : '等待交付', priority: 3 }
    case 'completed': return { label: '已交付', next: received ? '查看报告' : '核对交付报告', priority: 3 }
    case 'cancelled': return { label: '已取消', next: '查看原委托', priority: 3 }
  }
}

// 失效和待核查由读取时推导，两次响应可能拥有相同的 updatedAt。
function isNewer(task: Summary, previous: Summary) {
  const delta = Date.parse(task.updatedAt) - Date.parse(previous.updatedAt)
  if (delta !== 0) return delta > 0
  return (previous.state === 'pending' && task.state !== 'pending')
    || (previous.state === 'claimed' && ['needs_review', 'declined', 'completed'].includes(task.state))
}

export function taskViews(sent: Summary[], inbox: Summary[]) {
  // 同一身份可以兼任双方。先合并可见范围，状态采用较新的快照。
  const tasks = new Map<string, { inbox: boolean, sent: boolean, task: Summary }>()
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
    return { task, box, ...describe(task, box) }
  }).sort((a, b) => Date.parse(b.task.updatedAt) - Date.parse(a.task.updatedAt))

  return {
    attention: all.filter(row => row.priority < 3).sort((a, b) => a.priority - b.priority),
    active: all.filter(({ task, box }) => task.state === 'claimed' || (task.state === 'pending' && box === 'sent')),
    delivered: all.filter(({ task }) => task.state === 'completed'),
    all,
  }
}

export type TaskItem = ReturnType<typeof taskViews>['all'][number]
