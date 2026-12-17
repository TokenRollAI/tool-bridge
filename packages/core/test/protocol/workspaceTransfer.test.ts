import { describe, expect, it } from 'vitest'
import { fixedControlPlaneOpenApi, workspaceMaterialSchema, workspaceToolInputs, workspaceToolResults } from '../../src/protocol/public'

const path = 'team/issues'
const uri = 'tool://issues/find'
const sourceId = 'a'.repeat(64)
describe('explicit workspace operations', () => {
  it('publishes pinned operations and private links, distinct from device project reads', () => {
    const { paths } = fixedControlPlaneOpenApi
    for (const name of ['tools/resolve', 'tools/call', 'materials/resolve', 'materials/open', 'links/list', 'links/change'] as const) {
      const { post } = paths[`/~workspace/${name}` as const]
      expect(post.security).toEqual([{ bearerAuth: [] }])
      expect(post.requestBody.required).toBe(true)
      expect(post.responses[200]).toHaveProperty('content')
      expect(post.responses).toHaveProperty('409')
    }
  })
  it('requires explicit selection and rejects extra call controls and ambiguous material addresses', () => {
    const call = { uri, path, sourceId, arguments: {} }
    expect(workspaceToolInputs.call.parse(call)).toEqual(call)
    expect(workspaceToolResults.call.safeParse({ uri, path, sourceId }).success).toBe(false)
    for (const extra of [
      { arguments: { '~delivery': 'mailbox' } }, { path: 'remote/../issues' }, { sourceId: '' },
      { uri: 'tool://issues/find/all' }, { uri: 'tool://issues' }, { key: 'secret' },
    ]) expect(workspaceToolInputs.call.safeParse({ ...call, ...extra }).success).toBe(false)
    const ref = { uri: 'context://docs/App.md', path: 'team/docs', sourceId, version: 'v1' }
    expect(workspaceMaterialSchema.parse(ref)).toEqual(ref)
    for (const value of ['context://docs', 'context://docs/A?secret', 'context://docs/..', 'tool://docs/get', 'context://docs/private%2Fkey', 'context://docs/tbk_secret']) {
      expect(workspaceMaterialSchema.safeParse({ ...ref, uri: value }).success).toBe(false)
    }
  })
})
