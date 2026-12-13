import type { SecretKeyView } from '@tool-bridge/core'
import { type DiscoverInput, discoverResultSchema, pairingResults } from '@tool-bridge/core/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
/**
 * DeviceHub 集成测试:真实 http + ws 客户端全链路(帧手写,不依赖 SDK)。
 * 覆盖:升级认证(无/错 SK 401 且树零污染)、hello→挂树 online→HTTP 调用→result 回传、
 * requestId 幂等、断线→online:false→短 reclaim 子树删除、崩溃重启孤儿回收、
 * 回收窗口内重连不误删。
 */
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { createTbServer, type TbServer } from '../src'
import { testServerConfig } from './helpers/server'

const ADMIN_SK = 'tbk_server_test_admin_00000000'
const ENCRYPTION_KEY = '3ZwpbBkSrp3eT9ylcZedfN33yq9fJLlmeusH98qNbt8'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
})

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

function tmpDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tb-device-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function startServer(
  dataDir: string,
  reclaimSec = 60,
  replicaId?: string,
): Promise<{ baseUrl: string, server: TbServer, wsBase: string }> {
  const config = await testServerConfig({
    port: 0,
    host: '127.0.0.1',
    dataDir: dataDir,
    adminSk: ADMIN_SK,
    encryptionKey: ENCRYPTION_KEY,
    deviceReclaimSec: reclaimSec,
    ...(replicaId ? { replicaId, redisUrl: process.env.TB_TEST_REDIS_URL } : {}),
  })
  const server = createTbServer(config)
  const { port } = await server.start()
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    wsBase: `ws://127.0.0.1:${port}`,
  }
}

const admin = (extra: RequestInit = {}): RequestInit => ({
  ...extra,
  headers: { authorization: `Bearer ${ADMIN_SK}`, ...(extra.headers ?? {}) },
})

async function registryGet(baseUrl: string, path: string): Promise<Response> {
  return fetch(`${baseUrl}/system/registry/get`, {
    method: 'POST',
    headers: {
      'authorization': `Bearer ${ADMIN_SK}`,
      'content-type': 'application/json',
      'accept': 'application/json',
    },
    body: JSON.stringify({ path }),
  })
}

async function postJson(baseUrl: string, path: string, body: unknown, sk = ADMIN_SK): Promise<Response> {
  // 数据面调用唯一形态:POST /<node>/<command>,body 即裸 arguments(无 {tool,arguments} 信封)。
  return fetch(`${baseUrl}/${path}`, {
    method: 'POST',
    headers: {
      'authorization': `Bearer ${sk}`,
      'content-type': 'application/json',
      'accept': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

/** 建 ws 连接;resolve 于 open,或 reject 于非 101 应答(带 statusCode)。 */
function wsConnect(wsBase: string, deviceId: string, sk?: string): Promise<WebSocket> {
  const ws = new WebSocket(`${wsBase}/system/device/ws?deviceId=${deviceId}`, {
    ...(sk !== undefined ? { headers: { authorization: `Bearer ${sk}` } } : {}),
  })
  cleanups.push(() => ws.terminate())
  return new Promise((resolve, reject) => {
    ws.on('open', () => resolve(ws))
    ws.on('unexpected-response', (_req, res) => {
      reject(new Error(`upgrade rejected: ${res.statusCode}`))
    })
    ws.on('error', err => reject(err))
  })
}

/** 收下一帧(JSON 解码);超时抛错。 */
function nextFrame(ws: WebSocket, timeoutMs = 5000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('frame timeout')), timeoutMs)
    ws.once('message', (data) => {
      clearTimeout(timer)
      resolve(JSON.parse(data.toString()) as Record<string, unknown>)
    })
  })
}

/** 接入一台设备:hello(shell expose)→ 等 ready;附带自动应答 exec 调用。 */
async function connectDevice(
  wsBase: string,
  deviceId: string,
  opts: { autoReply?: boolean, sk?: string } = {},
): Promise<WebSocket> {
  const ws = await wsConnect(wsBase, deviceId, opts.sk ?? ADMIN_SK)
  const ready = nextFrame(ws)
  ws.send(
    JSON.stringify({
      type: 'hello',
      deviceId,
      expose: { shell: { allow: ['echo'] } },
    }),
  )
  const frame = await ready
  expect(frame.type).toBe('ready')
  expect(frame.mountPath).toBe(`device/${deviceId}`)
  if (opts.autoReply !== false) {
    ws.on('message', (data) => {
      const f = JSON.parse(data.toString()) as { arguments?: unknown, id?: string, type: string }
      if (f.type === 'call' && f.id !== undefined) {
        ws.send(
          JSON.stringify({
            type: 'result',
            id: f.id,
            ok: true,
            value: { stdout: 'device says hi-node', exitCode: 0 },
          }),
        )
      }
    })
  }
  return ws
}

