import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  fixedControlPlaneOpenApi, type NameSuggestion, type NameSuggestionInput,
  nameSuggestionInputSchema, nameSuggestionSchema,
} from '../../src/protocol/public'

const operations = ['list_calendars', 'get_free_busy']
const deepseekPath = 'internal/models/deepseek-v4.1'
const approved = { operations, deepseekPath, allowExternal: true }

describe('resource naming preview wire', () => {
  it('aligns the shared SDK types and the authenticated OpenAPI operation', () => {
    expectTypeOf(nameSuggestionInputSchema.parse).returns.toEqualTypeOf<NameSuggestionInput>()
    expectTypeOf(nameSuggestionSchema.parse).returns.toEqualTypeOf<NameSuggestion>()
    const post = fixedControlPlaneOpenApi.paths['/~assistant/name'].post
    expect(post.security).toEqual([{ bearerAuth: [] }])
    expect(post.requestBody).toMatchObject({
      required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/NameSuggestionInput' } } },
    })
    expect(JSON.stringify(post.responses[200])).toContain('#/components/schemas/NameSuggestion')
  })

  it('separates local preview from explicit approval for one named mount', () => {
    for (const valid of [{ operations }, { operations, allowExternal: false }, approved]) {
      expect(nameSuggestionInputSchema.parse(valid)).toEqual(valid)
    }
    for (const invalid of [
      { operations, allowExternal: true }, { operations, deepseekPath },
      { operations, deepseekPath, allowExternal: false },
      { ...approved, apiKey: 'private' }, { ...approved, prompt: 'free form' },
      { ...approved, operations: [{ name: 'read', arguments: {} }] },
    ]) expect(nameSuggestionInputSchema.safeParse(invalid).success).toBe(false)
  })

  it('bounds identifiers and rejects paths that can change meaning during URL normalization', () => {
    const maximum = { ...approved, operations: Array.from({ length: 16 }, () => 'A'.repeat(64)), deepseekPath: 'b'.repeat(256) }
    expect(nameSuggestionInputSchema.safeParse(maximum).success).toBe(true)
    for (const invalid of [
      [], Array(17).fill('a'), ['a'.repeat(65)], [''], ['1query'], ['_query'],
      ['name/command'], ['Show prices'], ['read\nprivate'], ['read?file=doc'], ['查询'],
    ]) expect(nameSuggestionInputSchema.safeParse({ operations: invalid }).success).toBe(false)
    for (const path of [
      '', 'a'.repeat(257), 'DeepSeek', '.hidden', '/foo', 'tools/', 'a//b', 'tools/..', 'tools/./deepseek',
      'tools/%2e', 'a\\b', 'a?b', 'a#b', 'https://example.test', 'user:pass@host', 'tool://deepseek', 'tool/~help',
    ]) expect(nameSuggestionInputSchema.safeParse({ ...approved, deepseekPath: path }).success).toBe(false)
  })

  it('rejects recognizable credentials even when their characters fit the identifier grammar', () => {
    for (const token of ['tbk_fake', 'sk-fake', 'sk_live_fake', 'ghp_fake', 'github_pat_fake', 'xoxb-fake', 'AKIA' + 'X'.repeat(16), 'eyJhbGci.eyJpc3Mi.test']) {
      expect(nameSuggestionInputSchema.safeParse({ operations: [token] }).success).toBe(false)
      expect(nameSuggestionInputSchema.safeParse({ ...approved, deepseekPath: 'models/' + token.toLowerCase() }).success).toBe(false)
    }
  })

  it('requires a single safe short name and a stable source and fallback reason', () => {
    for (const name of ['a', 'calendar', 'cal-v2-test', 'a'.repeat(48)]) {
      expect(nameSuggestionSchema.parse({ name, source: 'deepseek' })).toEqual({ name, source: 'deepseek' })
    }
    for (const reason of ['unavailable', 'invalid', 'conflict', 'timeout', 'limited']) {
      expect(nameSuggestionSchema.parse({ name: 'calendar', source: 'local', reason })).toMatchObject({ reason })
    }
    for (const name of ['', 'a'.repeat(49), 'Calendar', '1-calendar', '-cal', 'cal-', 'cal--day', 'a_b', 'a.b', 'a/b', 'sk-fake']) {
      expect(nameSuggestionSchema.safeParse({ name, source: 'local' }).success).toBe(false)
    }
    expect(nameSuggestionSchema.safeParse({ name: 'cal', source: 'local', reason: 'raw error' }).success).toBe(false)
    expect(nameSuggestionSchema.safeParse({ name: 'cal', source: 'deepseek', raw: 'private' }).success).toBe(false)
  })
})
