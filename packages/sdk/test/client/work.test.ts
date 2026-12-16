import { describe, expect, it, vi } from 'vitest'
import { createToolBridgeClient, groupWork, type WorkChange, type WorkItem, type WorkSnapshot } from '../../src/client/index'

const baseUrl = 'https://gateway.example'
const observedAt = '2026-12-17T10:00:00.000Z'
const later = '2026-12-17T12:00:00.000Z'
const goal = '验证移动端'
const sk = 'tbk_private_example'
const row = (change: Partial<WorkItem> = {}): WorkItem => ({
  id: crypto.randomUUID(), goal, decision: 'open', updatedAt: observedAt,
  state: 'completed', to: 'agent://qa', ...change,
})
const snapshot = (items: WorkItem[]): WorkSnapshot => ({ observedAt, revision: 1, unavailable: 0, items })
const completed = row()
const track: WorkChange = { action: 'track', revision: 0, ids: [completed.id], goal }

describe('personal work across agents', () => {
  it('counts one explicit goal across revisits and keeps conflicting evidence visible', () => {
    const input = snapshot([
      row({ decision: 'accepted', decidedAt: observedAt }), row({ decision: 'changes', decidedAt: observedAt }),
      row({ state: 'pending', followAt: later }), row({ state: 'needs_review' }), row({ state: 'claimed', followAt: observedAt }), completed,
      row({ goal: goal + ' v2', state: 'cancelled' }), row({ goal: '日常', state: 'pending' }),
      row({ goal: '公告', decision: 'accepted', decidedAt: observedAt }),
      row({ goal: '公告', decision: 'checked', state: 'expired', decidedAt: observedAt }),
    ])
    const original = structuredClone(input)
    const { counts, goals } = groupWork(input)
    expect(input).toEqual(original)
    expect(counts).toEqual({ total: 4, active: 1, accepted: 1, attention: 1, closed: 1 })
    expect(goals.map(g => g.goal)).toEqual([goal, '日常', '公告', goal + ' v2'])
    expect(goals[0]?.mixed).toBe(true)
    expect(goals[0]?.items.map(i => i.reason)).toEqual(['verify', 'changes', 'due', 'review', 'active', 'accepted'])
  })

  it('uses server observation time and never mistakes a report or an expired lease for acceptance', () => {
    const input = snapshot([row({ state: 'pending', followAt: later }), row({ decision: 'accepted', decidedAt: observedAt })])
    expect(groupWork(input).counts.active).toBe(1)
    expect(groupWork({ ...input, observedAt: later }).counts.attention).toBe(1)
    expect(groupWork(snapshot([completed])).goals[0]?.items[0]?.reason).toBe('review')
    expect(groupWork(snapshot([row({ state: 'needs_review', decision: 'checked', decidedAt: observedAt })])).counts.closed).toBe(1)
  })

  it('uses the authenticated non-redirecting client and checks revision and identity on writes', async () => {
    const result = snapshot([completed])
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(result))
    const client = createToolBridgeClient({ baseUrl, sk, fetcher })
    const { signal } = new AbortController()
    await expect(client.tasks.work({}, { signal })).resolves.toEqual(result)
    await expect(client.tasks.organize(track)).resolves.toEqual(result)
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([baseUrl + '/~tasks/work', baseUrl + '/~tasks/organize'])
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ signal, method: 'POST', redirect: 'error' })
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('authorization')).toBe('Bearer ' + sk)
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual(track)
    for (const changed of [{ followAt: later }, { revision: 1 }, { ids: [crypto.randomUUID()] }, { goal: 'unrelated' }]) {
      await expect(client.tasks.organize({ ...track, ...changed })).rejects.toMatchObject({ kind: 'protocol' })
    }
    await expect(client.tasks.organize({ action: 'untrack', revision: 0, ids: track.ids })).rejects.toMatchObject({ kind: 'protocol' })
    await expect(client.tasks.organize({
      action: 'review', revision: 0, decision: 'accepted', id: completed.id, updatedAt: observedAt, state: 'completed',
    })).rejects.toMatchObject({ kind: 'protocol' })
    await expect(client.tasks.organize({ action: 'untrack', revision: 0, ids: [crypto.randomUUID()] })).resolves.toEqual(result)
  })

  it('does not send invalid metadata or echo private response details', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ code: 'permission_denied', message: 'private label' }, { status: 403 }))
    const client = createToolBridgeClient({ baseUrl, sk, fetcher })
    await expect(client.tasks.organize({ ...track, goal: sk })).rejects.toMatchObject({ code: 'invalid_argument' })
    await expect(createToolBridgeClient({ baseUrl: 'http://gateway.example', sk, fetcher }).tasks.work({})).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
    await expect(client.tasks.work({})).rejects.toMatchObject({ message: expect.not.stringContaining('private label'), status: 403 })
    fetcher.mockResolvedValueOnce(Response.json(snapshot([{ ...completed, ...{ report: 'private report' } }])))
    await expect(client.tasks.work({})).rejects.toMatchObject({ kind: 'protocol', message: expect.not.stringContaining('private report') })
  })
})
