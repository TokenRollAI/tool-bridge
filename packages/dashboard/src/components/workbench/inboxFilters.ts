import { type TaskItem, type taskViews, views } from './tasks'

export const inboxViews = { ...views, checked: '已核对' }
export type InboxView = keyof typeof inboxViews

// 失效或待核查可以在 updatedAt 不变时由网关推导，标记只适用当时的状态。
export function reviewKey({ task, box }: TaskItem) {
  if (task.state === 'needs_review' || (box === 'sent' && (task.state === 'expired' || task.state === 'declined'))) {
    return JSON.stringify([task.id, task.state, task.updatedAt])
  }
}

export const reviewLimit = 500

export function setReviewed(keys: string[], key: string, checked: boolean) {
  const others = keys.filter(value => value !== key)
  return checked ? [...others, key].slice(-reviewLimit) : others
}

export function filterInbox(rows: ReturnType<typeof taskViews>, search: string, reviewed: ReadonlySet<string>) {
  const words = search.trim().toLowerCase().split(/\s+/)
  const all = !words[0]
    ? rows.all
    : rows.all.filter(({ task }) => {
        const text = [task.instruction, task.to, task.id].join('\n').toLowerCase()
        return words.every(word => text.includes(word))
      })
  const matches = new Set(all.map(({ task }) => task.id))
  const found = ({ task }: TaskItem) => matches.has(task.id)
  const checked = all.filter((item) => {
    const key = reviewKey(item)
    return key !== undefined && reviewed.has(key)
  })
  const hidden = new Set(checked.map(({ task }) => task.id))
  return {
    attention: rows.attention.filter(item => found(item) && !hidden.has(item.task.id)),
    active: rows.active.filter(found),
    delivered: rows.delivered.filter(found),
    all,
    checked,
  }
}
