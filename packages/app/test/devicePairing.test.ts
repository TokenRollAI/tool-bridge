import { checkScopes, identify, KEY_PAIRINGS, SKRegistryStore } from '@tool-bridge/core'
import { type PairingAccess, pairingResults } from '@tool-bridge/core/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from './harness'
import { processDeviceHello } from '../src/deviceHello'
import { TEST_ADMIN_SK } from './fixtures'

const origin = 'https://gateway.example'
const deviceId = 'review-mac'
const path = 'device/' + deviceId
const device = {
  ws: async () => new Response(null, { status: 501 }),
  invoke: async () => { throw new Error('No commands expected') },
}

let tb: TestApp
let keys: SKRegistryStore
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  tb = await createTestApp({ device })
  keys = new SKRegistryStore(tb.state)
})
afterEach(() => vi.useRealTimers())

function post(action: string, data: object, sk?: string, url = origin) {
  return tb.request(url + '/~device/pair/' + action, {
    method: 'POST', body: JSON.stringify(data),
    headers: { 'content-type': 'application/json', ...(sk ? { authorization: 'Bearer ' + sk } : {}) },
  })
}

async function request(ttlSeconds?: number, admin = TEST_ADMIN_SK, access?: PairingAccess) {
  const res = await post('start', { deviceId, ttlSeconds, access })
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('no-store')
  const start = pairingResults.start.parse(await res.json())
  const { userCode, deviceCode } = start
  const inspection = await post('inspect', { userCode: userCode.toLowerCase().replace('-', '') }, admin)
  const review = pairingResults.inspect.parse(await inspection.json())
  const decision = { userCode, requestId: review.requestId }
  const poll = async () => pairingResults.poll.parse(await (await post('poll', { deviceCode })).json())
  return { start, decision, review, poll }
}

function advance(seconds: number) {
  vi.setSystemTime(Date.now() + seconds * 1000)
}

