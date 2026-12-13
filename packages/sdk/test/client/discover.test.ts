import { describe, expect, it, vi } from 'vitest'
import {
  createToolBridgeClient, type DiscoverInput, type DiscoverResult, formatResourceUri, parseResourceUri,
  RESOURCE_KINDS, type ResourceHit, type ResourceUri,
} from '../../src/client/index'

const baseUrl = 'https://bridge.example'
const project: ResourceHit = {
  kind: 'context', name: 'bridge', uri: 'context://bridge', project: true,
  path: 'device/mac/projects/bridge', deviceId: 'mac', presence: 'online',
}
const result: DiscoverResult = { state: 'found', partial: false, items: [project] }

describe('resource discovery client', () => {
  it('exports portable URI helpers and preserves an exact project query over authenticated JSON', async () => {
    expect(RESOURCE_KINDS).toEqual(['tool', 'context', 'device', 'agent', 'skill'])
    const uri: ResourceUri | null = parseResourceUri('context://Bridge')
    expect(uri).toEqual({ kind: 'context', name: 'bridge' })
    const input: DiscoverInput = { query: formatResourceUri('context', 'Bridge'), exact: true, project: true }
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(result))
    let keyIndex = 0
    const client = createToolBridgeClient({ baseUrl, sk: () => 'key-' + ++keyIndex, fetcher })
    const { signal } = new AbortController()
    expect(await client.discover(input, { signal })).toEqual(result)
    expect(await client.discover()).toEqual(result)
    expect(fetcher).toHaveBeenCalledTimes(2)
    for (const [index, [url, init]] of fetcher.mock.calls.entries()) {
      expect(url).toBe(baseUrl + '/~discover')
      expect(init).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'omit' })
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer key-' + (index + 1))
      expect(JSON.parse(String(init?.body))).toEqual(index ? {} : input)
    }
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBe(signal)
  })

  it('rejects invalid addresses, unsupported parameters and missing credentials before transport', async () => {
    const fetcher = vi.fn()
    const client = createToolBridgeClient({ baseUrl, sk: 'test', fetcher })
    await expect(client.discover({ query: 'context://bridge/%2f' })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(client.discover({ limit: 0 })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(createToolBridgeClient({ baseUrl, fetcher }).discover()).rejects.toMatchObject({ status: 401 })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects malformed, inconsistent and credential-bearing results without echoing upstream data', async () => {
    const replies = [
      Response.json({ ...result, partial: true }),
      Response.json({ ...result, items: [{ ...project, secret: 'do-not-log' }] }),
      Response.json({ code: 'permission_denied', message: 'do-not-log', retryable: false }, { status: 403 }),
    ]
    const client = createToolBridgeClient({ baseUrl, sk: 'test', fetcher: async () => replies.shift()! })
    await expect(client.discover()).rejects.toMatchObject({ kind: 'protocol' })
    await expect(client.discover()).rejects.toMatchObject({ kind: 'protocol', message: expect.not.stringContaining('do-not-log') })
    await expect(client.discover()).rejects.toMatchObject({
      kind: 'http', status: 403, code: 'permission_denied', message: expect.not.stringContaining('do-not-log'),
    })
  })
})
