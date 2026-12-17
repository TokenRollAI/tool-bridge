import {
  KEY_NODE, NodeRegistryStore, SKRegistryStore, type TreeNode,
} from '@tool-bridge/core'
import { workspaceToolResults } from '@tool-bridge/core/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bearer, createTestApp } from './harness'
import { TEST_ADMIN_SK } from './fixtures'

const path = 'team/issues'
const uri = 'tool://issues/tb_get'
const selection = { path, uri }
const inputSchema = {
  type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false,
}
const definition = { method: 'GET', name: 'ReadIssue', pathTemplate: '/issues/{id}', description: 'lookup', inputSchema }
const config = { kind: 'http', endpoint: 'https://upstream.test', tools: [definition] }
const virtualize = { prefix: 'tb_', rename: { ReadIssue: 'Get' } }
const mount = { path, kind: 'http', description: 'fixture', config, virtualize }
const args = { id: 'item 1' }
const now = '2026-01-01T00:00:00.000Z'
const result = { title: 'private response' }

async function setup() {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(result))
  vi.stubGlobal('fetch', fetch)
  const app = await createTestApp()
  const keys = new SKRegistryStore(app.state)
  const registry = new NodeRegistryStore(app.state)
  const worker = await keys.write({ owner: 'user:reader', scopes: [{ pattern: path, actions: ['read', 'call'] }] }, now)
  const post = (route: string, body: object, key = worker.secret) =>
    app.request('https://tb.test/' + route, bearer(key, {
      method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'accept': 'application/json' },
    }))
  const register = async (patch: object = {}, key = TEST_ADMIN_SK) => {
    const response = await post(path + '/~register', { ...mount, ...patch }, key)
    expect(response.status).toBe(200)
  }
  await register()
  const resolve = (body: object = selection, key?: string) => post('~workspace/tools/resolve', body, key)
  const info = async () => {
    const response = await resolve()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    return workspaceToolResults.resolve.parse(await response.json())
  }
  const call = (sourceId: string, input: object = args, key?: string) =>
    post('~workspace/tools/call', { ...selection, sourceId, arguments: input }, key)
  return { app, call, fetch, info, keys, post, register, registry, resolve, worker }
}

afterEach(() => vi.unstubAllGlobals())

