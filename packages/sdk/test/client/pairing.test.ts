import { describe, expect, it, vi } from 'vitest'
import { createDeviceInvite, createToolBridgeClient, pairingOrigin, type PairingReview } from '../../src/client/index'

const baseUrl = 'https://bridge.example'
const deviceId = 'mac'
const requestId = 'a6473421-6e68-48c5-9807-a1a6fded1206'
const userCode = 'M7KF-W2QP'
const deviceCode = 'd'.repeat(43)
const expiresAt = '2026-12-13T12:00:00.000Z'
const review: PairingReview = { requestId, deviceId, expiresAt, status: 'pending' }
const start = { userCode, deviceCode, expiresAt, intervalSeconds: 5 }

describe('device pairing client', () => {
  it('preserves reviewed permissions on approval and never sends administrator credentials on start or collection', async () => {
    const access = { runAs: 'root' as const, shell: { allow: ['*'] }, fs: { roots: ['/srv/目录'], readOnly: true } }
    const responses = [
      start, { ...review, access }, { ...review, access, status: 'approved' },
      { deviceId, access, keyId: requestId, status: 'issued', secret: 'device_secret' },
    ]
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()))
    const client = createToolBridgeClient({ baseUrl, sk: 'approval-key', fetcher })
    await client.pairStart({ deviceId, access })
    const inspected = await client.pairInspect({ userCode })
    expect(inspected.access).toEqual(access)
    await client.pairApprove({ userCode, requestId, access: inspected.access })
    expect(await client.pairPoll({ deviceCode })).toMatchObject({ status: 'issued', access })
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { deviceId, access }, { userCode }, { userCode, requestId, access }, { deviceCode },
    ])
    expect(fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).has('authorization'))).toEqual([false, true, true, false])
  })

  it('never resolves profile credentials for start/poll and performs one POST per call', async () => {
    const issued = { status: 'issued', secret: 'test_key', deviceId, keyId: requestId }
    const responses = [start, { status: 'pending', intervalSeconds: 5 }, issued]
    const sk = vi.fn(() => 'admin-key')
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()))
    const client = createToolBridgeClient({ baseUrl, sk, fetcher })
    const { signal } = new AbortController()
    expect(await client.pairStart({ deviceId, ttlSeconds: 60 }, { signal })).toEqual(start)
    expect(await client.pairPoll({ deviceCode }, { signal })).toEqual({ status: 'pending', intervalSeconds: 5 })
    expect(await client.pairPoll({ deviceCode }, { signal })).toEqual(issued)
    expect(sk).not.toHaveBeenCalled()
    expect(fetcher).toHaveBeenCalledTimes(3)
    for (const [i, [url, init]] of fetcher.mock.calls.entries()) {
      expect(url).toBe(baseUrl + '/~device/pair/' + (i ? 'poll' : 'start'))
      expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error', signal })
      expect(new Headers(init?.headers).has('authorization')).toBe(false)
      expect(JSON.parse(String(init?.body))).toEqual(i ? { deviceCode } : { deviceId, ttlSeconds: 60 })
    }
  })

  it('requires current credentials and pinning for decisions, with no secrets in review results', async () => {
    let key = 0
    const sk = () => 'key-' + ++key
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ...review, deviceCode, secret: 'private' }))
    const client = createToolBridgeClient({ baseUrl, sk, fetcher })
    expect(await client.pairInspect({ userCode: 'm7kfw2qp' })).toEqual(review)
    expect(await client.pairApprove({ userCode, requestId })).toEqual(review)
    expect(await client.pairDeny({ userCode, requestId })).toEqual(review)
    for (const [i, [url, init]] of fetcher.mock.calls.entries()) {
      expect(url).toBe(baseUrl + '/~device/pair/' + ['inspect', 'approve', 'deny'][i])
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer key-' + (i + 1))
      expect(JSON.parse(String(init?.body))).toEqual(i ? { userCode, requestId } : { userCode })
    }
    const anonymous = createToolBridgeClient({ baseUrl, fetcher })
    await expect(anonymous.pairInspect({ userCode })).rejects.toMatchObject({ code: 'permission_denied' })
    await expect(client.pairApprove({ userCode, requestId: '' })).rejects.toMatchObject({ kind: 'invalid' })
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('permits only exact HTTPS origins or HTTP loopback, before resolving any credentials', async () => {
    const fetcher = vi.fn()
    const sk = vi.fn(() => 'admin-key')
    for (const value of ['https://bridge.example/', 'https://[fd7a:115c:a1e0::2]:8443',
      'http://127.0.0.1:8000', 'http://[::1]', 'http://localhost:8888/']) {
      expect(pairingOrigin(value)).toBe(new URL(value).origin)
    }
    for (const value of ['http://bridge.example', 'http://127.1', 'https://bridge.example/prefix',
      'https://bridge.example/a/..', '/proxy', 'https://bridge.example//', 'https://@bridge.example']) {
      const client = createToolBridgeClient({ baseUrl: value, sk, fetcher })
      await expect(client.pairStart({ deviceId })).rejects.toMatchObject({ kind: 'invalid' })
      await expect(client.pairPoll({ deviceCode })).rejects.toMatchObject({ kind: 'invalid' })
      await expect(client.pairInspect({ userCode })).rejects.toMatchObject({ kind: 'invalid' })
      await expect(client.pairApprove({ userCode, requestId })).rejects.toMatchObject({ kind: 'invalid' })
      await expect(client.pairDeny({ userCode, requestId })).rejects.toMatchObject({ kind: 'invalid' })
    }
    for (const value of ['https://u:p@bridge.example/', 'https://bridge.example?q', 'https://bridge.example#anchor']) {
      expect(pairingOrigin(value)).toBeNull()
      expect(() => createToolBridgeClient({ baseUrl: value, sk, fetcher })).toThrow()
    }
    expect(sk).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('resolves an empty Dashboard base to a checked browser origin, never an unchecked relative URL', async () => {
    try {
      const fetcher = vi.fn<typeof fetch>(async () => Response.json(review))
      vi.stubGlobal('location', { origin: baseUrl })
      const client = createToolBridgeClient({ baseUrl: '', sk: 'admin-key', fetcher })
      await client.pairInspect({ userCode })
      expect(fetcher.mock.calls[0]?.[0]).toBe(baseUrl + '/~device/pair/inspect')
      vi.stubGlobal('location', { origin: 'http://gateway.example' })
      await expect(client.pairInspect({ userCode })).rejects.toMatchObject({ kind: 'invalid' })
      vi.stubGlobal('location', undefined)
      await expect(client.pairInspect({ userCode })).rejects.toMatchObject({ kind: 'invalid' })
      expect(fetcher).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('redacts reflected error content, rejects malformed responses and never automatically retries', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 'rate_limited', message: deviceCode, retryable: true }, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ status: 'issued', deviceId, secret: 'private' }))
      .mockRejectedValueOnce(new TypeError(deviceCode))
    const client = createToolBridgeClient({ baseUrl, fetcher })
    await expect(client.pairPoll({ deviceCode })).rejects.toMatchObject({
      code: 'rate_limited', status: 429, message: expect.not.stringContaining(deviceCode),
    })
    await expect(client.pairPoll({ deviceCode })).rejects.toMatchObject({
      kind: 'protocol', message: expect.not.stringContaining('private'),
    })
    await expect(client.pairPoll({ deviceCode })).rejects.toMatchObject({
      kind: 'network', message: expect.not.stringContaining(deviceCode),
    })
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
})

