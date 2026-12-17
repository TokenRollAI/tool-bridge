import { KEY_DEVICE_META, NodeRegistryStore, SKRegistryStore, type ToolSpec } from '@tool-bridge/core'
import { createStructuredCommandRuntime, processSessionCommands } from '@tool-bridge/core/node'
import { workspaceToolResults } from '@tool-bridge/core/protocol'
import { describe, expect, it, vi } from 'vitest'
import { execPath } from 'node:process'
import { type DeviceChannel, processDeviceHello } from '../src/index'
import { bearer, createTestApp } from './harness'

const now = '2026-01-01T00:00:00.000Z'
const deviceId = 'runner'
const mountPath = 'device/' + deviceId
const runtime = createStructuredCommandRuntime({
  version: 1, path: 'tools/issues', description: 'fixture',
  commands: [{
    name: 'get', executable: execPath, description: 'fixture query', effect: 'read',
    argv: ['-e', 'process.stdout.write(process.argv[1])', { input: 'id', required: true, choices: ['sample'] }],
    session: { path: 'sessions' },
  }],
}, { env: {} })
const path = mountPath + '/' + runtime.path
const selection = { path, uri: 'tool://issues/get' }
const args = { id: 'sample' }

async function setup() {
  const simulate: DeviceChannel['invoke'] = async (_, req) => ({
    disposition: 'completed', result: { ok: true, value: await runtime.invoke('get', req.arguments) },
  })
  const invoke = vi.fn(simulate)
  const app = await createTestApp({ device: { invoke, ws: async () => new Response(null, { status: 501 }) } })
  const keys = new SKRegistryStore(app.state)
  const registry = new NodeRegistryStore(app.state)
  const register = () => keys.write({ owner: 'device:runner', scopes: [{ pattern: mountPath + '/**', actions: ['register'] }] }, now)
  const device = await register()
  const reader = await keys.write({ owner: 'user:reader', scopes: [{ pattern: mountPath + '/**', actions: ['read', 'call'] }] }, now)
  const meta = { deviceId, keyId: device.key.id, mountPath, connectedAt: now, advertisedPaths: [runtime.path] }
  const connect = async (cmds: ToolSpec[] = runtime.cmds, key = device) => {
    await processDeviceHello({
      store: app.state, deviceIdHint: deviceId, authorization: 'Bearer ' + key.secret, now,
      hello: { deviceId, expose: {
        shell: { allow: [] },
        nodes: [
          { path: runtime.path, kind: 'tool', description: 'fixture', cmds },
          { path: 'projects/issues', kind: 'tool', description: 'fixture', cmds },
          { path: 'sessions', kind: 'tool', description: 'fixture', cmds: processSessionCommands(runtime.sessionBindings[0]!) },
        ],
      } },
    })
    await app.state.put(KEY_DEVICE_META + deviceId, {
      ...meta, keyId: key.key.id, advertisedPaths: [runtime.path, 'sessions', 'shell', 'projects/issues'],
    })
  }
  await connect()
  const post = (route: string, body: object) => app.request('https://tb.test/~workspace/tools/' + route,
    bearer(reader.secret, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  const resolve = (body: object = selection) => post('resolve', body)
  const info = async () => {
    const response = await resolve()
    expect(response.status).toBe(200)
    return workspaceToolResults.resolve.parse(await response.json())
  }
  const call = (sourceId: string, input: object = args) => post('call', { ...selection, sourceId, arguments: input })
  return { app, call, connect, device, info, invoke, keys, meta, reader, register, registry, resolve }
}

describe('workspace structured device queries', () => {
  it('dispatches the validated query once, with a live registration and without an upload capability', async () => {
    const { call, device, info, invoke, reader, registry } = await setup()
    const binding = await info()
    expect(binding).toMatchObject({ ...selection, effect: 'read', provider: 'device', command: 'get' })
    await registry.touchSeen(mountPath, new Date().toISOString())
    expect(await info()).toEqual(binding)
    for (const input of [{}, { id: 'other' }, { ...args, '~delivery': 'fallback' }, { ...args, argv: ['unexpected'] }]) {
      expect((await call(binding.sourceId, input)).status).toBe(400)
    }
    expect(invoke).not.toHaveBeenCalled()
    const response = await call(binding.sourceId)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      ...selection, sourceId: binding.sourceId, content: { stdout: 'sample', outcome: 'exited', exitCode: 0 },
    })
    expect(invoke).toHaveBeenCalledExactlyOnceWith(deviceId, expect.objectContaining({
      expectedRegistration: { keyId: device.key.id, mountPath }, path: runtime.path + '/get', arguments: args,
      context: expect.objectContaining({ caller: { keyId: reader.key.id, owner: reader.key.owner } }),
    }))
    expect(invoke.mock.calls[0]![1].context?.upload).toBeUndefined()
  })

  it('excludes shell, project, session, arbitrary SDK, write, confirm and mailbox-only commands', async () => {
    const { connect, resolve, invoke } = await setup()
    for (const [relative, uri] of [
      ['shell', 'tool://shell/exec'], ['sessions', 'tool://sessions/list'], ['sessions', 'tool://sessions/start'],
      ['projects/issues', selection.uri],
    ]) {
      expect((await resolve({ path: mountPath + '/' + relative, uri })).ok).toBe(false)
    }
    for (const change of [
      { outputSchema: undefined }, { effect: undefined }, { effect: 'write' }, { effect: 'unknown' },
      { confirm: true }, { delivery: 'mailbox' as const },
    ]) {
      await connect([{ ...runtime.cmds[0]!, ...change }])
      expect((await resolve()).status).toBe(503)
    }
    await connect([runtime.cmds[0]!, runtime.cmds[0]!])
    expect((await resolve()).status).toBe(404)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('never forwards to a same-millisecond reconnect, changed registration or stale advertisement', async () => {
    const { app, call, connect, device, info, invoke, keys, meta, register, registry } = await setup()
    const first = await info()
    await connect()
    expect((await call(first.sourceId)).status).toBe(409)
    const second = await info()
    for (const patch of [
      { advertisedPaths: [] }, { disconnectedAt: now }, { deviceId: 'replacement' }, { keyId: 'other' }, { mountPath: 'other' },
    ]) {
      await app.state.put(KEY_DEVICE_META + deviceId, { ...meta, ...patch })
      expect((await call(second.sourceId)).status).toBe(404)
    }
    await app.state.put(KEY_DEVICE_META + deviceId, meta)
    await keys.update(device.key.id, { scopes: [] })
    expect((await call(second.sourceId)).status).toBe(404)
    await registry.deleteSubtree(mountPath)
    await connect(runtime.cmds, await register())
    expect((await call(second.sourceId)).status).toBe(409)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('withholds both successful and failed replies on revocation during the call', async () => {
    const { call, device, info, invoke, keys, reader } = await setup()
    const { sourceId } = await info()
    invoke.mockImplementationOnce(async () => {
      await keys.update(reader.key.id, { scopes: [] })
      return { disposition: 'completed', result: { ok: true, value: 'private reply' } }
    })
    const success = await call(sourceId)
    expect(success.status).toBe(404)
    expect(await success.text()).not.toContain('private reply')
    await keys.update(reader.key.id, { scopes: reader.key.scopes })
    invoke.mockImplementationOnce(async () => {
      await keys.update(device.key.id, { disabled: true })
      return { disposition: 'completed', result: { ok: false, error: { code: 'unavailable', message: 'private error', retryable: false } } }
    })
    const failure = await call(sourceId)
    expect(failure.status).toBe(404)
    expect(await failure.text()).not.toContain('private error')
  })

  it('rejects unexpected payloads instead of treating a receipt as process output', async () => {
    const { call, info, invoke } = await setup()
    const { sourceId } = await info()
    invoke.mockResolvedValueOnce({
      disposition: 'completed', result: { ok: true, value: { queued: true, id: 'private receipt' } },
    })
    const response = await call(sourceId)
    expect(response.status).toBe(503)
    expect(await response.text()).not.toContain('private receipt')
  })

  it('never queues or retries uncertain realtime calls even if the command supports both transports', async () => {
    const { call, connect, info, invoke } = await setup()
    await connect([{ ...runtime.cmds[0]!, delivery: 'both' }])
    const { sourceId } = await info()
    invoke.mockResolvedValueOnce({
      disposition: 'unknown', result: { ok: false, error: { code: 'unavailable', message: 'timeout', retryable: true } },
    })
    const response = await call(sourceId)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ retryable: false })
    expect(invoke).toHaveBeenCalledOnce()
  })
})
