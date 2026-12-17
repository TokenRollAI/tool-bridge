import { workspaceLinksSchema, workspaceMaterialSchema } from '@tool-bridge/core/protocol'
import { KEY_NODE, SKRegistryStore, TBError, type TreeNode } from '@tool-bridge/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as materials from '../src/workspaceMaterial'
import { bearer, createTestApp } from './harness'
import * as providers from '../src/contextNodes'
import { TEST_ADMIN_SK } from './fixtures'

afterEach(() => vi.restoreAllMocks())

async function fixture() {
  const tb = await createTestApp()
  const keys = new SKRegistryStore(tb.state)
  const paths = ['docs/specs', 'docs/reviews']
  const identity = () => keys.write({
    owner: 'user:same', scopes: paths.map(pattern => ({ pattern, actions: ['read'] })),
  }, new Date().toISOString())
  const user = await identity()
  const saved = 'workspace:links:' + user.key.id
  const post = (route: string, body: object, secret = user.secret) => tb.request('https://tb.test/' + route, bearer(secret, {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'accept': 'application/json' },
  }))
  async function admin(route: string, input: object) {
    const response = await post(route, input, TEST_ADMIN_SK)
    const result: unknown = await response.json()
    expect(response.status, JSON.stringify(result)).toBe(200)
    return result
  }
  for (const path of paths) {
    await admin(path + '/~register', { path, kind: 'context', description: 'Fixture', config: { kind: 'context', provider: 'storage' } })
  }
  async function write(name: string, file: string, content = 'private fixture text') {
    const path = 'docs/' + name
    await admin(path + '/write', { path: file, entry: { contentType: 'text/plain', content } })
    return workspaceMaterialSchema.parse(await admin('~workspace/materials/resolve', { path, uri: 'context://' + name + '/' + file }))
  }
  const left = await write('specs', 'release.md')
  const right = await write('reviews', 'result.md')
  const propose = { action: 'propose', revision: 0, left, right }
  const request = (change?: object, secret?: string) => post('~workspace/links/' + (change ? 'change' : 'list'), change ?? {}, secret)
  async function ok(change?: object, secret?: string) {
    const response = await request(change, secret)
    const result: unknown = await response.json()
    expect(response.status, JSON.stringify(result)).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(JSON.stringify(result)).not.toContain('private fixture text')
    return workspaceLinksSchema.parse(result)
  }
  const revoke = () => keys.update(user.key.id, { scopes: [{ pattern: left.path, actions: ['read'] }] })
  return { tb, user, keys, identity, saved, left, right, propose, post, request, ok, write, revoke }
}

