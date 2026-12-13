import { KEY_DEVICE_META, NodeRegistryStore, SKRegistryStore, type ToolSpec } from '@tool-bridge/core'
import { workspaceInputs } from '@tool-bridge/core/protocol'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod/v4'
import { type DeviceChannel, processDeviceHello } from '../src/index'
import { createTestApp } from './harness'

const deviceId = 'mac'
const mountPath = 'device/mac'
const relative = 'projects/bridge'
const path = mountPath + '/' + relative
const binding = crypto.randomUUID()
const read = { binding, path: 'sample.ts', offset: 2, limit: 1 }
const list = { binding, path: '.', offset: 0, limit: 10 }
const grep = { binding, pattern: 'value', offset: 0, limit: 10, livePage: true }
const content = 'private fixture'
const reply = { disposition: 'completed', result: { ok: true, value: { content, version: 'v1' } } } as const
const info = { deviceId, name: 'bridge', binding, commands: [], editable: false }
const simulate: DeviceChannel['invoke'] = async (_, req) => {
  const success = (value: unknown) => ({ disposition: 'completed', result: { ok: true, value } } as const)
  switch (req.path) {
    case relative + '/info': return success({ ...info, registration: crypto.randomUUID() })
    case relative + '/list': return success({ entries: [], truncated: false })
    case relative + '/grep': return success({ matches: [], truncated: false })
    default: return reply
  }
}
const commands: ToolSpec[] = [
  ...Object.entries(workspaceInputs).map(([name, schema]) => ({
    name, effect: 'read' as const, confirm: false, inputSchema: z.toJSONSchema(schema),
  })),
  { name: 'revision', effect: 'read', confirm: false }, { name: 'edit', effect: 'write' }, { name: 'run', effect: 'write' },
]

async function setup() {
  const invoke = vi.fn(simulate)
  const app = await createTestApp({ device: { invoke, ws: async () => new Response(null, { status: 501 }) } })
  const keys = new SKRegistryStore(app.state)
  const register = () => keys.write({
    owner: 'device:mac', scopes: [{ pattern: 'device/**', actions: ['register'] }],
  }, new Date().toISOString())
  const device = await register()
  const reader = await keys.write({
    owner: 'user:reader', scopes: [{ pattern: path, actions: ['read', 'call'] }],
  }, new Date().toISOString())
  const connect = async (cmds: ToolSpec[], who = device) => {
    await processDeviceHello({
      store: app.state, deviceIdHint: deviceId, authorization: 'Bearer ' + who.secret,
      hello: { deviceId, expose: { nodes: [{ path: relative, kind: 'tool', description: 'fixture', cmds }] } },
    })
    await app.state.put(KEY_DEVICE_META + deviceId, {
      deviceId, mountPath, keyId: who.key.id, advertisedPaths: [relative],
    })
  }
  await connect(commands)
  const post = (command: string, body: object, direct = false) => app.request(
    'https://tb.test/' + (direct ? '' : '~workspace/') + path + '/' + command, {
      method: 'POST', body: JSON.stringify(direct || command === 'info' ? body : { registration: device.key.id, ...body }),
      headers: { 'authorization': 'Bearer ' + reader.secret, 'content-type': 'application/json', 'accept': 'application/json' },
    },
  )
  return { app, connect, device, invoke, keys, post, reader, register }
}

