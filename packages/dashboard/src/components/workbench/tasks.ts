import { type AgentTask, groupAgentTasks } from '@tool-bridge/sdk/client'

export type Box = 'inbox' | 'sent'
export type Summary = Pick<AgentTask, 'id' | 'instruction' | 'state' | 'to' | 'updatedAt'>
export const views = { attention: '待处理', active: '进行中', delivered: '已交付', all: '全部' }
export type View = keyof typeof views

function describe(task: Summary, box: Box) {
  const received = box === 'inbox'
  switch (task.state) {
    case 'needs_review': return { label: '待核查', next: '先核实已做的工作' }
    case 'declined': return { label: '已拒绝', next: received ? '查看回复' : '查看原因，决定是否改派' }
    case 'expired': return { label: '已失效', next: received ? '查看原委托' : '确认是否仍需委托' }
    case 'pending': return received
      ? { label: '待领取', next: task.to.startsWith('session://') ? '在指定会话核对并领取' : '核对要求后领取' }
      : { label: '待领取', next: '等待对方领取' }
    case 'claimed': return { label: '进行中', next: received ? '在领取会话中交付' : '等待交付' }
    case 'completed': return { label: '已交付', next: received ? '查看报告' : '核对交付报告' }
    case 'cancelled': return { label: '已取消', next: '查看原委托' }
  }
}

function present(item: { box: Box, priority: number, task: Summary, unresolved: boolean }) {
  const details = describe(item.task, item.box)
  return { ...item, ...details, next: item.unresolved ? '继续核对收发箱' : details.next }
}

export function taskViews(sent: Summary[], inbox: Summary[], more?: Partial<Record<Box, boolean>>) {
  const groups = groupAgentTasks({ sent, inbox, more })
  return {
    attention: groups.attention.map(present),
    active: groups.active.map(present),
    delivered: groups.delivered.map(present),
    unresolved: groups.unresolved.map(present),
    all: groups.all.map(present),
  }
}

export type TaskItem = ReturnType<typeof taskViews>['all'][number]
