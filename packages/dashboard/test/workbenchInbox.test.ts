import { describe, expect, it } from 'vitest'
import { filterInbox, reviewKey, reviewLimit, setReviewed } from '../src/components/workbench/inboxFilters'
import { type Summary, taskViews } from '../src/components/workbench/tasks'

describe('长列表筛选与本窗口核对', () => {
  it('收发箱重复快照先合并再筛选，按内容、Agent 与部分任务 ID 找到最早一项', () => {
    const tasks = Array.from({ length: 124 }, (_, i): Summary => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      state: 'needs_review',
      instruction: '核查' + '结果'.repeat(1500),
      to: 'agent://ops',
      updatedAt: new Date(1000 * i).toISOString(),
    }))
    const first = tasks[0]!
    const rows = taskViews(tasks, [{ ...first, state: 'claimed', instruction: '过时内容' }])
    const key = reviewKey(rows.all.at(-1)!)!
    expect(JSON.parse(key)).toEqual([first.id, first.state, first.updatedAt])
    const checked = new Set([key])
    expect(filterInbox(rows, '过时内容', checked).all).toHaveLength(0)
    const filtered = filterInbox(rows, '  核查   OPS  8000-000000000000 ', checked)
    expect(filtered.checked).toHaveLength(1)
    expect(filtered.all[0]?.task.id).toBe(first.id)
    expect(filtered.attention).toHaveLength(0)
    expect(filterInbox(rows, '', checked).attention).toHaveLength(123)
  })

  it('标记达到上限时淘汰最早的一项，重复操作不占用额外位置', () => {
    const keys = Array.from({ length: reviewLimit }, (_, i) => String(i))
    const latest = setReviewed(setReviewed(keys, '0', true), 'new', true)
    expect(latest).toHaveLength(reviewLimit)
    expect(latest).not.toContain('1')
    expect(latest.slice(-2)).toEqual(['0', 'new'])
    expect(setReviewed(latest, '0', false)).not.toContain('0')
  })
})