describe('device invitations', () => {
  const invite = { userCode, inviteCode: deviceCode, expiresAt: '2099-01-01T00:00:00.000Z' }
  const input = { deviceId: 'build-01', runAs: 'root' as const, allow: ['*'], ttlSeconds: 3600 }

  it('authorizes a single scoped request and keeps the token out of the download URL', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(invite))
    const client = createToolBridgeClient({ baseUrl, sk: 'test-admin-key', fetcher })
    const issued = await createDeviceInvite(client, baseUrl, input)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0]!
    expect(url).toBe(baseUrl + '/~device/pair/invite')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-admin-key')
    expect(JSON.parse(String(init?.body))).toEqual(input)
    expect(issued).toMatchObject({ userCode, expiresAt: invite.expiresAt, deviceId: input.deviceId })
    expect(issued.command).toContain('TB_JOIN_TOKEN=\'' + deviceCode + '\'')
    expect(issued.command).toContain('--run-as root --allow \'*\' --ttl 3600 --yes')
    expect(issued.command.split('&&')[0]).not.toContain(deviceCode)
    expect(issued.command).not.toContain('test-admin-key')
    expect(issued.command).not.toContain(userCode)
  })

  it('rejects untrusted shell input, origin mismatch, and anonymous requests before reserving a name', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const client = createToolBridgeClient({ baseUrl, sk: 'admin-key', fetcher })
    for (const data of [{ deviceId: 'x;id' }, { allow: ['echo\'x'] }, { allow: ['*', 'git'] }, { ttlSeconds: 59 }]) {
      await expect(createDeviceInvite(client, baseUrl, { ...input, ...data })).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    await expect(createDeviceInvite(client, 'https://other.example', input)).rejects.toThrow()
    await expect(createDeviceInvite(createToolBridgeClient({ baseUrl, fetcher }), baseUrl, input)).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('never constructs a command from a malformed or expired reply, or echoes a sensitive error', async () => {
    for (const body of [{ ...invite, inviteCode: '\';echo bad' }, { ...invite, expiresAt: '2000-01-01T00:00:00.000Z' }]) {
      const client = createToolBridgeClient({ baseUrl, sk: 'key', fetcher: async () => Response.json(body) })
      await expect(createDeviceInvite(client, baseUrl, input)).rejects.toThrow()
    }
    const client = createToolBridgeClient({
      baseUrl, sk: 'key', fetcher: async () => Response.json({ code: 'conflict', error: deviceCode }, { status: 409 }),
    })
    await expect(createDeviceInvite(client, baseUrl, input)).rejects.not.toThrow(deviceCode)
  })
})
