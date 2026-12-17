import { describe, expect, it, vi } from 'vitest'
import { createToolBridgeClient, parseTaskMaterials, parseWorkspaceMaterial, ToolBridgeClientError, type WorkspaceMaterial } from '../../src/client/index'

const baseUrl = 'https://gateway.test'
const sk = 'test-key'
const sourceId = 'a'.repeat(64)
const tool = { uri: 'tool://issues/find', path: 'team/issues' }
const info = { ...tool, command: 'find', effect: 'read', sourceId, inputSchema: {}, provider: 'http' }
const call = { ...tool, sourceId, arguments: { id: 42 } }
const target = { uri: 'context://spec/release.md', path: 'inputs/spec' }
const left: WorkspaceMaterial = { ...target, sourceId, version: 'version-1' }
const right: WorkspaceMaterial = { uri: 'context://result/check.md', path: 'outputs/result', sourceId: 'b'.repeat(64), version: 'v7' }
const doc = { ...left, contentType: 'text/plain', content: 'Example' }
const now = '2026-01-01T08:00:00Z'
const id = '304358f9-8ade-4530-afbb-b4344611efcd'
const draft = { id, proposedBy: id, proposedAt: now, left, right, status: 'proposed' }

function setup(...responses: unknown[]) {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()))
  return { fetcher, ...createToolBridgeClient({ baseUrl, sk, fetcher }) }
}

describe('verified material and tool client', () => {
  it('parses local references with the same limits as the wire and returns only client errors', () => {
    expect(parseWorkspaceMaterial(left)).toEqual(left)
    expect(parseTaskMaterials([left, right])).toEqual([left, right])
    expect(() => parseWorkspaceMaterial(doc)).toThrow(ToolBridgeClientError)
    expect(() => parseTaskMaterials([left, left])).toThrow(ToolBridgeClientError)
    expect(() => parseTaskMaterials([])).toThrow(ToolBridgeClientError)
  })

  it('uses the authenticated dedicated operations without changing request bodies', async () => {
    const { workspace, fetcher } = setup(info, { ...tool, sourceId, content: 42 }, left, doc)
    expect(await workspace.resolveTool(tool)).toEqual(info)
    expect((await workspace.callTool(call)).content).toBe(42)
    expect(await workspace.material(target)).toEqual(left)
    expect(await workspace.open(left)).toEqual(doc)
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['tools/resolve', 'tools/call', 'materials/resolve', 'materials/open']
      .map(path => baseUrl + '/~workspace/' + path))
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([tool, call, target, left])
  })

  it('rejects stale identities, controls, rewritten receipts and unsupported gateways without falling back', async () => {
    const { workspace, fetcher } = setup({ ...info, command: 'another' }, { ...tool, sourceId: 'f'.repeat(64), content: {} },
      { ...left, path: 'other/spec' }, { ...doc, version: 'v2' })
    await expect(workspace.resolveTool(tool)).rejects.toThrow()
    await expect(workspace.callTool(call)).rejects.toThrow()
    await expect(workspace.material(target)).rejects.toThrow()
    await expect(workspace.open(left)).rejects.toThrow()
    await expect(workspace.callTool({ ...call, arguments: { '~delivery': 'mailbox' } })).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledTimes(4)
    fetcher.mockResolvedValueOnce(new Response(null, { status: 404 }))
    await expect(workspace.callTool(call)).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledTimes(5)
  })

  it('checks the revision, both references and every confirmation receipt without retrying writes', async () => {
    const state = { revision: 1, items: [draft], unavailable: [] }
    const approved = { ...draft, status: 'confirmed', confirmedBy: id, confirmedAt: now }
    const { workspace, fetcher } = setup(state, state, state, { ...state, revision: 2, items: [approved] }, { ...state, revision: 3 })
    const proposal = { action: 'propose' as const, revision: 0, left, right }
    expect(await workspace.links({})).toEqual(state)
    expect(await workspace.changeLink(proposal)).toEqual(state)
    await expect(workspace.changeLink({ ...proposal, left: { ...left, version: 'other' } })).rejects.toMatchObject({ outcome: 'unknown' })
    expect((await workspace.changeLink({ action: 'confirm', revision: 1, id })).items[0]?.status).toBe('confirmed')
    await expect(workspace.changeLink({ action: 'remove', revision: 2, id })).rejects.toMatchObject({ outcome: 'unknown' })
    expect(fetcher).toHaveBeenCalledTimes(5)
  })
})