describe('DeviceHub 升级认证', () => {
  it('无 SK / 错 SK → 握手 401,树上无 device 节点(认证旁路守护)', async () => {
    const { server, baseUrl, wsBase } = await startServer(tmpDataDir())
    cleanups.push(() => server.close())

    await expect(wsConnect(wsBase, 'nokey')).rejects.toThrow('upgrade rejected: 401')
    await expect(wsConnect(wsBase, 'badkey', 'tbk_bogus')).rejects.toThrow('upgrade rejected: 401')

    const tree = await fetch(
      `${baseUrl}/~tree?depth=3`,
      admin({ headers: { accept: 'application/json' } }),
    )
    expect(JSON.stringify(await tree.json())).not.toContain('device/')
  })

  it('非 device 路径的升级请求 → 404', async () => {
    const { server, wsBase } = await startServer(tmpDataDir())
    cleanups.push(() => server.close())
    const ws = new WebSocket(`${wsBase}/elsewhere`, {
      headers: { authorization: `Bearer ${ADMIN_SK}` },
    })
    cleanups.push(() => ws.terminate())
    await expect(
      new Promise((resolve, reject) => {
        ws.on('open', resolve)
        ws.on('unexpected-response', (_req, res) =>
          reject(new Error(`upgrade rejected: ${res.statusCode}`)),
        )
        ws.on('error', reject)
      }),
    ).rejects.toThrow('upgrade rejected: 404')
  })
})