describe('device pairing', () => {
  it('separates the public display code, device-only token, and administrator scope', async () => {
    const { start, review, decision, poll } = await request()
    expect(review).toEqual({ status: 'pending', requestId: decision.requestId, deviceId, expiresAt: start.expiresAt })
    const stored = JSON.stringify(await tb.state.get(KEY_PAIRINGS))
    for (const value of [start.userCode, start.deviceCode, TEST_ADMIN_SK]) expect(stored).not.toContain(value)
    const { secret } = await keys.write({ owner: 'user:x', scopes: [
      { pattern: '**', actions: ['read', 'write', 'call', 'register', 'admin'] },
      { pattern: 'system/sk', actions: ['admin'], effect: 'deny' },
    ] }, new Date().toISOString())
    for (const action of ['invite', 'inspect', 'approve', 'deny']) {
      expect((await post(action, decision)).status).toBe(401)
      expect((await post(action, decision, secret)).status).toBe(403)
    }
    expect((await post('poll', { deviceCode: start.userCode })).status).toBe(400)
    expect((await post('approve', { ...decision, requestId: crypto.randomUUID() }, TEST_ADMIN_SK)).status).toBe(409)
    expect((await post('approve', { ...decision, ttlSeconds: 100 }, TEST_ADMIN_SK)).status).toBe(400)
    expect(await poll()).toEqual({ status: 'pending', intervalSeconds: 3 })
  })

  it('reserves and approves an invitation atomically and issues one access-bound key on redemption', async () => {
    const input = { deviceId, runAs: 'root', allow: ['*'], ttlSeconds: 120 }
    const response = await post('invite', input, TEST_ADMIN_SK)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const { userCode, inviteCode } = pairingResults.invite.parse(await response.json())
    const review = await post('inspect', { userCode }, TEST_ADMIN_SK)
    const access = { runAs: 'root', shell: { allow: ['*'] } }
    expect(await review.json()).toMatchObject({ deviceId, status: 'approved', access, ttlSeconds: 120 })
    expect((await keys.list()).items).toHaveLength(1)
    const ledger = JSON.stringify(await tb.state.get(KEY_PAIRINGS))
    for (const token of [userCode, inviteCode, TEST_ADMIN_SK]) expect(ledger).not.toContain(token)
    expect((await post('invite', input, TEST_ADMIN_SK)).status).toBe(409)
    advance(3)
    const collect = async () => pairingResults.poll.parse(await (await post('poll', { deviceCode: inviteCode })).json())
    const results = await Promise.all([collect(), collect()])
    expect(results.map(r => r.status).sort()).toEqual(['consumed', 'issued'])
    const issue = results.find(r => r.status === 'issued')!
    expect(issue).toMatchObject({ deviceId, access, expiresAt: new Date(Date.now() + 120000).toISOString() })
    expect(JSON.stringify(await tb.state.list(''))).not.toContain(issue.secret)
    const key = await keys.get(issue.keyId)
    expect(checkScopes(key.scopes, path + '/shell', 'register')).toBe(true)
    expect(checkScopes(key.scopes, path + '/fs', 'register')).toBe(false)
    expect((await post('invite', input, TEST_ADMIN_SK)).status).toBe(409)
  })

  it('expires unclaimed invites and denies redemption after the issuer loses admin', async () => {
    const { secret, key } = await keys.write({
      owner: 'user:issuer', scopes: [{ pattern: 'system/sk', actions: ['admin'] }],
    }, new Date().toISOString())
    const input = { deviceId, runAs: 'user' }
    for (const bad of [{ allow: ['*', 'git'] }, { ttlSeconds: 1 }, { allow: [] }, { runAs: 'sudo' }, { approvedBy: 'x' }]) {
      expect((await post('invite', { ...input, ...bad }, secret)).status).toBe(400)
    }
    const tooLong = Array.from({ length: 16 }, (_, n) => 'command' + n + 'x'.repeat(93))
    expect((await post('invite', { ...input, allow: tooLong }, secret)).status).toBe(400)
    const issue = async () => pairingResults.invite.parse(await (await post('invite', input, secret)).json())
    const first = await issue()
    advance(300)
    expect(await (await post('poll', { deviceCode: first.inviteCode })).json()).toEqual({ status: 'expired' })
    const second = await issue()
    await keys.update(key.id, { disabled: true })
    advance(3)
    expect(await (await post('poll', { deviceCode: second.inviteCode })).json()).toEqual({ status: 'denied' })
    expect((await keys.list()).items).toHaveLength(2)
  })

  it('requires bounded JSON and a secure target, including behind a configured TLS terminator', async () => {
    expect((await post('start?deviceId=x', { deviceId })).status).toBe(400)
    expect((await post('start', { deviceId: 'x'.repeat(3000) })).status).toBe(429)
    expect((await post('start', { deviceId }, undefined, 'http://remote.example')).status).toBe(403)
    tb = await createTestApp({ device, canonicalOrigin: origin })
    expect((await post('start', { deviceId }, undefined, 'http://remote.example')).status).toBe(200)
    tb = await createTestApp()
    expect((await post('start', { deviceId })).status).toBe(501)
    tb.deps.device = device
    tb.state.commitDevicePairing = undefined
    expect((await post('start', { deviceId })).status).toBe(501)
  })

  it('keeps only a bounded ticket window and expires uncollected approvals', async () => {
    const { decision, poll } = await request()
    expect((await post('approve', decision, TEST_ADMIN_SK)).status).toBe(200)
    for (let i = 1; i < 12; i++) expect((await post('start', { deviceId })).status).toBe(200)
    expect((await post('start', { deviceId })).status).toBe(429)
    advance(300)
    expect(await poll()).toEqual({ status: 'expired' })
    expect((await post('inspect', { userCode: decision.userCode }, TEST_ADMIN_SK)).status).toBe(404)
    await request()
    expect(await tb.state.get(KEY_PAIRINGS)).toMatchObject({ tickets: [{ status: 'pending' }] })
    expect((await keys.list()).items).toHaveLength(1)
  })

  it('never allows both decisions, nor a second approval to undo denial', async () => {
    const { decision, poll } = await request()
    const responses = await Promise.all(['approve', 'deny'].map(a => post(a, decision, TEST_ADMIN_SK)))
    expect(responses.map(r => r.status).sort()).toEqual([200, 409])
    const winner = responses[0]!.ok ? 'approve' : 'deny'
    expect((await post(winner, decision, TEST_ADMIN_SK)).status).toBe(200)
    const second = await request()
    expect((await post('deny', second.decision, TEST_ADMIN_SK)).status).toBe(200)
    expect((await post('approve', second.decision, TEST_ADMIN_SK)).status).toBe(409)
    expect(await second.poll()).toEqual({ status: 'denied' })
    if (winner === 'deny') expect(await poll()).toEqual({ status: 'denied' })
  })

  it('checks administrator rights at collection, including after a successful approval', async () => {
    const { secret, key } = await keys.write({
      owner: 'user:approver', scopes: [{ pattern: 'system/sk', actions: ['admin'] }],
    }, new Date().toISOString())
    const { decision, poll } = await request(60, secret)
    expect((await post('approve', decision, secret)).status).toBe(200)
    await keys.update(key.id, { disabled: true })
    advance(3)
    expect(await poll()).toEqual({ status: 'denied' })
    await keys.update(key.id, { disabled: false })
    expect(await poll()).toEqual({ status: 'denied' })
    expect((await keys.list()).items).toHaveLength(2)
  })

  it('reserves a device ID independently of online state and only permits the project channel', async () => {
    const first = await request()
    const second = await request()
    expect((await post('approve', first.decision, TEST_ADMIN_SK)).status).toBe(200)
    expect((await post('approve', second.decision, TEST_ADMIN_SK)).status).toBe(409)
    expect((await first.poll()).status).toBe('pending')
    advance(3)
    const results = await Promise.all([first.poll(), first.poll(), first.poll()])
    expect(results.map(r => r.status).sort()).toEqual(['consumed', 'consumed', 'issued'])
    const issued = results.find(r => r.status === 'issued')!
    expect(issued.expiresAt).toBeUndefined()
    expect(JSON.stringify(await tb.state.list(''))).not.toContain(issued.secret)
    const key = await keys.get(issued.keyId)
    expect(checkScopes(key.scopes, path, 'register')).toBe(true)
    expect(checkScopes(key.scopes, path + '/projects/bridge', 'register')).toBe(true)
    expect(checkScopes(key.scopes, path + '/shell', 'register')).toBe(false)
    expect(checkScopes(key.scopes, path, 'call')).toBe(false)
    const headers = { 'authorization': 'Bearer ' + issued.secret, 'content-type': 'application/json' }
    expect((await tb.request(origin + '/' + path + '/~register', {
      headers, method: 'POST', body: JSON.stringify({ path, kind: 'directory', description: 'override' }),
    })).status).toBe(403)
    const opts = { store: tb.state, deviceIdHint: deviceId, authorization: headers.authorization }
    for (const expose of [
      { fs: { roots: ['/data'] } },
      { nodes: [{ path: 'projects/one', kind: 'tool' as const, description: 'custom', cmds: [{ name: 'other' }] }] },
    ]) {
      await expect(processDeviceHello({ ...opts, hello: { deviceId, expose } })).rejects.toMatchObject({ code: 'permission_denied' })
    }
    await expect(processDeviceHello({ ...opts, authorization: 'Bearer ' + TEST_ADMIN_SK, hello: { deviceId, expose: {} } }))
      .rejects.toMatchObject({ code: 'conflict' })
    await keys.update(key.id, { disabled: true })
    expect((await post('approve', second.decision, TEST_ADMIN_SK)).status).toBe(409)
    await keys.delete(key.id)
    expect((await post('approve', second.decision, TEST_ADMIN_SK)).status).toBe(200)
  })

  it('pins explicit approval to the exact requested execution identity, commands, paths and mode', async () => {
    const access: PairingAccess = {
      runAs: 'user', shell: { allow: ['id'] }, fs: { roots: ['/srv/代码'], readOnly: true },
    }
    const { decision, review, poll } = await request(600, TEST_ADMIN_SK, access)
    expect(review.access).toEqual(access)
    const changes = [
      { ...access, runAs: 'root' as const },
      { ...access, shell: { allow: ['*'] } },
      { ...access, fs: { roots: ['/srv/代码'], readOnly: false } },
      { ...access, fs: { roots: ['/srv'], readOnly: true } },
    ]
    for (const changed of [undefined, ...changes]) {
      expect((await post('approve', { ...decision, access: changed }, TEST_ADMIN_SK)).status).toBe(409)
    }
    expect(await poll()).toMatchObject({ status: 'pending' })
    expect((await post('approve', { ...decision, access }, TEST_ADMIN_SK)).status).toBe(200)
    advance(3)
    const issued = await poll()
    if (issued.status !== 'issued') throw new Error('Expected issued credential')
    expect(issued.access).toEqual(access)
    expect((await post('approve', decision, TEST_ADMIN_SK)).status).toBe(409)
    const key = await keys.get(issued.keyId)
    expect(key).not.toHaveProperty('pairedAccessHash')
    expect(key).not.toHaveProperty('pairedDeviceId')
    expect(JSON.stringify(key)).not.toContain('/srv/')
    expect(key.scopes).toEqual([path, path + '/shell', path + '/fs'].map(pattern => ({ pattern, actions: ['register'] })))
    await expect(keys.update(key.id, { scopes: [] })).rejects.toMatchObject({ code: 'permission_denied' })
    const opts = { store: tb.state, deviceIdHint: deviceId, authorization: issued.secret }
    for (const expose of [
      ...changes, { shell: access.shell, fs: access.fs },
      { ...access, nodes: [{ path: 'projects/p', kind: 'tool' as const, description: 'extra', cmds: [{ name: 'read' }] }] },
      { ...access, shell: { ...access.shell, description: 'not approved' } },
    ]) {
      await expect(processDeviceHello({ ...opts, hello: { deviceId, expose } })).rejects.toMatchObject({ code: 'permission_denied' })
    }
    const hello = { deviceId, expose: { ...access, environment: { platform: 'linux' as const } } }
    await expect(processDeviceHello({ ...opts, hello })).resolves.toMatchObject({ paired: true })
    await expect(processDeviceHello({ ...opts, hello: { deviceId, expose: {} } })).resolves.toMatchObject({ paired: true })
    await expect(processDeviceHello({ ...opts, hello })).resolves.toMatchObject({ paired: true })
    await keys.update(key.id, { disabled: true })
    await expect(processDeviceHello({ ...opts, hello })).rejects.toMatchObject({ code: 'permission_denied', httpStatus: 401 })
  })

  it('binds a wildcard root shell to a single mount without granting filesystem or task access', async () => {
    const access: PairingAccess = { runAs: 'root', shell: { allow: ['*'] } }
    const { decision, poll } = await request(60, TEST_ADMIN_SK, access)
    expect((await post('approve', { ...decision, access }, TEST_ADMIN_SK)).status).toBe(200)
    advance(3)
    const issued = await poll()
    if (issued.status !== 'issued') throw new Error('Not issued')
    expect((await keys.get(issued.keyId)).scopes.map(s => s.pattern)).toEqual([path, path + '/shell'])
    const opts = { store: tb.state, authorization: issued.secret, deviceIdHint: deviceId }
    await expect(processDeviceHello({ ...opts, hello: { deviceId, expose: access } })).resolves.toMatchObject({ paired: true })
    await expect(processDeviceHello({ ...opts, hello: { deviceId, expose: { ...access, fs: { roots: ['/tmp'], readOnly: true } } } }))
      .rejects.toMatchObject({ code: 'permission_denied' })
    advance(60)
    await expect(processDeviceHello({ ...opts, hello: { deviceId, expose: access } })).rejects.toMatchObject({ code: 'permission_denied', httpStatus: 401 })
  })

  it('never silently renews a temporary identity', async () => {
    const { decision, poll } = await request(60)
    await post('approve', decision, TEST_ADMIN_SK)
    advance(3)
    const result = await poll()
    if (result.status !== 'issued') throw new Error('Expected an issued device key')
    expect(Date.parse(result.expiresAt!)).toBe(Date.now() + 60_000)
    advance(60)
    expect(await identify(tb.state, result.secret, new Date().toISOString())).toBeNull()
    expect(await poll()).toEqual({ status: 'consumed' })
    const next = await request(60)
    expect((await post('approve', next.decision, TEST_ADMIN_SK)).status).toBe(200)
  })
})
