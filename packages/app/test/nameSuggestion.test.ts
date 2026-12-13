import { BUILTIN_CATALOG, builtinPluginBindings } from '@tool-bridge/plugins'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NodeRegistryStore, SKRegistryStore } from '@tool-bridge/core'
import { createTestApp, type TestApp } from './harness'
import { TEST_ADMIN_SK } from './fixtures'

const now = new Date().toISOString()
const deepseekPath = 'models/assistant'
const operations = ['list_calendars', 'get_free_busy']
const external = { operations, deepseekPath, allowExternal: true }
const url = 'https://gateway.test/~assistant/name'
const secret = 'model-key-only-used-in-tests'
const fetcher = vi.fn<typeof fetch>()
let tb: TestApp

function response(content: string) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] })
}

function preview(body: object, sk = TEST_ADMIN_SK, signal?: AbortSignal) {
  return tb.request(url, {
    method: 'POST', headers: { 'content-type': 'application/json', 'authorization': 'Bearer ' + sk },
    body: JSON.stringify(body), signal,
  })
}

beforeEach(async () => {
  fetcher.mockReset().mockImplementation(async () => response(JSON.stringify({ name: 'calendar', evidence: [operations[0]] })))
  vi.stubGlobal('fetch', fetcher)
  tb = await createTestApp({
    pluginCatalog: { deepseek: BUILTIN_CATALOG.deepseek! },
    pluginBindings: builtinPluginBindings({}, { include: ['deepseek'] }),
  })
  await tb.secrets.set('model', secret, now)
  await new NodeRegistryStore(tb.state).write({
    kind: 'tool', description: 'private deployment', path: deepseekPath,
    config: { kind: 'tool', provider: 'deepseek', authRef: 'model', export: 'actions' },
  }, 'test', now)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('resource naming preview', () => {
  it('needs no model to find repeated words, avoids visible conflicts and never registers', async () => {
    const input = { operations: ['getIssueById', 'list_issue_comments', 'patch.issue'] }
    const registry = new NodeRegistryStore(tb.state)
    expect(await (await preview(input)).json()).toEqual({ source: 'local', name: 'issue' })
    await expect(registry.get('issue')).rejects.toMatchObject({ code: 'not_found' })
    await registry.write({ kind: 'directory', path: 'tools/issue', description: 'in use' }, 'test', now)
    expect(await (await preview(input)).json()).toEqual({ source: 'local', name: 'issue-2' })
    const reader = await new SKRegistryStore(tb.state).write({ owner: 'agent:reviewer', scopes: [] }, now)
    expect(await (await preview(input, reader.secret)).json()).toEqual({ source: 'local', name: 'issue' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('never emits a credential-like name even after resolving a local collision', async () => {
    await new NodeRegistryStore(tb.state).write({ path: 'tools/sk', kind: 'directory', description: 'in use' }, 'test', now)
    expect(await (await preview({ operations: ['get_sk'] })).json()).toEqual({ source: 'local', name: 'service' })
  })

  it('uses the built-in plugin with only approved identifiers as model data, without credential leakage', async () => {
    const res = await preview({ ...external, operations: [...operations, operations[0]] })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ name: 'calendar', source: 'deepseek' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [input, init] = fetcher.mock.calls[0]!
    const req = new Request(input, init)
    expect(req.url).toBe('https://api.deepseek.com/chat/completions')
    expect(req.headers.get('authorization')).toBe('Bearer ' + secret)
    const body = await req.text()
    for (const value of [TEST_ADMIN_SK, secret, deepseekPath, 'private deployment']) expect(body).not.toContain(value)
    expect(JSON.parse(body)).toMatchObject({
      model: 'deepseek-flash', max_tokens: 192, stream: false, response_format: { type: 'json_object' },
      messages: [{ role: 'system' }, { role: 'user', content: JSON.stringify({ operations }) }],
    })
  })

  it('requires explicit approval, secret administration and access to a built-in provider', async () => {
    for (const input of [
      { operations, deepseekPath }, { operations, allowExternal: true },
      { ...external, endpoint: 'https://example.test' }, { ...external, operations: ['tbk_synthetic'] },
    ]) expect((await preview(input)).status).toBe(400)
    const keys = new SKRegistryStore(tb.state)
    const unauthorized = await keys.write({
      owner: 'agent:user', scopes: [{ pattern: '**', actions: ['read', 'call'] }],
    }, now)
    expect((await preview(external, unauthorized.secret)).status).toBe(403)
    const other = await keys.write({ owner: 'user:model', scopes: [{ pattern: 'system/secret', actions: ['admin'] }] }, now)
    expect((await preview(external, other.secret)).status).toBe(404)
    await tb.state.put('plugin:deepseek', { id: 'deepseek', enabled: true, endpoint: 'https://example.test' })
    expect((await preview(external)).ok).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('refuses hidden model actions even for an administrator', async () => {
    await new NodeRegistryStore(tb.state).update(deepseekPath, { virtualize: { hide: ['create_chat_completion'] } }, now)
    expect((await preview(external)).status).toBe(400)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    ['  ', 'invalid'],
    ['{"name":"../oops","evidence":["list_calendars"]}', 'invalid'],
    ['{"name":"calendar","evidence":["made_up"]}', 'invalid'],
    ['{"name":"assistant","evidence":["list_calendars"]}', 'conflict'],
    ['{"name":"system","evidence":["list_calendars"]}', 'conflict'],
  ])('falls back for unsafe or unsupported model output %s', async (content, reason) => {
    fetcher.mockResolvedValueOnce(response(content))
    expect(await (await preview(external)).json()).toEqual({ source: 'local', name: 'calendars', reason })
  })

  it('never retries an ambiguous paid operation and falls back at the shared quota', async () => {
    fetcher.mockImplementation(async () => Response.json({ error: { message: 'private failure' } }, { status: 503 }))
    for (let i = 0; i < 6; i++) {
      expect(await (await preview(external)).json()).toEqual({ source: 'local', name: 'calendars', reason: 'unavailable' })
    }
    expect(await (await preview(external)).json()).toMatchObject({ source: 'local', reason: 'limited' })
    expect(fetcher).toHaveBeenCalledTimes(6)
    expect(await (await preview({ operations })).json()).toEqual({ source: 'local', name: 'calendars' })
  })

  it('ignores late output after cancellation and makes no follow-up call', async () => {
    const controller = new AbortController()
    let outbound: AbortSignal | undefined
    fetcher.mockImplementationOnce(async (input, init) => {
      outbound = new Request(input, init).signal
      controller.abort()
      return response('{"name":"late","evidence":["list_calendars"]}')
    })
    expect(await (await preview(external, TEST_ADMIN_SK, controller.signal)).json())
      .toEqual({ source: 'local', name: 'calendars', reason: 'timeout' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(outbound?.aborted).toBe(true)
  })
})
