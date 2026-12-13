import { describe, expect, it, vi } from 'vitest'
import {
  createToolBridgeClient, type NameSuggestion, type NameSuggestionInput, parseNameSuggestionInput,
} from '../../src/client/index'

const baseUrl = 'https://bridge.example'
const operations = ['list_calendars', 'get_free_busy']
const approved: NameSuggestionInput = { operations, deepseekPath: 'internal/deepseek', allowExternal: true }
const local: NameSuggestion = { name: 'calendars', source: 'local' }
const assisted: NameSuggestion = { name: 'calendar', source: 'deepseek' }

describe('resource naming preview client', () => {
  it('sends one authenticated JSON POST with no default external approval, redirect or retry', async () => {
    const results: NameSuggestion[] = [local, assisted, { ...local, reason: 'timeout' }]
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(results.shift()))
    const client = createToolBridgeClient({ baseUrl, sk: 'key', fetcher })
    const { signal } = new AbortController()
    expect(await client.suggestName({ operations }, { signal })).toEqual(local)
    expect(await client.suggestName(approved)).toEqual(assisted)
    expect(await client.suggestName(approved)).toEqual({ ...local, reason: 'timeout' })
    expect(fetcher).toHaveBeenCalledTimes(3)
    for (const [index, [url, init]] of fetcher.mock.calls.entries()) {
      expect(url).toBe(baseUrl + '/~assistant/name')
      expect(init).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'omit' })
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer key')
      expect(JSON.parse(String(init?.body))).toEqual(index === 0 ? { operations } : approved)
    }
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBe(signal)
  })

  it('validates the preview before rendering or resolving credentials, without quoting invalid inputs', async () => {
    const fetcher = vi.fn()
    const sk = vi.fn(() => 'key')
    const client = createToolBridgeClient({ baseUrl, sk, fetcher })
    expect(parseNameSuggestionInput(approved)).toEqual(approved)
    const invalid = { ...approved, operations: ['tbk_do_not_expose'] }
    expect(() => parseNameSuggestionInput(invalid)).toThrowError(expect.objectContaining({
      code: 'invalid_argument', message: expect.not.stringContaining('tbk_do_not_expose'),
    }))
    await expect(client.suggestName(invalid)).rejects.toMatchObject({ kind: 'invalid' })
    await expect(client.suggestName({ operations, deepseekPath: 'model' })).rejects.toMatchObject({ kind: 'invalid' })
    expect(sk).not.toHaveBeenCalled()
    await expect(createToolBridgeClient({ baseUrl, fetcher }).suggestName({ operations })).rejects.toMatchObject({ status: 401 })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('requires HTTPS or loopback for the external provider, while preserving local gateway support', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(local))
    const sk = vi.fn(() => 'key')
    for (const address of ['http://remote.example', 'https://gateway.example/prefix', 'http://127.1', '/relative']) {
      await expect(createToolBridgeClient({ baseUrl: address, sk, fetcher }).suggestName(approved))
        .rejects.toMatchObject({ kind: 'invalid' })
    }
    expect(sk).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
    await createToolBridgeClient({ baseUrl: 'http://127.0.0.1:8787', sk, fetcher }).suggestName(approved)
    await createToolBridgeClient({ baseUrl: 'http://private.example', sk, fetcher }).suggestName({ operations })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('never retries unknown outcomes or forwards raw model and gateway diagnostics', async () => {
    const responses = [
      Response.json({ code: 'unavailable', message: 'private diagnostics', retryable: true }, { status: 503 }),
      Response.json({ ...assisted, secret: 'private diagnostics' }),
      Response.json(assisted),
    ]
    const fetcher = vi.fn<typeof fetch>(async () => responses.shift()!)
    const client = createToolBridgeClient({ baseUrl, sk: 'key', fetcher })
    await expect(client.suggestName(approved)).rejects.toMatchObject({
      code: 'unavailable', status: 503, message: expect.not.stringContaining('private'),
    })
    await expect(client.suggestName(approved)).rejects.toMatchObject({ kind: 'protocol', message: expect.not.stringContaining('private') })
    await expect(client.suggestName({ operations })).rejects.toMatchObject({ kind: 'protocol' })
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
})
