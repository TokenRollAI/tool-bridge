import {
  identify, KEY_DEVICE_META, KEY_DEVICE_OWNER, NodeRegistryStore, SKRegistryStore,
} from '@tool-bridge/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decidePairing, inspectPairing, pollPairing, startPairing } from '../src/devicePairing'
import { type DeviceChannel, processDeviceHello } from '../src/index'
import { TEST_ADMIN_SK } from './fixtures'
import { createTestApp } from './harness'

const deviceId = 'paired-server'
const mountPath = 'device/' + deviceId
const access = { runAs: 'user' as const, shell: { allow: ['echo'] }, fs: { roots: ['/srv/sample'], readOnly: false } }
const privateBody = 'private device reply'
const success = { disposition: 'completed', result: { ok: true, value: { content: privateBody } } } as const
const calls = {
  'shell/exec': { command: 'echo example' },
  'fs/get': { path: 'sample/README.md' },
  'fs/write': { path: 'sample/README.md', entry: { content: 'example', contentType: 'text/plain' } },
}

afterEach(() => vi.useRealTimers())

async function fixture(legacy = false) {
  vi.useFakeTimers({ toFake: ['Date'] })
  const invoke = vi.fn<DeviceChannel['invoke']>(async () => success)
  const app = await createTestApp({ device: { invoke, ws: async () => new Response(null, { status: 501 }) } })
  const store = app.state
  const keys = new SKRegistryStore(store)
  const caller = await keys.write({
    owner: 'user:operator', scopes: [{ pattern: mountPath + '/**', actions: ['read', 'write', 'call'] }],
  }, new Date().toISOString())
  const credential = async () => {
    if (legacy) {
      const { key, secret } = await keys.write({
        owner: 'device:' + deviceId, scopes: [{ pattern: mountPath + '/**', actions: ['register'] }],
        registerPaths: [mountPath],
      }, new Date().toISOString())
      return { keyId: key.id, secret }
    }
    const admin = await identify(store, TEST_ADMIN_SK, new Date().toISOString())
    const start = await startPairing(store, { deviceId, access, ttlSeconds: 60 })
    const { userCode } = start
    const { requestId } = await inspectPairing(store, userCode)
    await decidePairing(store, { userCode, requestId, access }, 'approve', admin!.keyId)
    vi.setSystemTime(Date.now() + start.intervalSeconds * 1000)
    const issued = await pollPairing(store, start.deviceCode)
    if (issued.status !== 'issued') throw new Error('Expected an approved device')
    return issued
  }
  const { keyId, secret } = await credential()
  await processDeviceHello({
    store, authorization: secret, deviceIdHint: deviceId,
    hello: { deviceId, expose: legacy ? { fs: access.fs, shell: access.shell } : access },
  })
  const meta = { deviceId, keyId, mountPath, connectedAt: new Date().toISOString(), advertisedPaths: ['shell', 'fs'] }
  await store.put(KEY_DEVICE_META + deviceId, meta)
  const call = (path: keyof typeof calls) => app.request('https://tb.test/' + mountPath + '/' + path, {
    method: 'POST', body: JSON.stringify(calls[path]),
    headers: { 'content-type': 'application/json', 'accept': 'application/json', 'authorization': 'Bearer ' + caller.secret },
  })
  return { store, keys, caller, invoke, keyId, meta, call }
}

