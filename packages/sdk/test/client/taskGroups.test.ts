import { describe, expect, it } from 'vitest'
import { type AgentTask, groupAgentTasks, isSensitiveWorkspaceText } from '../../src/client/index'

function task(id: string, state: AgentTask['state'], second = 0) {
  return { id, state, updatedAt: new Date(second * 1000).toISOString() }
}

describe('groupAgentTasks', () => {
  it('merges both perspectives, keeps receipt facts and ranks actionable items first', () => {
    const sent = [task('lost', 'claimed'), task('old', 'declined', 1), task('queued', 'pending', 2), task('seen', 'completed')]
    const inbox = [task('lost', 'needs_review'), task('review', 'pending', 9), task('seen', 'claimed'), task('gone', 'expired')]
    const groups = groupAgentTasks({ inbox, sent })
    expect(groups.all).toHaveLength(6)
    expect(groups.attention.map(({ task, box }) => [task.id, task.state, box])).toEqual([
      ['lost', 'needs_review', 'sent'], ['old', 'declined', 'sent'], ['review', 'pending', 'inbox'],
    ])
    expect(groups.active.map(row => row.task.id)).toEqual(['queued'])
    expect(groups.delivered.map(row => row.task.id)).toEqual(['seen'])
  })

  it('does not infer a different owner from missing pages in the other box', () => {
    const pending = task('self', 'pending')
    const declined = task('declined', 'declined')
    const page = { sent: [pending], inbox: [declined] }
    const incomplete = groupAgentTasks({ ...page, more: { sent: true, inbox: true } })
    expect(incomplete.unresolved).toHaveLength(2)
    expect(incomplete.active).toEqual([])
    const loaded = groupAgentTasks({ sent: [pending, declined], inbox: [declined, pending] })
    expect(loaded.unresolved).toEqual([])
    expect(loaded.attention.map(row => row.box)).toEqual(['sent', 'inbox'])
    expect(groupAgentTasks(page).active[0]?.task).toEqual(pending)
  })

  it('a newer page can supersede a pending task, including within the same box', () => {
    const earlier = task('current', 'pending', 1)
    const later = task('current', 'claimed', 2)
    const result = groupAgentTasks({ inbox: [later, earlier], sent: [earlier] })
    expect(result.attention).toHaveLength(0)
    expect(result.active[0]).toMatchObject({ task: later, box: 'inbox' })
    expect(result.all).toHaveLength(1)
  })
})

it('screens decoded public workspace text for credentials without blocking ordinary resources', () => {
  for (const value of ['X-Api-Key: demo', 'Authorization: Basic ZGVtbzpkZW1v', 'Basic ZGVtbzpkZW1v', 'api_key = demo', 'BEARER demo', 'folder/local_key']) {
    expect(isSensitiveWorkspaceText(value, 'LOCAL_KEY')).toBe(true)
  }
  for (const value of ['tool://secret', 'context://docs/passwords.md', 'release-review']) {
    expect(isSensitiveWorkspaceText(value)).toBe(false)
  }
})
