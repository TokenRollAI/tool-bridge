import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installJoinedDaemon, preflightJoinedDaemon } from '../src/daemon'
import { CliError, resetFetch, setFetch } from '../src/http'
import { runDeviceConnection } from '../src/deviceRuntime'
import { devicePairing } from '../src/pairingCredentials'
import { runMain } from '../src/main'

vi.mock('../src/daemon', () => ({
  installJoinedDaemon: vi.fn(),
  preflightJoinedDaemon: vi.fn(),
}))
vi.mock('../src/deviceRuntime', () => ({ runDeviceConnection: vi.fn() }))

const baseUrl = 'https://gateway.example'
const deviceId = 'example-host'
const keyId = randomUUID()
const sk = 'private_registration'
const token = 'q'.repeat(43)
const received = { status: 'issued', keyId, secret: sk, deviceId }
const admin = 'personal-key-never-sent-to-the-device'
const userCode = 'ABCD-2345'
const ready = { installed: true, active: true, connection: 'ready', enabled: true, deviceId } as const
const joinArgs = ['join', baseUrl, '--device-id', deviceId, '--run-as', 'user']
const entry = [...joinArgs, '--token-stdin']
let dir: string
const savedExit = process.exitCode
const output = (stream: typeof process.stdout | typeof process.stderr) =>
  vi.mocked(stream.write).mock.calls.map(a => a[0]).join('')

function replies(...bodies: unknown[]) {
  const fn = vi.fn<typeof fetch>(async () => {
    const item = bodies.shift()
    return item instanceof Response ? item : Response.json(item)
  })
  setFetch(fn)
  return fn
}

function cli(...args: string[]) {
  process.exitCode = 0
  return runMain(args, { from: 'user' })
}

function stdin(data: string) {
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(data)]) as typeof process.stdin)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tb-join-'))
  vi.stubEnv('XDG_CONFIG_HOME', dir)
  vi.stubEnv('TB_SK', admin)
  vi.stubEnv('TB_BASE_URL', baseUrl)
  vi.spyOn(process, 'geteuid').mockReturnValue(1000)
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  vi.mocked(installJoinedDaemon).mockReset().mockResolvedValue(ready)
  vi.mocked(preflightJoinedDaemon).mockReset().mockResolvedValue(undefined)
  vi.mocked(runDeviceConnection).mockReset().mockResolvedValue(undefined)
  stdin(token + '\n')
})