describe('DeviceHub 设备码配对', () => {
  async function anonymous(baseUrl: string, action: 'start' | 'poll' | 'inspect', body: object) {
    return fetch(`${baseUrl}/~device/pair/${action}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error',
    })
  }

  it('两个副本同时领取同一申请，仅签发一把限时密钥，首次连接不公开任何项目或 Shell', async () => {
    // testServerConfig uses dataDir to select one isolated PG schema for both replicas.
    const dir = tmpDataDir()
    const a = await startServer(dir, 60, 'pairing-a')
    cleanups.push(() => a.server.close())
    const b = await startServer(dir, 60, 'pairing-b')
    cleanups.push(() => b.server.close())
    const deviceId = 'paired-mac'
    const mountPath = 'device/' + deviceId
    const ttlSeconds = 600
    const started = await anonymous(a.baseUrl, 'start', { deviceId, ttlSeconds })
    expect(started.status).toBe(200)
    expect(started.headers.get('cache-control')).toContain('no-store')
    const { userCode, deviceCode, intervalSeconds } = pairingResults.start.parse(await started.json())
    expect(intervalSeconds).toBe(3)
    expect((await anonymous(b.baseUrl, 'inspect', { userCode })).status).toBe(401)
    const inspected = await postJson(b.baseUrl, '~device/pair/inspect', { userCode })
    const review = pairingResults.inspect.parse(await inspected.json())
    expect(review).toMatchObject({ deviceId, ttlSeconds, status: 'pending' })
    const decision = { userCode, requestId: review.requestId }
    const approved = await postJson(b.baseUrl, '~device/pair/approve', decision)
    expect(approved.status).toBe(200)
    expect(await approved.json()).toEqual({ ...review, status: 'approved' })

    await sleep(intervalSeconds * 1000)
    const responses = await Promise.all([a, b].map(({ baseUrl }) => anonymous(baseUrl, 'poll', { deviceCode })))
    const polls = await Promise.all(responses.map(async (response) => {
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toContain('no-store')
      const value = await response.json()
      const result = pairingResults.poll.parse(value)
      if (result.status !== 'issued') expect(value).toEqual({ status: 'consumed' })
      return result
    }))
    expect(polls.map(p => p.status).sort()).toEqual(['consumed', 'issued'])
    const issued = polls.find(p => p.status === 'issued')!
    expect(issued.deviceId).toBe(deviceId)
    expect(issued.expiresAt).toBeDefined()
    const repeated = await postJson(a.baseUrl, '~device/pair/approve', decision)
    expect(await repeated.json()).toEqual({ ...review, status: 'consumed' })

    const keys = await postJson(b.baseUrl, 'system/sk/list', {})
    const { items } = await keys.json() as { items: SecretKeyView[] }
    const devices = items.filter(key => key.owner === 'device:' + deviceId)
    expect(devices).toHaveLength(1)
    const key = devices[0]!
    expect(key).toMatchObject({ id: issued.keyId, expiresAt: issued.expiresAt, registerPaths: [mountPath] })
    expect(Date.parse(key.expiresAt!) - Date.parse(key.createdAt)).toBe(ttlSeconds * 1000)
    expect(key).not.toHaveProperty('pairedDeviceId')
    expect(key).not.toHaveProperty('hash')
    const extend = await postJson(a.baseUrl, 'system/sk/update', {
      id: key.id, patch: { expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    })
    expect(extend.status).toBe(403)

    // The name is occupied even before the first hello materializes a registry node.
    const other = pairingResults.start.parse(await (await anonymous(b.baseUrl, 'start', { deviceId })).json())
    const similar = await postJson(a.baseUrl, '~device/pair/inspect', { userCode: other.userCode })
    const { requestId } = pairingResults.inspect.parse(await similar.json())
    const duplicate = await postJson(a.baseUrl, '~device/pair/approve', { userCode: other.userCode, requestId })
    expect(duplicate.status).toBe(409)

    for (const hello of [
      { deviceId: 'other-mac', mountPath, expose: {} },
      { deviceId, expose: { shell: { allow: ['echo'] } } },
    ]) {
      const wrong = await wsConnect(a.wsBase, hello.deviceId, issued.secret)
      const rejected = nextFrame(wrong)
      wrong.send(JSON.stringify({ type: 'hello', ...hello }))
      expect(await rejected).toMatchObject({ type: 'error', error: { code: 'permission_denied' } })
    }
    expect((await registryGet(b.baseUrl, mountPath)).status).toBe(404)

    const ws = await wsConnect(b.wsBase, deviceId, issued.secret)
    const ready = nextFrame(ws)
    ws.send(JSON.stringify({ type: 'hello', deviceId, expose: {} }))
    expect(await ready).toMatchObject({ type: 'ready', mountPath })
    expect(await (await registryGet(a.baseUrl, mountPath)).json()).toMatchObject({ online: true })
    for (const path of ['shell', 'fs', 'projects']) {
      expect((await registryGet(a.baseUrl, mountPath + '/' + path)).status).toBe(404)
    }
    const disabled = await postJson(a.baseUrl, 'system/sk/update', { id: key.id, patch: { disabled: true } })
    expect(disabled.status).toBe(200)
    await expect(wsConnect(b.wsBase, deviceId, issued.secret)).rejects.toThrow('upgrade rejected: 401')
  })
})

describe('DeviceHub 全链路', () => {
  it('跨副本按项目名发现可见挂载，不触发设备命令，空声明重连后排除旧节点', async () => {
    const dir = tmpDataDir()
    const devices = await startServer(dir, 60, 'discover-devices')
    cleanups.push(() => devices.server.close())
    const gateway = await startServer(dir, 60, 'discover-http')
    cleanups.push(() => gateway.server.close())
    const path = 'device/mac/projects/bridge'
    const other = 'device/laptop/projects/bridge'
    const issued = await postJson(gateway.baseUrl, 'system/sk/write', {
      owner: 'agent:reviewer',
      scopes: [
        { pattern: path, actions: ['read', 'call'] },
        { pattern: other, actions: ['read'] },
      ],
    })
    expect(issued.status).toBe(200)
    const { secret } = await issued.json() as { secret: string }
    const calls: string[] = []
    const connect = async (deviceId: string, share: boolean) => {
      const ws = await wsConnect(devices.wsBase, deviceId, ADMIN_SK)
      ws.on('message', (data) => {
        const frame = JSON.parse(data.toString())
        if (frame.type !== 'call') return
        calls.push(frame.path)
        ws.send(JSON.stringify({ type: 'result', id: frame.id, ok: true, value: 'unexpected' }))
      })
      const ready = nextFrame(ws)
      const project = {
        path: 'projects/bridge', kind: 'tool', description: 'Shared ' + deviceId,
        cmds: ['info', 'list', 'read', 'grep', 'edit', 'run'].map(name => ({ name })),
      }
      ws.send(JSON.stringify({ type: 'hello', deviceId, expose: share ? { nodes: [project] } : {} }))
      expect(await ready).toMatchObject({ type: 'ready', mountPath: 'device/' + deviceId })
    }
    const discover = async (input: DiscoverInput, sk = secret) => {
      const result = await postJson(gateway.baseUrl, '~discover', input, sk)
      expect(result.status).toBe(200)
      expect(result.headers.get('cache-control')).toContain('no-store')
      return discoverResultSchema.parse(await result.json())
    }

    await connect('mac', true)
    await connect('laptop', true)
    const byName = { query: 'bridge', project: true, exact: true }
    const byDevice = { query: 'device://mac/projects/bridge' }
    const found = await discover(byName)
    expect(found).toEqual({
      state: 'found', partial: false,
      items: [{
        kind: 'context', name: 'bridge', uri: 'context://bridge', project: true,
        path, description: 'Shared mac', deviceId: 'mac', presence: 'online',
      }],
    })
    expect(await discover(byDevice)).toEqual(found)
    const missing = { state: 'not_found', partial: false, items: [] }
    expect(await discover({ query: 'device://mac' })).toEqual(missing)
    expect(await discover({ query: 'device://laptop/projects/bridge' })).toEqual(missing)
    const ambiguous = await discover({ query: 'context://bridge' }, ADMIN_SK)
    expect(ambiguous.state).toBe('ambiguous')
    expect(ambiguous.items.map(item => item.path).sort()).toEqual([other, path])
    expect(await discover({ ...byName, limit: 1 }, ADMIN_SK)).toMatchObject({ state: 'partial', partial: true })

    await connect('mac', false)
    expect((await registryGet(gateway.baseUrl, path)).status).toBe(200)
    expect(await discover(byName)).toEqual(missing)
    expect(await discover(byDevice)).toEqual(missing)
    expect(await discover({ ...byName, path })).toEqual(missing)
    expect(calls).toEqual([])
  })

  it.each(['mount', 'key', 'exposure'])('同一设备 ID 改变 %s 后，旧节点不能向新连接投递或 fallback', async (change) => {
    const { server, baseUrl, wsBase } = await startServer(tmpDataDir())
    cleanups.push(() => server.close())
    const deviceId = 'bound-device'
    const mountPath = 'device/team/mac'
    const issued = await postJson(baseUrl, 'system/sk/write', {
      owner: 'device:bound-device',
      scopes: [{ pattern: 'device/**', actions: ['register'] }],
    })
    expect(issued.status).toBe(200)
    const { secret } = await issued.json() as { secret: string }
    const original = await wsConnect(wsBase, deviceId, secret)
    const ready = nextFrame(original)
    original.send(JSON.stringify({
      type: 'hello', deviceId, mountPath,
      expose: {
        shell: { allow: ['echo'] },
        fs: { roots: ['/data'] },
        nodes: [
          { path: 'docs', kind: 'context', description: 'notes' },
          { path: 'tools/mail', kind: 'tool', description: 'mail', cmds: [
            { name: 'send', description: 'send', delivery: 'both' },
          ] },
        ],
      },
    }))
    expect(await ready).toMatchObject({ type: 'ready', mountPath })
    const calls = [
      ['shell/exec', { command: 'echo test' }],
      ['fs/get', { path: 'data/file' }],
      ['docs/get', { path: 'file' }],
      ['tools/mail/send', { 'text': 'test', '~delivery': 'fallback' }],
    ] as const
    for (const [path, args] of calls) {
      const frame = nextFrame(original)
      const response = postJson(baseUrl, `${mountPath}/${path}`, args)
      const message = await frame
      expect(message).toMatchObject({ type: 'call', path })
      expect(message).not.toHaveProperty('expectedRegistration')
      original.send(JSON.stringify({ type: 'result', id: message.id, ok: true, value: 'ok' }))
      expect((await response).status).toBe(200)
    }

    // Same key can mount elsewhere; admin can take over a root without rewriting old children.
    const replacement = await wsConnect(wsBase, deviceId, change === 'key' ? ADMIN_SK : secret)
    const nextMount = change === 'mount' ? 'device/elsewhere' : mountPath
    const accepted = nextFrame(replacement)
    replacement.send(JSON.stringify({ type: 'hello', deviceId, mountPath: nextMount, expose: change === 'mount' ? { shell: { allow: ['echo'] } } : {} }))
    expect(await accepted).toMatchObject({ type: 'ready', mountPath: nextMount })
    const delivered: string[] = []
    replacement.on('message', (data) => {
      const frame = JSON.parse(data.toString()) as { id: string, path: string, type: string }
      if (frame.type !== 'call') return
      delivered.push(frame.path)
      replacement.send(JSON.stringify({ type: 'result', id: frame.id, ok: true, value: 'unexpected' }))
    })
    for (const [path, args] of calls) {
      expect((await postJson(baseUrl, `${mountPath}/${path}`, args)).status).toBe(409)
    }
    expect(delivered).toEqual([])
    const listed = await postJson(baseUrl, '~device/operations/list', { deviceId })
    expect(await listed.json()).toEqual({ items: [] })
  })

  it('hello→ready 挂树 online;HTTP 调用经帧转发回传结果', async () => {
    const { server, baseUrl, wsBase } = await startServer(tmpDataDir())
    cleanups.push(() => server.close())
    await connectDevice(wsBase, 'dev1')

    const node = await registryGet(baseUrl, 'device/dev1')
    expect(node.status).toBe(200)
    expect(JSON.stringify(await node.json())).toContain('"online":true')

    const call = await fetch(`${baseUrl}/device/dev1/shell/exec`, {
      method: 'POST',
      headers: {
        'authorization': `Bearer ${ADMIN_SK}`,
        'content-type': 'application/json',
        'accept': 'application/json',
      },
      body: JSON.stringify({ command: 'echo hi' }),
    })
    expect(call.status).toBe(200)
    expect(await call.text()).toContain('device says hi-node')
  })

  it('requestId 幂等:同 id 重复 invoke 不重复下发,以首次结果应答', async () => {
    const { server, wsBase } = await startServer(tmpDataDir())
    cleanups.push(() => server.close())
    const ws = await connectDevice(wsBase, 'dev2', { autoReply: false })

    let callFrames = 0
    ws.on('message', (data) => {
      const f = JSON.parse(data.toString()) as { id?: string, type: string }
      if (f.type === 'call' && f.id !== undefined) {
        callFrames++
        ws.send(JSON.stringify({ type: 'result', id: f.id, ok: true, value: { n: callFrames } }))
      }
    })

    const req = { id: 'fixed-id-1', path: 'shell/exec', arguments: {} }
    const first = await server.deviceHub.invoke('dev2', req)
    const second = await server.deviceHub.invoke('dev2', req)
    expect(first).toEqual({ disposition: 'completed', result: { ok: true, value: { n: 1 } } })
    expect(second).toEqual(first)
    expect(callFrames).toBe(1)
  })

  it('无活连接的设备 invoke → deviceOffline', async () => {
    const { server } = await startServer(tmpDataDir())
    cleanups.push(() => server.close())
    const res = (await server.deviceHub.invoke('ghost', {
      id: 'x',
      path: 'shell/exec',
      arguments: {},
    }))
    expect(res.disposition).toBe('not_dispatched')
    expect(res.result).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  })

  it('invoke 认证 await 期间同 deviceId 被新连接顶替 → 不向旧连接下发', async () => {
    const { server, wsBase } = await startServer(tmpDataDir())
    cleanups.push(() => server.close())
    const deviceId = 'replaced-during-identify'
    const oldWs = await connectDevice(wsBase, deviceId, { autoReply: false })

    let staleCalls = 0
    oldWs.on('message', (data) => {
      const frame = JSON.parse(data.toString()) as { id?: string, type: string }
      if (frame.type !== 'call' || frame.id === undefined) return
      staleCalls++
      oldWs.send(
        JSON.stringify({ type: 'result', id: frame.id, ok: true, value: { source: 'stale' } }),
      )
    })

    // 暂不让旧 server-side socket 真正关闭:这样删掉 invoke 的 post-await generation guard
    // 时,旧 session 仍会收到 call 并响应,测试能确定性失败而非被 dispose() 偶然兜底。
    const internals = server.deviceHub as unknown as {
      activeByDevice: Map<string, { ws: WebSocket }>
    }
    const oldConn = internals.activeByDevice.get(deviceId)
    expect(oldConn).toBeDefined()
    const closeSpy = vi.spyOn(oldConn?.ws as WebSocket, 'close').mockImplementation(() => {})

    const originalGet = server.state.get.bind(server.state)
    let releaseIdentify: () => void = () => {}
    const identifyReleased = new Promise<void>((resolve) => {
      releaseIdentify = resolve
    })
    let identifyEntered: () => void = () => {}
    const identifyBlocked = new Promise<void>((resolve) => {
      identifyEntered = resolve
    })
    let blockNextSkRead = true
    const getSpy = vi.spyOn(server.state, 'get').mockImplementation(async (key) => {
      if (blockNextSkRead && key.startsWith('sk:h:')) {
        blockNextSkRead = false
        identifyEntered()
        await identifyReleased
      }
      return originalGet(key)
    })

    const invoke = server.deviceHub.invoke(deviceId, {
      id: 'replace-race',
      path: 'shell/exec',
      arguments: { command: 'echo should-not-reach-stale' },
    })
    await identifyBlocked

    const replacement = await connectDevice(wsBase, deviceId, { autoReply: false })
    let replacementCalls = 0
    replacement.on('message', (data) => {
      const frame = JSON.parse(data.toString()) as { type: string }
      if (frame.type === 'call') replacementCalls++
    })
    expect(closeSpy).toHaveBeenCalledWith(1000, 'replaced')

    releaseIdentify()
    const result = await invoke
    expect(result).toMatchObject({
      disposition: 'not_dispatched',
      result: { ok: false, error: { code: 'unavailable' } },
    })
    expect(staleCalls).toBe(0)
    expect(replacementCalls).toBe(0)

    getSpy.mockRestore()
    closeSpy.mockRestore()
  })

  it('设备 SK 被禁用后,下一次调用重新认证并关闭现有连接', async () => {
    const { server, baseUrl, wsBase } = await startServer(tmpDataDir())
    cleanups.push(() => server.close())
    const issuedRes = await postJson(baseUrl, 'system/sk/write', {
      owner: 'device:revoked-node',
      scopes: [{ pattern: '**', actions: ['read', 'register', 'call'] }],
    })
    expect(issuedRes.status).toBe(200)
    const issued = (await issuedRes.json()) as { key: { id: string }, secret: string }
    const ws = await connectDevice(wsBase, 'revoked-node', { sk: issued.secret })

    const disabled = await postJson(baseUrl, 'system/sk/update', {
      id: issued.key.id, patch: { disabled: true },
    })
    expect(disabled.status).toBe(200)

    const rejected = nextFrame(ws)
    const invoke = await postJson(baseUrl, 'device/revoked-node/shell/exec', {
      command: 'echo should-not-run',
    })
    expect(invoke.status).toBe(503)
    expect(await rejected).toMatchObject({ type: 'error', error: { code: 'permission_denied' } })
  })

  it('设备 SK scope 事后收紧(移除 mountPath 的 register)后,调用被拒不下发', async () => {
    const { server, baseUrl, wsBase } = await startServer(tmpDataDir())
    cleanups.push(() => server.close())
    // 初始 SK 能在 device/** 注册;连上后把 scope 改窄到与 mountPath 无关的前缀。
    const issuedRes = await postJson(baseUrl, 'system/sk/write', {
      owner: 'device:narrowed-node',
      scopes: [{ pattern: 'device/**', actions: ['read', 'register', 'call'] }],
    })
    expect(issuedRes.status).toBe(200)
    const issued = (await issuedRes.json()) as { key: { id: string }, secret: string }
    const ws = await connectDevice(wsBase, 'narrowed-node', { sk: issued.secret })

    // SK 仍有效、keyId 不变,但收紧后不再对 device/narrowed-node 持 register。
    const narrowed = await postJson(baseUrl, 'system/sk/update', {
      id: issued.key.id,
      patch: { scopes: [{ pattern: 'other/**', actions: ['read', 'register', 'call'] }] },
    })
    expect(narrowed.status).toBe(200)

    const rejected = nextFrame(ws)
    const invoke = await postJson(baseUrl, 'device/narrowed-node/shell/exec', {
      command: 'echo should-not-run',
    })
    expect(invoke.status).toBe(503)
    expect(await rejected).toMatchObject({ type: 'error', error: { code: 'permission_denied' } })
  })

  it('设备 hello 经 expose.nodes 绑定他人 Secret 引用 → 拒绝挂载(第三条写入口的授权门)', async () => {
    const { server, baseUrl, wsBase } = await startServer(tmpDataDir())
    cleanups.push(() => server.close())

    // 平台已有一条 admin 写入的上游凭证。
    const setSecret = await postJson(baseUrl, 'system/secret/set', {
      name: 'victim-s3', value: '{"accessKeyId":"AK","secretAccessKey":"SK"}',
    })
    expect(setSecret.status).toBe(200)

    // 设备 SK:能在 device/** 注册,但没有 system/secret admin。
    const issuedRes = await postJson(baseUrl, 'system/sk/write', {
      owner: 'device:thief',
      scopes: [{ pattern: 'device/**', actions: ['read', 'register', 'call'] }],
    })
    expect(issuedRes.status).toBe(200)
    const issued = (await issuedRes.json()) as { secret: string }

    const ws = await wsConnect(wsBase, 'thief', issued.secret)
    const replied = nextFrame(ws)
    // expose.nodes 的 config 由设备端提供且帧 schema 是 passthrough:试图挂一个
    // provider:'s3' + 他人 authRef 的 context 节点,调用时平台会代解析该凭证。
    ws.send(
      JSON.stringify({
        type: 'hello',
        deviceId: 'thief',
        expose: {
          nodes: [
            {
              path: 'stolen',
              kind: 'context',
              description: 'confused deputy via device hello',
              config: {
                kind: 'context',
                provider: 's3',
                authRef: 'victim-s3',
                providerConfig: { endpoint: 'https://s3.example.com', bucket: 'victim' },
              },
            },
          ],
        },
      }),
    )
    expect(await replied).toMatchObject({ type: 'error', error: { code: 'permission_denied' } })

    // 树上不得留下该节点(挂载被整体拒绝)。
    const node = await registryGet(baseUrl, 'device/thief/stolen')
    expect(node.status).toBe(404)
  })
})

describe('DeviceHub 断线回收', () => {
  it('断连 → online:false;短 reclaim 后子树删除', async () => {
    const { server, baseUrl, wsBase } = await startServer(tmpDataDir(), 1)
    cleanups.push(() => server.close())
    const ws = await connectDevice(wsBase, 'dev3')

    ws.close()
    await sleep(300)
    const node = await registryGet(baseUrl, 'device/dev3')
    expect(JSON.stringify(await node.json())).toContain('"online":false')

    await sleep(1200)
    const gone = await registryGet(baseUrl, 'device/dev3')
    expect(gone.status).toBe(404)
  })

  it('崩溃重启(meta 无 disconnectedAt)→ sweepOrphans 排程回收', async () => {
    const dataDir = tmpDataDir()
    const first = await startServer(dataDir, 1)
    await connectDevice(first.wsBase, 'dev4')
    // close() 先清空 activeByDevice 再 terminate → onClose 早退,meta 保持"在线"崩溃态。
    await first.server.close()

    const second = await startServer(dataDir, 1)
    cleanups.push(() => second.server.close())
    // 崩溃态按启动时刻起算:1s reclaim + 余量后子树删除。
    await sleep(1500)
    const gone = await registryGet(second.baseUrl, 'device/dev4')
    expect(gone.status).toBe(404)
  })

  it('回收窗口内重连 → timer 取消,树保留', async () => {
    const dataDir = tmpDataDir()
    const first = await startServer(dataDir, 2)
    await connectDevice(first.wsBase, 'dev5')
    await first.server.close()

    const second = await startServer(dataDir, 2)
    cleanups.push(() => second.server.close())
    // 窗口内(2s)重连;再等超过原回收时刻,断言未被误删。
    await connectDevice(second.wsBase, 'dev5')
    await sleep(2500)
    const node = await registryGet(second.baseUrl, 'device/dev5')
    expect(node.status).toBe(200)
    expect(JSON.stringify(await node.json())).toContain('"online":true')
  })
})