describe('workspace HTTP queries', () => {
  it('pins the exposed name and GET provider, never contacts the upstream while resolving', async () => {
    const { call, fetch, info, registry, resolve } = await setup()
    const binding = await info()
    expect(binding).toEqual({ ...selection, sourceId: expect.stringMatching(/^[a-f0-9]{64}$/), inputSchema,
      provider: 'http', command: 'tb_get', effect: 'read' })
    await registry.update(path, { description: 'renamed' }, now)
    expect(await info()).toEqual(binding)
    for (const other of ['tool://issues/readissue', 'tool://issues/get', 'tool://issues/unknown']) {
      expect((await resolve({ path, uri: other })).status).toBe(404)
    }
    expect(fetch).not.toHaveBeenCalled()
    const res = await call(binding.sourceId)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ ...selection, sourceId: binding.sourceId, content: result })
    expect(fetch).toHaveBeenCalledExactlyOnceWith('https://upstream.test/issues/item%201', { method: 'GET', headers: {} })
  })

  it('rejects malformed paths, controls, extra fields and invalid arguments before dispatch', async () => {
    const { call, fetch, info, post, resolve } = await setup()
    const { sourceId } = await info()
    for (const body of [
      { path, uri: 'tool://other/tb_get' }, { path, uri: 'tool://issues' }, { path, uri: uri + '/other' },
      { path: path + '/', uri }, { path, uri, command: 'other' }, { path, uri: 'tool://issues/%2F' },
      { path, uri: 'tool://issues/~help' },
    ]) expect((await resolve(body)).status).toBe(400)
    for (const input of [{}, { id: 1 }, { id: '..' }, { ...args, x: true }, { ...args, '~delivery': 'mailbox' }]) {
      expect((await call(sourceId, input)).status).toBe(400)
    }
    const body = { ...selection, sourceId, arguments: args }
    expect((await post('~workspace/tools/call', { ...body, effect: 'read' })).status).toBe(400)
    expect((await post('~workspace/tools/call?delivery=realtime', body)).status).toBe(400)
    expect((await call('a'.repeat(64))).status).toBe(409)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects hidden, ambiguous, non-query and invalid contracts while ordinary invoke still works', async () => {
    const { fetch, post, register, resolve } = await setup()
    await register({ virtualize: { ...virtualize, hide: [definition.name] } })
    expect((await resolve()).status).toBe(404)
    await register({ config: { ...config, tools: [definition, { ...definition, name: 'get' }] } })
    expect((await resolve()).status).toBe(400)
    for (const patch of [
      { effect: 'write' }, { effect: 'unknown' }, { confirm: true }, { inputSchema: undefined },
      { inputSchema: { type: 'array' } }, { inputSchema: { type: 'object', properties: { id: 'bad' } } },
      { method: 'POST', effect: 'read' },
    ]) {
      await register({ config: { ...config, tools: [{ ...definition, ...patch }] } })
      expect((await resolve()).status).toBe(503)
    }
    expect(fetch).not.toHaveBeenCalled()
    expect((await post(path + '/tb_get', args)).status).toBe(200)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('fails closed on a replacement, a shadowing child, a missing generation or a schema change', async () => {
    const { app, call, fetch, info, register, registry, resolve } = await setup()
    const binding = await info()
    await register()
    expect((await call(binding.sourceId)).status).toBe(409)
    const second = await info()
    await register({ config: { ...config, tools: [{ ...definition, inputSchema: { type: 'object' } }] } })
    expect((await call(second.sourceId)).status).toBe(409)
    const third = await info()
    await registry.write({ path: path + '/tb_get', kind: 'directory', description: '' }, 'fixture', now)
    expect((await call(third.sourceId)).status).toBe(404)
    await registry.delete(path + '/tb_get')
    const legacy: TreeNode = { ...await registry.get(path) }
    delete legacy.registrationId
    await app.state.put(KEY_NODE + path, legacy)
    expect((await resolve()).status).toBe(503)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('pins the encrypted credential generation across same-name replacement and never returns it', async () => {
    const { app, call, fetch, info, register } = await setup()
    await app.secrets.set('fixture-auth', 'fixture-token', now)
    await register({ config: { ...config, authRef: 'fixture-auth' } })
    const binding = await info()
    expect(JSON.stringify(binding)).not.toContain('fixture-')
    expect((await call(binding.sourceId)).status).toBe(200)
    expect(fetch.mock.calls[0]?.[1]?.headers).toEqual({ Authorization: 'Bearer fixture-token' })
    await app.secrets.delete('fixture-auth')
    await app.secrets.set('fixture-auth', 'replacement', now)
    expect((await call(binding.sourceId)).status).toBe(409)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('allows two authorized identities to compare sources without granting access to a third', async () => {
    const { call, fetch, info, keys, resolve, worker } = await setup()
    const second = await keys.write({ owner: 'user:second', scopes: worker.key.scopes }, now)
    const third = await keys.write({ owner: 'user:third', scopes: [{ pattern: path, actions: ['read'] }] }, now)
    const binding = await info()
    expect(await (await resolve(selection, second.secret)).json()).toEqual(binding)
    expect((await call(binding.sourceId, args, second.secret)).status).toBe(200)
    expect((await resolve(selection, third.secret)).status).toBe(404)
    expect((await call(binding.sourceId, args, third.secret)).status).toBe(404)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('withholds transport details and does not retry a failed request', async () => {
    const { call, fetch, info } = await setup()
    const { sourceId } = await info()
    fetch.mockRejectedValueOnce(new Error('timeout: private request details'))
    const response = await call(sourceId)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ retryable: false, message: expect.not.stringContaining('private') })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('blocks a different node even when the same URI is unique for both callers', async () => {
    const { fetch, info, keys, post, resolve } = await setup()
    const other = 'sandbox/issues'
    const second = await keys.write({ owner: 'user:second', scopes: [{ pattern: other, actions: ['read', 'call'] }] }, now)
    expect((await post(other + '/~register', { ...mount, path: other }, TEST_ADMIN_SK)).status).toBe(200)
    const { sourceId } = await info()
    const address = { uri, path: other }
    const alternate = await resolve(address, second.secret)
    expect(workspaceToolResults.resolve.parse(await alternate.json()).sourceId).not.toBe(sourceId)
    const response = await post('~workspace/tools/call', { ...address, sourceId, arguments: args }, second.secret)
    expect(response.status).toBe(409)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rechecks the caller and the registering key and discards late replies', async () => {
    const { call, fetch, info, keys, register, resolve, worker } = await setup()
    const registrar = await keys.write({ owner: 'user:registrar', scopes: [{ pattern: path, actions: ['register', 'admin'] }] }, now)
    await register({}, registrar.secret)
    const { sourceId } = await info()
    for (const action of ['read', 'call'] as const) {
      await keys.update(worker.key.id, { scopes: [{ pattern: path, actions: [action] }] })
      expect((await resolve()).status).toBe(404)
      expect((await call(sourceId)).status).toBe(404)
    }
    await keys.update(worker.key.id, { scopes: worker.key.scopes })
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockImplementationOnce(async () => {
      await keys.update(registrar.key.id, { disabled: true })
      return Response.json(result)
    })
    const response = await call(sourceId)
    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain(result.title)
    expect((await call(sourceId)).status).toBe(404)
    expect(fetch).toHaveBeenCalledOnce()
  })
})