afterEach(() => {
  try {
    for (const secret of [admin, sk]) expect(output(process.stdout) + output(process.stderr)).not.toContain(secret)
    expect(output(process.stderr)).not.toContain(token)
  } finally {
    process.exitCode = savedExit
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    resetFetch()
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('device onboarding', () => {
  it('requires confirmed scope and produces one private command for the selected gateway', async () => {
    const fn = replies({ userCode, inviteCode: token, expiresAt: new Date(Date.now() + 200000).toISOString() })
    const cmd = ['device', 'invite', deviceId, '--run-as', 'root', '--allow', '*', '--json']
    expect(await cli(...cmd)).toMatchObject({ code: 'permission_denied' })
    expect(fn).not.toHaveBeenCalled()
    vi.mocked(process.stdout.write).mockClear()
    expect(await cli(...cmd, '--yes')).toEqual({ ok: true })
    expect(fn).toHaveBeenCalledTimes(1)
    const [url, init] = fn.mock.calls[0]!
    expect(url).toBe(baseUrl + '/~device/pair/invite')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + admin)
    expect(JSON.parse(String(init?.body))).toEqual({ deviceId, runAs: 'root', allow: ['*'] })
    const { command } = JSON.parse(output(process.stdout))
    expect(command).toContain(token)
    expect(command).toContain('--run-as root --allow \'*\' --yes')
  })

  it('rejects ssh option injection and unsupported sessions before reservation', async () => {
    const fn = replies()
    for (const args of [['--ssh=-Fconfig'], ['--ssh', 'host;id'], ['--ssh', 'host', '--ttl', '60']]) {
      expect(await cli('device', 'invite', deviceId, '--yes', ...args)).toMatchObject({ code: 'invalid_argument' })
    }
    expect(fn).not.toHaveBeenCalled()
  })

  it('checks local identity, consent, token shape and service availability before claiming', async () => {
    const fn = replies()
    expect(await cli(...entry, '--allow', '*')).toMatchObject({ code: 'permission_denied' })
    expect(await cli(...entry, '--run-as', 'root', '--yes')).toMatchObject({ code: 'permission_denied' })
    expect(await cli(...entry, '--sk', 'other')).toMatchObject({ ok: false })
    stdin(token + '\nmore')
    expect(await cli(...entry)).toMatchObject({ code: 'invalid_argument' })
    vi.mocked(preflightJoinedDaemon).mockRejectedValueOnce(new CliError('unavailable'))
    expect(await cli(...entry)).toMatchObject({ ok: false })
    expect(fn).not.toHaveBeenCalled()
    expect(installJoinedDaemon).not.toHaveBeenCalled()
  })

  it('redeems once without a personal key and only reports online after daemon readiness', async () => {
    const access = { runAs: 'user', shell: { allow: ['git'] } }
    const fn = replies({ ...received, access })
    expect(await cli(...entry, '--allow', 'git')).toEqual({ ok: true })
    const [url, init] = fn.mock.calls[0]!
    expect(url).toBe(baseUrl + '/~device/pair/poll')
    expect(new Headers(init?.headers).has('authorization')).toBe(false)
    expect(JSON.parse(String(init?.body))).toEqual({ deviceCode: token })
    expect(devicePairing(baseUrl, deviceId)?.access).toEqual(access)
    expect(installJoinedDaemon).toHaveBeenCalledWith({ deviceId, baseUrl, sk, expose: access })
    expect(runDeviceConnection).not.toHaveBeenCalled()
    expect(output(process.stdout)).toContain('Online')
    expect(output(process.stdout)).not.toContain(token)
  })

  it('does not register grants for a different user, scope, device or duration', async () => {
    for (const delta of [{ deviceId: 'other' }, { access: { runAs: 'root', shell: { allow: ['*'] } } }, { expiresAt: new Date(Date.now() + 60000).toISOString() }]) {
      stdin(token)
      replies({ ...received, ...delta })
      expect(await cli(...entry)).toMatchObject({ code: 'conflict' })
    }
    expect(installJoinedDaemon).not.toHaveBeenCalled()
    expect(devicePairing(baseUrl, deviceId)).toBeUndefined()
  })

  it('preserves the gateway-approved literal ID including a trailing dash', async () => {
    const id = 'box-'
    replies({ ...received, deviceId: id })
    expect(await cli(...entry, '--device-id', id)).toEqual({ ok: true })
    expect(devicePairing(baseUrl, id)?.keyId).toBe(keyId)
    expect(devicePairing(baseUrl, 'box')).toBeUndefined()
  })

  it('checks a saved pairing with its own identity before reuse and keeps it after a 403', async () => {
    const fn = replies(received, new Response(null, { status: 403 }))
    expect(await cli(...entry)).toEqual({ ok: true })
    expect(await cli(...joinArgs)).toMatchObject({ ok: false })
    expect(fn).toHaveBeenCalledTimes(2)
    expect(new Headers(fn.mock.calls[1]![1]?.headers).get('authorization')).toBe('Bearer ' + sk)
    expect(installJoinedDaemon).toHaveBeenCalledTimes(1)
    expect(devicePairing(baseUrl, deviceId)?.keyId).toEqual(keyId)
  })

  it('keeps temporary sessions in the foreground and never installs a daemon', async () => {
    const expiresAt = new Date(Date.now() + 60000).toISOString()
    replies({ ...received, expiresAt })
    expect(await cli(...entry, '--ttl', '60')).toEqual({ ok: true })
    expect(preflightJoinedDaemon).not.toHaveBeenCalled()
    expect(installJoinedDaemon).not.toHaveBeenCalled()
    expect(runDeviceConnection).toHaveBeenCalledWith(expect.objectContaining({ pairingExpiresAt: expiresAt, sk }))
  })

  it('recovers from a failed daemon start without consuming another invitation', async () => {
    const fn = replies(received, { ok: true })
    vi.mocked(installJoinedDaemon).mockResolvedValueOnce({ ...ready, connection: 'connecting' })
    expect(await cli(...entry)).toMatchObject({ ok: false })
    expect(output(process.stdout)).not.toContain('Online')
    expect(output(process.stderr)).toContain('Pairing saved')
    expect(await cli(...joinArgs)).toEqual({ ok: true })
    expect(fn).toHaveBeenCalledTimes(2)
    expect(fn.mock.calls[1]![0]).toBe(baseUrl + '/~help')
    expect(installJoinedDaemon).toHaveBeenCalledTimes(2)
  })

  it.each(['consumed', 'denied', 'expired'])('fails closed for a %s invitation', async (status) => {
    const fn = replies({ status })
    expect(await cli(...entry, '--json')).toMatchObject({ ok: false })
    expect(fn).toHaveBeenCalledTimes(1)
    expect(output(process.stdout)).not.toContain(token)
    expect(installJoinedDaemon).not.toHaveBeenCalled()
  })
})