describe('paired Shell and FS responses', () => {
  it('dispatches each operation once without issuing an unrelated upload grant', async () => {
    const { call, invoke, keyId } = await fixture()
    for (const path of ['shell/exec', 'fs/get', 'fs/write'] as const) {
      const result = await call(path)
      expect(result.status).toBe(200)
      expect(result.headers.get('cache-control')).toBe('no-store')
      expect(await result.json()).toEqual(success.result.value)
      expect(invoke).toHaveBeenLastCalledWith(deviceId, expect.objectContaining({
        expectedRegistration: { keyId, mountPath }, path, arguments: calls[path],
      }))
    }
    expect(invoke).toHaveBeenCalledTimes(3)
    expect(invoke.mock.calls.every(([, request]) => !request.context?.upload)).toBe(true)
  })

  it('refuses dispatch after a device is disabled, even when transport still appears connected', async () => {
    const { call, invoke, keys, keyId } = await fixture()
    await keys.update(keyId, { disabled: true })
    expect((await call('shell/exec')).status).toBe(404)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('rechecks the caller immediately before dispatch', async () => {
    const { call, invoke, keys, caller, store } = await fixture()
    const get = store.get.bind(store)
    vi.spyOn(store, 'get').mockImplementation(async (key) => {
      if (key === KEY_DEVICE_OWNER + deviceId) await keys.update(caller.key.id, { scopes: [] })
      return get(key)
    })
    expect((await call('fs/write')).status).toBe(404)
    expect(invoke).not.toHaveBeenCalled()
  })

  it.each([
    ['shell/exec', 'call'], ['shell/exec', 'read'], ['fs/get', 'read'], ['fs/write', 'write'], ['fs/write', 'read'],
  ] as const)('discards %s if the caller loses %s during device I/O', async (path, action) => {
    const { call, keys, caller, invoke } = await fixture()
    invoke.mockImplementationOnce(async () => {
      await keys.update(caller.key.id, { scopes: [
        ...caller.key.scopes, { pattern: mountPath + '/**', actions: [action], effect: 'deny' },
      ] })
      return success
    })
    const result = await call(path)
    expect(result.status).toBe(404)
    expect(await result.text()).not.toContain(privateBody)
    expect(invoke).toHaveBeenCalledOnce()
  })

  it.each(['caller disabled', 'caller changed', 'device disabled', 'device expired', 'device deleted',
    'owner removed', 'registration removed', 'new connection', 'empty reconnect', 'mount removed'])(
    'withholds a late error after %s without retrying the call', async (change) => {
      const { call, caller, invoke, keys, keyId, meta, store } = await fixture()
      invoke.mockImplementationOnce(async () => {
        switch (change) {
          case 'caller disabled':
            await keys.update(caller.key.id, { disabled: true })
            break
          case 'caller changed':
            await keys.update(caller.key.id, { owner: 'user:other' })
            break
          case 'device disabled':
            await keys.update(keyId, { disabled: true })
            break
          case 'device expired':
            vi.setSystemTime(Date.now() + 61_000)
            break
          case 'device deleted':
            await keys.delete(keyId)
            break
          case 'owner removed':
            await store.delete(KEY_DEVICE_OWNER + deviceId)
            break
          case 'registration removed':
            await store.delete(KEY_DEVICE_META + deviceId)
            break
          case 'new connection':
            await store.put(KEY_DEVICE_META + deviceId, { ...meta, connectedAt: new Date(Date.now() + 1).toISOString() })
            break
          case 'empty reconnect':
            await store.put(KEY_DEVICE_META + deviceId, { ...meta, advertisedPaths: [] })
            break
          case 'mount removed':
            await new NodeRegistryStore(store).deleteSubtree(mountPath)
            break
        }
        return {
          disposition: 'completed', result: { ok: false, error: { code: 'unavailable', message: privateBody, retryable: true } },
        }
      })
      const result = await call('shell/exec')
      expect(result.status).toBe(change.startsWith('caller') ? 401 : 404)
      const body = await result.json()
      expect(body).toMatchObject({ retryable: false })
      expect(JSON.stringify(body)).not.toContain(privateBody)
      expect(invoke).toHaveBeenCalledOnce()
    },
  )

  it('keeps a dedicated device credential usable without a pairing owner or metadata', async () => {
    const { call, store, invoke } = await fixture(true)
    await store.delete(KEY_DEVICE_META + deviceId)
    expect((await call('shell/exec')).status).toBe(200)
    expect((await call('fs/get')).status).toBe(200)
    expect(invoke).toHaveBeenCalledTimes(2)
  })
})
