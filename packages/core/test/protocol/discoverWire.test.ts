import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  type DiscoverInput, discoverInputSchema, type DiscoverResult, discoverResultSchema, fixedControlPlaneOpenApi,
  formatResourceUri, parseResourceUri, RESOURCE_KINDS, type ResourceHit,
} from '../../src/protocol/public'

const agentId = '5b37b6e3-5da4-468d-bf09-32c5dafc6cb0'
const project: ResourceHit = {
  kind: 'context', name: 'bridge', uri: 'context://bridge', project: true,
  path: 'device/mac/projects/bridge', deviceId: 'mac', presence: 'online',
}
const agent: ResourceHit = { kind: 'agent', name: 'reviewer', uri: 'agent://reviewer', keyId: agentId }

describe('resource addresses', () => {
  it('canonicalizes short names, preserves context and skill selectors and avoids URL host coercion', () => {
    expect(parseResourceUri('bridge')).toBeNull()
    expect(parseResourceUri('device/mac/projects/bridge')).toBeNull()
    expect(parseResourceUri('device://127.1')).toEqual({ kind: 'device', name: '127.1' })
    expect(parseResourceUri('context://CAFE\u0301/src/Price%20%E4%BB%B7.ts')).toEqual({
      kind: 'context', name: 'café', selector: 'src/Price 价.ts',
    })
    expect(formatResourceUri('context', 'CAFE\u0301', 'src/Price 价.ts')).toBe('context://caf%C3%A9/src/Price%20%E4%BB%B7.ts')
    expect(formatResourceUri('skill', 'TEAM', 'Review/SKILL.md')).toBe('skill://team/Review/SKILL.md')
    expect(formatResourceUri('tool', 'Git', 'Diff')).toBe('tool://git/diff')
    expect(parseResourceUri('device://MAC/Projects/Bridge')).toEqual({ kind: 'device', name: 'mac', selector: 'projects/bridge' })
    expect(formatResourceUri('agent', 'Review Team')).toBe('agent://review%20team')
    for (const kind of RESOURCE_KINDS) {
      const selector = kind === 'agent' ? undefined : 'dir/文档 100%.md'
      const uri = formatResourceUri(kind, '研发 A', selector)
      expect(parseResourceUri(uri)).toEqual({ kind, name: '研发 a', selector })
    }
  })

  it('rejects ambiguous segments without including submitted credentials in exceptions', () => {
    for (const uri of [
      'file://tmp', 'Agent://x', 'agent://x/y', 'context://', 'context:///file', 'context://x/', 'context://x//y',
      'device://../path', 'device://mac:3333', 'tool://user:pwd@host', 'tool://u%40host', 'agent://u%3Apass',
      'tool://x?mode=1', 'tool://x#fragment', 'tool://x/a?b', 'context://x/a#b', 'tool://x/%',
      'skill://x/.', 'skill://x/%2e.', 'skill://x/%252e%252e', 'context://x/..', 'context://x/a%2fb',
      'context://x/%252F', 'context://x/%25%32%46', 'tool://a%2Fb', 'tool://%ef%bf', 'tool://x/a\\b',
      'context://x/%5Cdata', 'tool://x/%00', 'tool://x/a\nb', 'tool://x/a\rb', 'tool://x/%E2%80%A8',
      'device://x/\uD812', 'agent://%20', 'context://x/\t',
    ]) {
      expect(() => parseResourceUri(uri)).toThrowError(expect.objectContaining({
        code: 'invalid_argument', message: 'Invalid Tool Bridge resource URI',
      }))
      expect(discoverInputSchema.safeParse({ query: uri }).success).toBe(false)
    }
    for (const part of ['', '..', '.', 'a//z', 'x\\z', '/root', '%2F', 'a\u0000b']) {
      expect(() => formatResourceUri('context', 'demo', part)).toThrow()
    }
    expect(() => formatResourceUri('device', 'admin:pw@host')).toThrow()
    expect(() => formatResourceUri('agent', 'reviewer', 'session')).toThrow()
  })
})

describe('resource discovery wire', () => {
  it('matches public consumer types and keeps request bodies strict without synthetic defaults', () => {
    expectTypeOf(discoverInputSchema.parse).returns.toEqualTypeOf<DiscoverInput>()
    expectTypeOf(discoverResultSchema.parse).returns.toEqualTypeOf<DiscoverResult>()
    expect(discoverInputSchema.parse({})).toEqual({})
    const input = { query: 'bridge', kind: 'context', exact: true, project: true, path: project.path, limit: 100 }
    expect(discoverInputSchema.parse(input)).toEqual(input)
    for (const invalid of [
      { query: '' }, { query: ' ' }, { query: 'a'.repeat(513) }, { kind: 'node' }, { exact: 'yes' },
      { limit: 0 }, { limit: 101 }, { limit: 1.1 }, { path: '' }, { path: 'a'.repeat(513) },
      { project: 1 }, { keyId: agentId }, { args: {} },
    ]) expect(discoverInputSchema.safeParse(invalid).success).toBe(false)
  })

  it('does not let incomplete replies claim a match or expose non-public fields', () => {
    const found = { state: 'found', partial: false, items: [project] }
    for (const result of [
      found, { ...found, items: [agent] },
      { state: 'not_found', partial: false, items: [] },
      { state: 'ambiguous', partial: false, items: [project, { ...project, path: 'dev/bridge' }] },
      { state: 'partial', partial: true, items: [project] },
      { state: 'partial', partial: true, items: [] },
    ]) expect(discoverResultSchema.parse(result)).toEqual(result)
    for (const result of [
      { ...found, partial: true }, { ...found, state: 'partial' }, { ...found, items: [] },
      { ...found, state: 'not_found' }, { ...found, state: 'ambiguous' }, { ...found, rawCount: 500 },
      { ...found, items: [{ ...project, keyId: agentId }] }, { ...found, items: [{ ...agent, secret: 'private' }] },
      { ...found, items: [{ ...project, uri: 'device://mac' }] }, { ...found, items: [{ ...agent, keyId: 'not-uuid' }] },
      { ...found, items: [{ ...project, registeredBy: 'private' }] },
    ]) expect(discoverResultSchema.safeParse(result).success).toBe(false)
  })

  it('describes an authenticated JSON request and response in the shared OpenAPI artifact', () => {
    const post = fixedControlPlaneOpenApi.paths['/~discover'].post
    expect(post.security).toEqual([{ bearerAuth: [] }])
    expect(post.requestBody).toMatchObject({ required: true, content: {
      'application/json': { schema: { $ref: '#/components/schemas/DiscoverInput' } },
    } })
    expect(JSON.stringify(post.responses[200])).toContain('#/components/schemas/DiscoverResult')
    expect(fixedControlPlaneOpenApi.components.schemas.DiscoverInput).toMatchObject({ additionalProperties: false })
  })
})
