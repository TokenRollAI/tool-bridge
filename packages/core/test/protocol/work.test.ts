import { describe, expect, expectTypeOf, it } from 'vitest'
import { fixedControlPlaneOpenApi, taskInputs, taskResults, type WorkChange, type WorkSnapshot } from '../../src/protocol/public'

const id = '3a55aba1-13f4-49a9-90ba-c998bc965688'
const second = 'cee850c0-2371-4410-bddb-8eb061d22df1'
const date = '2026-12-16T10:00:00.000Z'
const track = { action: 'track', revision: 0, ids: [id], goal: '移动端重连', followAt: date }
const review = { action: 'review', id, revision: 1, state: 'completed', updatedAt: date, decision: 'accepted' }
const row = { goal: track.goal, id, state: 'completed', to: 'agent://qa', updatedAt: date, decision: 'open' }
const snapshot = { items: [row], revision: 1, observedAt: date, unavailable: 0 }

describe('personal task follow-up wire', () => {
  it('documents authenticated endpoints and matches the public SDK types', () => {
    expectTypeOf(taskInputs.organize.parse).returns.toEqualTypeOf<WorkChange>()
    expectTypeOf(taskResults.work.parse).returns.toEqualTypeOf<WorkSnapshot>()
    expectTypeOf(taskResults.organize.parse).returns.toEqualTypeOf<WorkSnapshot>()
    expect(fixedControlPlaneOpenApi.components.schemas.TaskWorkInput).toMatchObject({ additionalProperties: false })
    expect(taskInputs.work.safeParse({ owner: 'other' }).success).toBe(false)
    expect(taskInputs.organize.parse({ ...track, ids: [id.toUpperCase(), second] })).toMatchObject({ ids: [id, second] })
    expect(taskInputs.organize.safeParse({ action: 'clearUnavailable', revision: 0, keep: [] }).success).toBe(true)
    expect(taskInputs.organize.safeParse({ action: 'clearUnavailable', revision: 0, keep: [id, id] }).success).toBe(false)
    expect(taskInputs.organize.parse({ action: 'untrack', revision: 123, ids: [id] })).toMatchObject({ ids: [id] })
    expect(taskInputs.organize.parse({ ...track, followAt: null })).toMatchObject({ followAt: null })
  })

  it('rejects ambiguous identities, secret-shaped labels, unrelated fields and invalid times', () => {
    expect(taskInputs.organize.safeParse({ ...track, goal: '📱'.repeat(80) }).success).toBe(true)
    for (const goal of ['📱'.repeat(81), '', 'pending ', 'e\u0301', 'a\nnext', 'b\u202e', 'a'.repeat(81),
      'tbk_test_value', 'glpat-' + 'x'.repeat(20), 'Authorization: Basic ZGVtbzpkZW1v', 'http://test.example', 'context://notes/a']) {
      expect(taskInputs.organize.safeParse({ ...track, goal }).success).toBe(false)
    }
    for (const change of [
      { ids: [] }, { ids: [id, id.toUpperCase()] }, { ids: Array.from({ length: 25 }, (_, i) => id.slice(0, -2) + String(i).padStart(2, '0')) },
      { ids: ['no'] }, { ids: [id, second], revision: -1 }, { revision: 0.1 }, { revision: Number.MAX_SAFE_INTEGER + 1 },
      { followAt: '2026-12-12' }, { followAt: '2026-12-17T12:00:00+08:00' }, { report: 'private' }, { senderId: second },
    ]) expect(taskInputs.organize.safeParse({ ...track, ...change }).success).toBe(false)
  })

  it('keeps worker receipts distinct from private decisions', () => {
    for (const state of ['pending', 'claimed', 'completed', 'needs_review', 'expired', 'declined', 'cancelled']) {
      for (const decision of ['open', 'accepted', 'changes', 'checked']) {
        const valid = decision === 'open' || (state === 'completed' && decision !== 'checked')
          || (decision === 'checked' && ['expired', 'needs_review', 'declined', 'cancelled'].includes(state))
        const item = { ...row, state, decision, ...(decision !== 'open' && { decidedAt: date }) }
        expect(taskInputs.organize.safeParse({ ...review, state, decision }).success).toBe(valid)
        expect(taskResults.work.safeParse({ ...snapshot, items: [item] }).success).toBe(valid)
      }
    }
    expect(taskResults.work.parse(snapshot)).toEqual(snapshot)
    for (const extra of [{ instruction: 'secret' }, { report: 'receipt' }, { decidedAt: date }, { decision: 'accepted' }, { followAt: date }]) {
      expect(taskResults.organize.safeParse({ ...snapshot, items: [{ ...row, ...extra }] }).success).toBe(false)
    }
    expect(taskResults.work.safeParse({ ...snapshot, items: [row, row] }).success).toBe(false)
    expect(taskResults.work.safeParse({ ...snapshot, unavailable: 100 }).success).toBe(false)
  })
})