describe('live device project reads', () => {
  it('sends one device request with the bound arguments and never issues an upload capability', async () => {
    const { app, invoke, post, reader, device } = await setup()
    const upload = vi.spyOn(app.deps.storeRepository!.callCapabilities, 'compare')
    const requests = { info: {}, list, read, grep }
    for (const [command, args] of Object.entries(requests)) {
      const res = await post(command, args)
      expect(res.status).toBe(200)
      expect(res.headers.get('cache-control')).toBe('no-store')
      const response = await res.json()
      if (command === 'info') expect(response).toEqual({ ...info, registration: device.key.id })
      if (command === 'read') expect(response).toEqual(reply.result.value)
      expect(invoke).toHaveBeenLastCalledWith(deviceId, expect.objectContaining({
        expectedRegistration: { keyId: device.key.id, mountPath },
        arguments: args, path: relative + '/' + command,
        context: expect.objectContaining({ caller: { owner: reader.key.owner, keyId: reader.key.id } }),
      }))
    }
    expect(invoke).toHaveBeenCalledTimes(4)
    for (const [command, args] of Object.entries({ ...requests, revision: { binding } })) {
      const res = await post(command, args, true)
      expect(res.status).toBe(200)
      expect(res.headers.get('x-tb-delivery')).toBe('realtime')
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
    expect(invoke.mock.calls.every(([, req]) => req.context?.upload === undefined)).toBe(true)
    expect(upload).not.toHaveBeenCalled()
  })

  it('never forwards a previous binding to a new registration at the same project address', async () => {
    const { app, connect, device, invoke, post, register } = await setup()
    await new NodeRegistryStore(app.state).deleteSubtree(mountPath)
    const replacement = await register()
    await connect(commands, replacement)
    for (const [command, args] of Object.entries({ list, read, grep })) {
      const res = await post(command, args)
      expect(res.status).toBe(409)
      expect(await res.text()).not.toContain(device.key.id)
    }
    expect(invoke).not.toHaveBeenCalled()
    expect(await (await post('info', {})).json()).toMatchObject({ registration: replacement.key.id })
    expect((await post('read', { ...read, registration: replacement.key.id })).status).toBe(200)
  })

  it('rejects mismatched or overbroad replies without exposing their contents', async () => {
    const { invoke, post } = await setup()
    for (const [command, args, value] of [
      ['info', {}, { ...info, deviceId: 'other' }],
      ['read', read, { content, version: 'v1', offset: 1 }],
      ['grep', grep, { matches: [{ path: 'sample.ts', line: 1, text: content }], truncated: true, nextOffset: 7 }],
      ['list', list, { entries: [], truncated: false, revision: 'review' }],
    ] as const) {
      invoke.mockResolvedValueOnce({ disposition: 'completed', result: { ok: true, value } })
      const res = await post(command, args)
      expect(res.status).toBe(503)
      expect(await res.text()).not.toContain(content)
    }
  })

  it('downgrades first pages and whole-file reads on old devices, never a continuation', async () => {
    const { connect, invoke, post } = await setup()
    await connect(commands.map(({ name, effect, confirm }) => ({ name, effect, confirm })))
    expect((await post('list', list)).status).toBe(200)
    expect((await post('grep', grep)).status).toBe(200)
    expect((await post('read', read)).status).toBe(200)
    expect(invoke.mock.calls.map(([, req]) => req.arguments)).toStrictEqual([
      { binding, path: '.' }, { binding, pattern: 'value', limit: 10 }, { binding, path: 'sample.ts' },
    ])
    expect((await post('list', { ...list, offset: 10, listingVersion: 'a'.repeat(64) })).status).toBe(503)
    expect((await post('grep', { ...grep, offset: 10 })).status).toBe(503)
    expect(invoke).toHaveBeenCalledTimes(3)
  })

  it('discards a continuation if the device lost paging support during the call', async () => {
    const { connect, invoke, post } = await setup()
    invoke.mockImplementationOnce(async () => {
      await connect(commands.map(({ name, effect, confirm }) => ({ name, effect, confirm })))
      return { disposition: 'completed', result: { ok: true, value: { matches: [], truncated: false } } }
    })
    const response = await post('grep', { ...grep, offset: 10 })
    expect(invoke).toHaveBeenCalledOnce()
    expect(response.status).toBe(503)
  })

  it('rejects controls, incorrect path and grant shapes, writes, and a tool replacing the project', async () => {
    const { connect, invoke, post } = await setup()
    for (const op of ['edit', 'run', 'revision', 'READ', 'read%2Frun']) expect((await post(op, {})).status).toBe(404)
    for (const patch of [
      { binding: undefined }, { registration: undefined }, { path: '../private' }, { path: '/absolute' }, { offset: 0 },
      { '~delivery': 'fallback' }, { revision: 'another-view' }, { session: {} },
    ]) expect((await post('read', { ...read, ...patch })).status).toBe(400)
    expect((await post('info', { binding })).status).toBe(400)
    expect((await post('list', { ...list, offset: 10 })).status).toBe(400)
    await connect(commands.map(cmd => cmd.name === 'read' ? { ...cmd, effect: 'write' } : cmd))
    expect((await post('read', read)).status).toBe(503)
    await connect([{ name: 'read' }])
    expect((await post('read', read)).status).toBe(404)
    expect(invoke).not.toHaveBeenCalled()
    // Existing custom tools keep ordinary dispatch and upload semantics.
    expect((await post('read', {}, true)).status).toBe(200)
    expect(invoke.mock.calls[0]![1].context?.upload).toBeDefined()
  })

  it.each([false, true])('withholds responses when the caller loses access during device IO (direct %s)', async (direct) => {
    const { invoke, keys, post, reader } = await setup()
    for (const [command, args] of Object.entries({ info: {}, list, read, grep })) {
      for (const action of ['read', 'call'] as const) {
        await keys.update(reader.key.id, { scopes: reader.key.scopes })
        invoke.mockImplementationOnce(async () => {
          await keys.update(reader.key.id, { scopes: [{ pattern: path, actions: [action] }] })
          return reply
        })
        const res = await post(command, args, direct)
        expect(res.status).toBe(404)
        expect(await res.text()).not.toContain(content)
      }
    }
    expect(invoke).toHaveBeenCalledTimes(8)
  })

  it.each([
    'disable', 'reassign', 'withdraw', 'remove metadata', 'disable device', 'revoke registration', 'replace device', 'delete key',
  ])('discards late project data on %s', async (change) => {
    const { app, connect, device, invoke, keys, post, reader, register } = await setup()
    invoke.mockImplementationOnce(async () => {
      switch (change) {
        case 'disable':
          await keys.update(reader.key.id, { disabled: true })
          break
        case 'reassign':
          await keys.update(reader.key.id, { owner: 'user:other' })
          break
        case 'disable device':
          await keys.update(device.key.id, { disabled: true })
          break
        case 'delete key':
          await keys.delete(device.key.id)
          break
        case 'revoke registration':
          await keys.update(device.key.id, { scopes: [] })
          break
        case 'remove metadata':
          await app.state.delete(KEY_DEVICE_META + deviceId)
          break
        case 'withdraw':
          await app.state.put(KEY_DEVICE_META + deviceId, { deviceId, mountPath, keyId: device.key.id, advertisedPaths: [] })
          break
        case 'replace device':
          await new NodeRegistryStore(app.state).deleteSubtree(mountPath)
          await connect(commands, await register())
          break
      }
      return reply
    })
    const res = await post('read', read)
    expect(invoke).toHaveBeenCalledOnce()
    expect(res.status).toBe(change === 'disable' || change === 'reassign' ? 401 : 404)
    const response = await res.text()
    expect(response).not.toContain(content)
    expect(response).not.toContain(device.key.id)
  })
})