describe('private workspace links', () => {
  it('records actor, version and time, isolates same-owner keys, and preserves revisions after removal', async () => {
    const { user, identity, ok, request, propose, left, right, post } = await fixture()
    const other = await identity()
    const initial = { items: [], revision: 0, unavailable: [] }
    expect(await ok()).toEqual(initial)
    const result = await ok(propose)
    const link = result.items[0]!
    expect(result).toEqual({ items: [{
      id: expect.any(String), left, right, status: 'proposed', proposedBy: user.key.id, proposedAt: expect.any(String),
    }], revision: 1, unavailable: [] })
    const confirm = { action: 'confirm', id: link.id, revision: 1 }
    const remove = { action: 'remove', id: link.id, revision: 2 }
    for (const secret of [other.secret, TEST_ADMIN_SK]) {
      expect(await ok(undefined, secret)).toEqual(initial)
      expect((await request({ ...remove, revision: 0 }, secret)).status).toBe(404)
    }
    expect((await post('~workspace/links/list', { keyId: user.key.id }, other.secret)).status).toBe(400)
    expect((await request({ ...confirm, confirmedBy: other.key.id })).status).toBe(400)
    expect((await request(propose)).status).toBe(409)
    expect((await ok(confirm)).items).toEqual([{
      ...link, status: 'confirmed', confirmedBy: user.key.id, confirmedAt: expect.any(String),
    }])
    expect((await request({ ...confirm, revision: 2 })).status).toBe(409)
    expect(await ok(remove)).toEqual({ ...initial, revision: 3 })
    expect((await request(propose)).status).toBe(409)
    expect((await post('~workspace/materials/open', left)).status).toBe(200)
    expect((await post('~workspace/materials/open', right)).status).toBe(200)
  })

  it('does not fetch content for listings and checks both versions again before confirming', async () => {
    const { ok, request, write, propose, left, right } = await fixture()
    for (const side of ['left', 'right'] as const) {
      expect((await request({ ...propose, [side]: { ...propose[side], version: 'wrong' } })).status).toBe(409)
    }
    expect((await request({ ...propose, right: left })).status).toBe(400)
    const first = await ok(propose)
    const id = first.items[0]!.id
    const changed = await write('reviews', 'result.md', 'changed version')
    const provider = vi.spyOn(providers, 'contextProviderFor')
    expect(await ok()).toEqual(first)
    expect(provider).not.toHaveBeenCalled()
    expect((await request({ action: 'confirm', revision: 1, id })).status).toBe(409)
    expect(provider).toHaveBeenCalledTimes(2)
    for (const pair of [{ left, right: changed }, { left: changed, right: left }]) {
      expect((await request({ ...propose, ...pair, revision: 1 })).status).toBe(409)
    }
    expect(await ok()).toEqual(first)
    expect(first.items[0]!.right).toEqual(right)
  })

  it('reveals just the private ID when either side is unavailable, and permits removal without any reads', async () => {
    const { ok, request, propose, revoke, keys, user } = await fixture()
    const id = (await ok(propose)).items[0]!.id
    await revoke()
    const provider = vi.spyOn(providers, 'contextProviderFor')
    expect(await ok()).toEqual({ revision: 1, items: [], unavailable: [id] })
    expect((await request({ action: 'confirm', revision: 1, id })).status).toBe(404)
    expect((await request({ ...propose, revision: 1 })).status).toBe(404)
    await keys.update(user.key.id, { scopes: [] })
    expect(await ok({ action: 'remove', revision: 1, id })).toEqual({ revision: 2, items: [], unavailable: [] })
    expect(provider).not.toHaveBeenCalled()
  })

  it('hides a replaced node at the same path even with the same read permissions', async () => {
    const { tb, ok, request, propose, right } = await fixture()
    const id = (await ok(propose)).items[0]!.id
    const key = KEY_NODE + right.path
    const node = await tb.state.get(key) as TreeNode
    await tb.state.put(key, { ...node, registrationId: crypto.randomUUID() })
    expect(await ok()).toEqual({ revision: 1, items: [], unavailable: [id] })
    expect((await request({ action: 'confirm', revision: 1, id })).status).toBe(404)
    expect((await ok({ action: 'remove', revision: 1, id })).revision).toBe(2)
  })

  it('commits only once for simultaneous changes and refuses stores without CAS', async () => {
    const { ok, request, tb, propose } = await fixture()
    const competing = await Promise.all([request(propose), request(propose)])
    expect(competing.map(res => res.status).sort()).toEqual([200, 409])
    const id = (await ok()).items[0]!.id
    tb.state.compareAndSwap = undefined
    expect((await request({ action: 'confirm', revision: 1, id })).status).toBe(501)
    expect((await ok()).revision).toBe(1)
  })

  it('rechecks identity and permissions across source verification and commit', async () => {
    const { tb, ok, request, user, keys, propose, saved, revoke } = await fixture()
    const verify = materials.verifyTaskMaterials
    vi.spyOn(materials, 'verifyTaskMaterials').mockImplementationOnce(async (...args) => {
      await verify(...args)
      await revoke()
    })
    expect((await request(propose)).status).toBe(404)
    expect(await tb.state.get(saved)).toBeNull()
    await keys.update(user.key.id, { scopes: user.key.scopes })
    const cas = tb.state.compareAndSwap!.bind(tb.state)
    tb.state.compareAndSwap = async (key, revision, value) => {
      const committed = await cas(key, revision, value)
      if (key === saved) await revoke()
      return committed
    }
    const receipt = await ok(propose)
    expect(receipt).toEqual({ revision: 1, items: [], unavailable: [expect.any(String)] })
    await keys.update(user.key.id, { scopes: user.key.scopes })
    const check = materials.verifyMaterialSource
    vi.spyOn(materials, 'verifyMaterialSource').mockImplementationOnce(async (...args) => {
      await check(...args)
      await keys.update(user.key.id, { owner: 'user:changed' })
    })
    expect((await request()).status).toBe(401)
  })

  it('enforces the limit across visible and hidden items, fails closed on corrupt records', async () => {
    const { tb, ok, request, propose, write, saved, revoke } = await fixture()
    const first = (await ok(propose)).items[0]!
    const items = Array.from({ length: 24 }, (_, index) => ({
      ...first, id: crypto.randomUUID(), right: {
        ...first.right, uri: first.right.uri + index, sourceId: String(index).padStart(64, '0'),
      },
    }))
    await tb.state.put(saved, { revision: 24, items, unavailable: [] })
    await revoke()
    expect((await ok()).unavailable).toHaveLength(24)
    const right = await write('specs', 'second.md')
    expect((await request({ ...propose, revision: 24, right })).status).toBe(400)
    await tb.state.put(saved, { revision: 24, items: [first, first], unavailable: [] })
    expect((await request()).status).toBe(503)
  })

  it('rejects unsupported request shapes, insecure origins, and untrusted material error details', async () => {
    const { tb, user, request, propose, ok } = await fixture()
    const args = bearer(user.secret, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', 'accept': 'application/json' } })
    expect((await tb.request('http://tb.test/~workspace/links/list', args)).status).toBe(403)
    expect((await tb.request('https://tb.test/~workspace/links/list?key=other', args)).status).toBe(400)
    expect((await tb.request('https://tb.test/~workspace/links/list', { method: 'POST' })).status).toBe(401)
    const id = (await ok(propose)).items[0]!.id
    vi.spyOn(materials, 'verifyTaskMaterials').mockRejectedValueOnce(TBError.notFound('private fixture path'))
    const response = await request({ action: 'confirm', id, revision: 1 })
    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain('private')
  })
})
