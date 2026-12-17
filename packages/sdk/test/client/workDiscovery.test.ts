import { describe, expect, expectTypeOf, it } from 'vitest'
import { parseWorkDiscovery, type WorkDiscovery } from '../../src/client/index'

const observedAt = '2026-01-01T12:00:00.000Z'
const item = {
  number: 17, state: 'OPEN', matches: { codex: 1, agy: 1 }, status: 'new',
  updatedAt: observedAt, approval: 'a'.repeat(64), basis: ['url', 'branch'],
}
const preview = {
  observedAt, version: 1, kind: 'tb.work.discovery', repo: 'owner/repo', days: 14,
  sources: ['codex', 'agy'], partial: false, unmatched: { codex: 0, agy: 1 }, items: [item],
}

describe('local work discovery snapshot', () => {
  it('validates the portable subset without echoing the input or adding hidden identifiers', () => {
    expectTypeOf(parseWorkDiscovery).returns.toEqualTypeOf<WorkDiscovery>()
    expect(parseWorkDiscovery(preview)).toEqual(preview)
    const saved = { ...item, title: '核对报告', status: 'saved', goal: '移动端' }
    expect(parseWorkDiscovery({ ...preview, items: [saved] }).items[0]).toEqual(saved)
    const error = 'Invalid work discovery preview'
    for (const extra of [
      { token: 'secret' }, { approval: 'not valid' }, { approved: true }, { url: 'https://other.example' },
      { title: 'tbk_secret' }, { title: 'newline\nsecret' }, { title: 'https://token@github.com' },
      { number: '42' }, { number: -1 }, { updatedAt: 'yesterday' }, { status: 'changed' },
      { status: 'saved', goal: 'private\nsecret' }, { goal: 'other' }, { basis: ['url', 'url'] },
      { basis: [] }, { matches: { codex: 1, agy: 0 } }, { matches: { codex: 0, agy: 2 } },
    ]) expect(() => parseWorkDiscovery({ ...preview, items: [{ ...item, ...extra }] })).toThrow(error)
  })

  it('does not turn partial results into a runnable approval or accept command text as a repo', () => {
    for (const repo of ['evil/../main', 'owner/..', 'repo/-one;whoami', 'user/repo\n', 'a/hello&', 'repo/$(id)', '-flag/x', 'owner-/repo', 'OWNER/Repo']) {
      expect(() => parseWorkDiscovery({ ...preview, repo })).toThrow()
    }
    for (const input of [
      { sources: [] }, { sources: ['agy', 'agy'] }, { days: 91 }, { items: [item, item] },
      { unmatched: { codex: 1000, agy: 0 } }, { partial: true }, { items: [{ ...item, approval: undefined }] },
      { title: 'unexpected' }, { raw: 'private messages' },
    ]) expect(() => parseWorkDiscovery({ ...preview, ...input })).toThrow()
    const result = parseWorkDiscovery({ ...preview, partial: true, items: [{ ...item, approval: undefined }] })
    expect(result.items[0]?.approval).toBeUndefined()
  })
})
