import { describe, expect, it } from 'vitest'
import { z } from 'zod/v4'
import { workspaceLinkChangeSchema, workspaceLinksInput, workspaceLinksSchema } from '../../src/protocol/workspaceLinks'

const left = { path: 'team/notes', uri: 'context://notes/spec.md', version: 'v1', sourceId: 'a'.repeat(64) }
const right = { ...left, uri: 'context://notes/review.md', sourceId: 'b'.repeat(64) }
const propose = { action: 'propose', left, right, revision: 0 }
const fixtureId = (n: number) => 'b26c11e3-5ef0-4f03-aedc-' + String(n).padStart(12, '0')
const id = fixtureId(1)
const proposedBy = fixtureId(2)
const proposedAt = '2026-12-17T10:00:00.000Z'
const proposal = { id, left, right, status: 'proposed', proposedAt, proposedBy }
const confirmed = { ...proposal, status: 'confirmed', confirmedBy: proposedBy, confirmedAt: proposedAt }
const result = { revision: 1, items: [proposal], unavailable: [] }

describe('workspace link protocol', () => {
  it('accepts only the requested action and server-independent inputs', () => {
    expect(workspaceLinksInput.parse({})).toEqual({})
    expect(workspaceLinksInput.safeParse({ keyId: proposedBy }).success).toBe(false)
    expect(workspaceLinkChangeSchema.parse(propose)).toEqual(propose)
    for (const action of ['confirm', 'remove']) {
      const input = { action, id, revision: 1 }
      expect(workspaceLinkChangeSchema.parse({ ...input, id: id.toUpperCase() })).toEqual(input)
      for (const extra of [{ right }, { confirmedBy: proposedBy }, { confirmedAt: proposedAt }, { id: 'other' }]) {
        expect(workspaceLinkChangeSchema.safeParse({ ...input, ...extra }).success).toBe(false)
      }
    }
    for (const extra of [
      { proposedBy }, { proposedAt }, { id }, { status: 'confirmed' }, { action: 'merge' },
      { revision: -1 }, { revision: 1.5 }, { revision: undefined }, { revision: Number.MAX_SAFE_INTEGER + 1 },
      { right: left }, { right: { ...left, version: 'v2' } }, { right: { ...left, sourceId: right.sourceId } },
      { right: { ...right, sourceId: left.sourceId } }, { right: { ...right, version: '' } },
      { right: { ...right, uri: 'tool://issues/get' } }, { right: { ...right, content: 'private' } },
    ]) expect(workspaceLinkChangeSchema.safeParse({ ...propose, ...extra }).success).toBe(false)
    for (const schema of [workspaceLinksInput, workspaceLinkChangeSchema, workspaceLinksSchema]) {
      expect(() => z.toJSONSchema(schema)).not.toThrow()
    }
  })

  it('enforces complete server stamps and one record per unordered pair regardless of version', () => {
    expect(workspaceLinksSchema.parse(result)).toEqual(result)
    expect(workspaceLinksSchema.parse({ ...result, items: [confirmed] }).items).toEqual([confirmed])
    const reverse = { ...proposal, id: fixtureId(3), left: right, right: { ...left, version: 'v2' } }
    for (const items of [
      [proposal, reverse], [proposal, { ...proposal, id: fixtureId(3) }],
      [{ ...proposal, confirmedAt: proposedAt }], [{ ...proposal, right: left }],
      [{ ...confirmed, confirmedBy: undefined }], [{ ...confirmed, confirmedAt: '2020-01-01T00:00:00Z' }],
      [{ ...proposal, proposedBy: 'not a public key id' }], [{ ...proposal, private: true }],
    ]) expect(workspaceLinksSchema.safeParse({ ...result, items }).success).toBe(false)
  })

  it('counts hidden and visible entries together, with no cross-list ID duplicates or hidden metadata', () => {
    const hidden = Array.from({ length: 24 }, (_, i) => fixtureId(i + 10))
    expect(workspaceLinksSchema.safeParse({ ...result, revision: 24, unavailable: hidden.slice(1) }).success).toBe(true)
    for (const unavailable of [hidden, [id], [hidden[0], hidden[0]], [{ id, left }]]) {
      expect(workspaceLinksSchema.safeParse({ ...result, revision: 25, unavailable }).success).toBe(false)
    }
  })
})
