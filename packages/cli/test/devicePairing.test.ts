import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setTimeout as sleep } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { devicePairing, storePairing } from '../src/pairingCredentials'
import { configDir, readConfig, writeConfig } from '../src/config'
import { createProjectRuntime } from '../src/project/runtime'
import { requireProjectGrant } from '../src/project/grants'
import { runDeviceConnection } from '../src/deviceRuntime'
import { prepareConnect } from '../src/commands/connect'
import { resetFetch, setFetch } from '../src/http'
import { runMain } from '../src/main'

vi.mock('node:timers/promises', async (importOriginal) => {
  const timers = await importOriginal<typeof import('node:timers/promises')>()
  return { ...timers, setTimeout: vi.fn(async () => {}) }
})
vi.mock('../src/deviceRuntime', () => ({ runDeviceConnection: vi.fn(async () => {}) }))

const origin = 'https://bridge.example'
const deviceId = 'mac'
const deviceCode = 'x'.repeat(43)
const userCode = 'M7KF-W2QP'
const keyId = randomUUID()
const secret = 'tbk_local_device'
const personal = 'tbk_personal_admin'
const previousExitCode = process.exitCode
const saved = { origin, deviceId, secret, keyId }
const issued = { status: 'issued', deviceId, keyId, secret }
const connect = ['connect', origin, '--device-id', deviceId]
let home: string

function start() {
  return { userCode, deviceCode, intervalSeconds: 3, expiresAt: new Date(Date.now() + 300_000).toISOString() }
}

function review(status = 'pending') {
  return { deviceId, status, requestId: randomUUID(), expiresAt: start().expiresAt }
}

function replies(...bodies: unknown[]) {
  const fetcher = vi.fn<typeof fetch>(async () => {
    const response = bodies.shift()
    if (response instanceof Error) throw response
    return response instanceof Response ? response : Response.json(response)
  })
  setFetch(fetcher)
  return fetcher
}

function invoke(...args: string[]) {
  process.exitCode = 0
  return runMain([...args, '--json'], { from: 'user' })
}

function output(stream = process.stdout) {
  return vi.mocked(stream.write).mock.calls.map(args => String(args[0])).join('')
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb-pair-'))
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'config'))
  vi.stubEnv('TB_SK', undefined)
  vi.stubEnv('TB_BASE_URL', undefined)
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  vi.mocked(runDeviceConnection).mockClear()
  vi.mocked(sleep).mockClear()
  replies()
})

afterEach(() => {
  try {
    const logs = output() + output(process.stderr)
    for (const value of [deviceCode, secret, personal]) expect(logs).not.toContain(value)
  } finally {
    process.exitCode = previousExitCode
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    resetFetch()
    rmSync(home, { recursive: true, force: true })
  }
})

describe('paired connections', () => {
  it('pairs an unconfigured device, waits as directed, and reconnects without a personal profile or implicit shell', async () => {
    const fetcher = replies(start(), { status: 'pending', intervalSeconds: 7 }, issued)
    expect(await invoke(...connect)).toEqual({ ok: true })
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['start', 'poll', 'poll'].map(op => origin + '/~device/pair/' + op))
    expect(vi.mocked(sleep).mock.calls.map(([delay]) => delay)).toEqual([3000, 7000])
    for (const [, opts] of fetcher.mock.calls) expect(new Headers(opts?.headers).has('authorization')).toBe(false)
    expect(output(process.stderr)).toContain('tb device approve ' + userCode)
    expect(output(process.stderr).split('\n')).toContain('Dashboard: ' + origin + '/ui/manage/devices?connect=1')
    expect(output()).toContain('"event": "paired"')
    expect(devicePairing(origin, deviceId)).toEqual(saved)
    expect(readConfig()).toEqual({ profiles: {} })
    const dir = join(configDir(), 'pairings')
    const file = join(dir, 'devices.json')
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      expect(statSync(file).mode & 0o777).toBe(0o600)
    }
    const text = readFileSync(file, 'utf8')
    expect(text).not.toContain(userCode)
    expect(text).not.toContain(deviceCode)
    expect(await invoke('connect', '--device-id', deviceId)).toEqual({ ok: true })
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(runDeviceConnection).toHaveBeenCalledTimes(2)
    for (const [opts] of vi.mocked(runDeviceConnection).mock.calls) {
      expect(opts).toMatchObject({ sk: secret, deviceId, baseUrl: origin })
      expect(opts.expose).toEqual({})
    }
    expect(prepareConnect({ deviceId, projects: true })).toMatchObject({ projects: true, sk: secret, expose: {} })
    expect(() => prepareConnect({ deviceId, allow: ['git'] })).toThrow(/pairing/)
  })

  it('never sends a login profile to a new origin and preserves it when pairing', async () => {
    const profile = { current: 'admin', profiles: { admin: { sk: personal, baseUrl: 'https://private.example' } } }
    writeConfig(profile)
    const fetcher = replies(start(), issued)
    expect(await invoke(...connect)).toEqual({ ok: true })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(readConfig()).toEqual(profile)
    expect(await invoke('device', 'approve', userCode, '--base-url', origin, '--yes')).toMatchObject({ code: 'permission_denied' })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(prepareConnect({ baseUrl: origin, deviceId }).sk).toBe(secret)
  })

  it('prefers the unique device registration over a personal login and includes the origin in both share hints', async () => {
    const personalOrigin = 'https://personal.example'
    writeConfig({ current: 'admin', profiles: { admin: { sk: personal, baseUrl: personalOrigin } } })
    storePairing(saved)
    const dir = join(home, 'repo')
    mkdirSync(dir)
    expect(await invoke('share', dir, '--device-id', deviceId, '--to', randomUUID(), '--yes')).toEqual({ ok: true })
    const { grant, hint } = JSON.parse(output())
    expect(grant.origin).toBe(origin)
    expect(grant.pairingKeyId).toBe(saved.keyId)
    for (const line of hint.split('\n')) expect(line).toContain(`--base-url '${origin}'`)
    expect(prepareConnect({ deviceId, projects: true })).toMatchObject({ baseUrl: origin, sk: secret, expose: {} })
    expect(prepareConnect({ deviceId })).toMatchObject({ baseUrl: origin, sk: secret, expose: {} })
    storePairing({ ...saved, keyId: randomUUID(), origin: 'https://another.example' })
    expect(() => prepareConnect({ deviceId, projects: true })).toThrow(/Multiple/)
    expect((await invoke('share', 'list', '--device-id', deviceId)).ok).toBe(false)
    vi.stubEnv('TB_BASE_URL', origin)
    expect(prepareConnect({ deviceId, projects: true }).baseUrl).toBe(origin)
    expect(prepareConnect({ deviceId, projects: true, baseUrl: personalOrigin }).baseUrl).toBe(personalOrigin)
  })

  it('restricts an unqualified environment key to its current profile gateway', async () => {
    writeConfig({ current: 'admin', profiles: { admin: { sk: personal, baseUrl: 'https://private.example' } } })
    vi.stubEnv('TB_SK', personal)
    const fetcher = replies(start(), issued)
    const path = 'device/mac/projects/bridge'
    for (const args of [
      connect,
      ['device', 'approve', userCode, '--base-url', origin, '--yes'],
      ['project', 'info', path, '--base-url', origin],
      ['project', 'open', path, '--base-url', origin, '--check'],
    ]) expect(await invoke(...args)).toMatchObject({ code: 'permission_denied' })
    expect(fetcher).not.toHaveBeenCalled()
    expect(runDeviceConnection).not.toHaveBeenCalled()
    expect(prepareConnect({ deviceId, baseUrl: origin, sk: 'dedicated' }).sk).toBe('dedicated')
    expect(await invoke(...connect, '--pair')).toEqual({ ok: true })
    expect(fetcher).toHaveBeenCalledTimes(2)
    for (const [, opts] of fetcher.mock.calls) expect(new Headers(opts?.headers).has('authorization')).toBe(false)
  })

  it('preserves standalone TB_SK automation without a profile', async () => {
    vi.stubEnv('TB_SK', personal)
    expect(prepareConnect({ deviceId, url: origin }).sk).toBe(personal)
    const fetcher = replies(review())
    expect(await invoke('device', 'inspect', userCode, '--base-url', origin)).toEqual({ ok: true })
    expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get('authorization')).toBe('Bearer ' + personal)
  })

  it('refuses a mismatched explicit project key before installing a daemon or opening a connection', async () => {
    const fetcher = replies()
    expect(await invoke(...connect, '--pair', '--projects')).toMatchObject({ code: 'invalid_argument' })
    expect(output()).toContain('Pair without --projects')
    storePairing(saved)
    expect(() => prepareConnect({ deviceId, projects: true, sk: personal })).toThrow(/saved pairing/)
    expect(await invoke('daemon', 'install', '--device-id', deviceId, '--sk', personal, '--projects'))
      .toMatchObject({ code: 'permission_denied' })
    expect(await invoke(...connect, '--sk', personal, '--projects')).toMatchObject({ code: 'permission_denied' })
    expect(runDeviceConnection).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('uses a paired identity even with ambient credentials, and never downgrades it to a short lease', async () => {
    vi.stubEnv('TB_SK', personal)
    const fetcher = replies(start(), issued)
    expect(await invoke(...connect, '--pair')).toEqual({ ok: true })
    expect((await invoke(...connect, '--ttl', '90')).ok).toBe(false)
    expect(await invoke(...connect)).toEqual({ ok: true })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(prepareConnect({ deviceId, baseUrl: origin }).sk).toBe(secret)
    expect(devicePairing(origin, deviceId)).toEqual(saved)
  })

  it('stops at expiry, then requires explicit re-pairing', async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString()
    const fetcher = replies(start(), { ...issued, expiresAt }, start(), { ...issued, keyId: randomUUID() })
    expect(await invoke(...connect, '--ttl', '60')).toEqual({ ok: true })
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]!.body))).toEqual({ deviceId, ttlSeconds: 60 })
    expect((await invoke('daemon', 'install', '--device-id', deviceId, '--projects')).ok).toBe(false)
    expect(output()).toContain('Temporary pairings')
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(expiresAt) + 1)
    expect(await invoke(...connect)).toMatchObject({ code: 'permission_denied' })
    expect(await invoke(...connect, '--pair')).toEqual({ ok: true })
    expect(fetcher).toHaveBeenCalledTimes(4)
    expect(devicePairing(origin, deviceId)?.keyId).not.toBe(keyId)
  })

  it('keeps a valid registration on 403 and requires fresh project approval after replacing a revoked key', async () => {
    storePairing(saved)
    const dir = join(home, 'repo')
    mkdirSync(dir)
    const recipient = randomUUID()
    const grant = ['share', dir, '--device-id', deviceId, '--to', recipient]
    expect(await invoke(...grant, '--yes')).toEqual({ ok: true })
    const old = requireProjectGrant(origin, deviceId, 'repo', recipient)
    expect(old.pairingKeyId).toBe(keyId)
    expect(() => createProjectRuntime(origin, deviceId, personal)).toThrow(/pairing/)
    const runtime = createProjectRuntime(origin, deviceId, secret)
    const next = { ...issued, keyId: randomUUID(), secret: 'next_registration' }
    const fetcher = replies(new Response('', { status: 403 }), new Response('', { status: 401 }), start(), next)
    expect(await invoke(...connect, '--pair')).toMatchObject({ code: 'conflict' })
    expect(devicePairing(origin, deviceId)).toEqual(saved)
    expect(await invoke(...connect, '--pair')).toEqual({ ok: true })
    expect(fetcher).toHaveBeenCalledTimes(4)
    expect(() => requireProjectGrant(origin, deviceId, 'repo', recipient)).toThrow(/No active/)
    expect(await invoke(...grant)).toMatchObject({ code: 'permission_denied' })
    expect(await invoke(...grant, '--yes')).toEqual({ ok: true })
    expect(requireProjectGrant(origin, deviceId, 'repo', recipient).binding).not.toBe(old.binding)
    await expect(runtime.invoke('projects/repo', 'info', {
      arguments: {},
      context: { caller: { keyId: recipient, owner: 'user:u' }, expiresAt: start().expiresAt, traceId: 'test', createdAt: new Date().toISOString() },
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('refuses an ambiguous gateway, unsafe permissions and concurrent replacement', async () => {
    storePairing(saved)
    expect(() => storePairing({ ...saved, keyId: randomUUID() })).toThrow(/changed/)
    storePairing({ ...saved, origin: 'https://other.example' })
    expect(() => prepareConnect({ deviceId })).toThrow(/Multiple/)
    if (process.platform !== 'win32') {
      chmodSync(join(configDir(), 'pairings/devices.json'), 0o644)
      expect(() => prepareConnect({ deviceId, baseUrl: origin })).toThrow(/private/)
    }
  })

  it('pairs a foreground root shell only on explicit approval, then requires the same options and effective role', async () => {
    vi.stubEnv('TB_SK', personal)
    const uid = vi.spyOn(process, 'geteuid').mockReturnValue(0)
    const access = { runAs: 'root', shell: { allow: ['*'] } }
    const fetcher = replies(start(), { ...issued, access })
    expect(await runMain([...connect, '--pair', '--allow', '*'], { from: 'user' })).toEqual({ ok: true })
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({ deviceId, access })
    for (const [, opts] of fetcher.mock.calls) expect(new Headers(opts?.headers).has('authorization')).toBe(false)
    expect(output(process.stderr)).toContain('root (UID 0)')
    expect(output(process.stderr)).toContain('ANY shell command')
    expect(output(process.stderr)).toContain('approved options (--allow)')
    expect(output(process.stderr)).not.toContain('tb daemon install')
    expect(devicePairing(origin, deviceId)).toEqual({ ...saved, access })
    expect(runDeviceConnection).toHaveBeenCalledWith(expect.objectContaining({ sk: secret, expose: access }))
    expect(prepareConnect({ deviceId }).expose).toEqual({})
    expect(prepareConnect({ deviceId, allow: '*' }).expose).toEqual(access)
    expect(() => prepareConnect({ deviceId, allow: 'git' })).toThrow(/saved pairing/)
    expect(() => prepareConnect({ deviceId, projects: true })).toThrow(/saved pairing/)
    uid.mockReturnValue(501)
    expect(() => prepareConnect({ deviceId, allow: '*' })).toThrow(/saved pairing/)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('keeps filesystem-only access separate from shell and resolves actual directories before requesting approval', async () => {
    vi.spyOn(process, 'geteuid').mockReturnValue(501)
    const root = join(home, 'project files')
    const alias = join(home, 'alias')
    mkdirSync(root)
    symlinkSync(root, alias, 'dir')
    const access = { runAs: 'user', fs: { roots: [realpathSync(root)], readOnly: true } }
    const fetcher = replies(start(), { ...issued, access })
    expect(await runMain([...connect, '--pair', '--fs', alias, '--fs-readonly'], { from: 'user' })).toEqual({ ok: true })
    expect(output(process.stderr)).toContain('approved options (--fs, --fs-readonly)')
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({ deviceId, access })
    expect(runDeviceConnection).toHaveBeenCalledWith(expect.objectContaining({ sk: secret, expose: access }))
    expect(prepareConnect({ deviceId, fs: root, fsReadonly: true }).expose).toEqual(access)
    for (const args of [{ fs: root }, { fs: root, fsReadonly: true, allow: 'git' }, { allow: '*' }]) {
      expect(() => prepareConnect({ deviceId, ...args })).toThrow(/saved pairing/)
    }
    rmSync(alias)
    symlinkSync(configDir(), alias, 'dir')
    expect(() => prepareConnect({ deviceId, fs: alias, fsReadonly: true })).toThrow(/overlap/)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('pairs temporary shell and directory access together and refuses to persist it as a daemon', async () => {
    vi.spyOn(process, 'geteuid').mockReturnValue(501)
    const root = join(home, 'src')
    mkdirSync(root)
    const access = { runAs: 'user', shell: { allow: ['git', 'rg'] }, fs: { roots: [realpathSync(root)], readOnly: false } }
    const expiresAt = new Date(Date.now() + 60_000).toISOString()
    const fetcher = replies(start(), { ...issued, access, expiresAt })
    const flags = ['--allow', 'git', '--allow', 'rg', '--fs', root]
    expect(await invoke(...connect, '--ttl', '60', ...flags)).toEqual({ ok: true })
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({ deviceId, ttlSeconds: 60, access })
    expect(runDeviceConnection).toHaveBeenCalledWith(expect.objectContaining({ pairingExpiresAt: expiresAt, expose: access }))
    expect((await invoke('daemon', 'install', '--device-id', deviceId, ...flags)).ok).toBe(false)
    expect(output()).toContain('Temporary pairings')
  })

  it('never accepts a missing, different or unrequested access receipt', async () => {
    vi.spyOn(process, 'geteuid').mockReturnValue(501)
    const access = { runAs: 'user', shell: { allow: ['git'] } }
    const fetched = replies(start(), issued, start(), { ...issued, access: { ...access, runAs: 'root' } },
      start(), { ...issued, access: { ...access, shell: { allow: ['*'] } } }, start(), { ...issued, access })
    for (let i = 0; i < 3; i++) {
      expect(await invoke(...connect, '--pair', '--allow', 'git')).toMatchObject({ code: 'conflict' })
    }
    expect(await invoke(...connect, '--pair')).toMatchObject({ code: 'conflict' })
    expect(fetched).toHaveBeenCalledTimes(8)
    expect(devicePairing(origin, deviceId)).toBeUndefined()
    expect(runDeviceConnection).not.toHaveBeenCalled()
  })

  it('refuses to expose the pairing store even before it exists under an aliased config path', async () => {
    const shared = join(home, 'shares')
    const alias = join(home, 'config-link')
    mkdirSync(shared)
    symlinkSync(shared, alias, 'dir')
    vi.stubEnv('XDG_CONFIG_HOME', join(alias, 'future'))
    const fetcher = replies()
    expect(await invoke(...connect, '--pair', '--fs', shared)).toMatchObject({ code: 'permission_denied' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('fails closed on mixed legacy exposures, invalid origins, private keys and out-of-range TTLs', async () => {
    const fetcher = replies()
    for (const options of [
      ['--sk', 'x'], ['--allow', 'git', '--allow', '*'], ['--allow', 'git', '--projects'], ['--allow', 'git --help'],
      ['--fs', home], ['--fs', '.'], ['--fs', '/'], ['--fs', join(home, 'missing')], ['--fs-readonly'],
      ['--path', 'other'], ['--shell-session-path', 'jobs'], ['--command-profile', 'file'], ['--ttl', '59'], ['--ttl', '86401'],
    ]) expect((await invoke(...connect, '--pair', ...options)).ok).toBe(false)
    expect((await invoke(...connect, '--allow', 'git')).ok).toBe(false)
    for (const url of ['http://bridge.example', 'https://bridge.example/a/..', 'https://u@bridge.example']) {
      expect((await invoke('connect', url, '--pair')).ok).toBe(false)
    }
    expect(fetcher).not.toHaveBeenCalled()
    expect(runDeviceConnection).not.toHaveBeenCalled()
  })

  it.each(['denied', 'expired', 'consumed'])('does not retry a terminal %s response', async (status) => {
    const fetcher = replies(start(), { status })
    expect((await invoke(...connect)).ok).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(devicePairing(origin, deviceId)).toBeUndefined()
    expect(runDeviceConnection).not.toHaveBeenCalled()
  })

  it('slows down when rate limited and stops if collection has an unknown outcome', async () => {
    const fetcher = replies(start(), new Response('busy', { status: 429 }), new Error('lost'))
    expect((await invoke(...connect)).ok).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(vi.mocked(sleep).mock.calls.map(([delay]) => delay)).toEqual([3000, 8000])
    expect(runDeviceConnection).not.toHaveBeenCalled()
    expect(devicePairing(origin, deviceId)).toBeUndefined()
  })

  it('cancels polling and releases signal handlers on Ctrl+C', async () => {
    const before = process.listenerCount('SIGINT')
    const fetcher = replies(start())
    vi.mocked(sleep).mockImplementationOnce(async () => {
      process.emit('SIGINT')
    })
    expect((await invoke(...connect)).ok).toBe(false)
    expect(process.listenerCount('SIGINT')).toBe(before)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(runDeviceConnection).not.toHaveBeenCalled()
  })
})

it('does not persist an implicit personal profile in a root service', () => {
  writeConfig({ current: 'admin', profiles: { admin: { baseUrl: origin, sk: personal } } })
  expect(() => prepareConnect({ url: origin, deviceId, allow: ['git'] }, true)).toThrow(/pair/i)
})

describe('pairing decisions', () => {
  beforeEach(() => {
    vi.stubEnv('TB_BASE_URL', origin)
    vi.stubEnv('TB_SK', personal)
  })

  it('requires the reviewed request ID for automated access approvals and echoes the grant', async () => {
    const access = { runAs: 'root', shell: { allow: ['*'] }, fs: { roots: ['/srv/code'], readOnly: true } }
    const pending = { ...review(), access }
    const fetcher = replies(pending, pending, pending, pending, { ...pending, status: 'approved' })
    const cmd = ['device', 'approve', userCode]
    expect(await invoke(...cmd)).toMatchObject({ code: 'permission_denied' })
    expect(output()).toContain('root (UID 0)')
    expect(output()).toContain('ALL commands')
    expect(output()).toContain('/srv/code')
    expect(await invoke(...cmd, '--yes')).toMatchObject({ code: 'permission_denied' })
    expect(await invoke(...cmd, '--yes', '--request-id', randomUUID())).toMatchObject({ code: 'conflict' })
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(await invoke(...cmd, '--yes', '--request-id', pending.requestId)).toEqual({ ok: true })
    expect(JSON.parse(String(fetcher.mock.calls[4]![1]?.body))).toEqual({ userCode, requestId: pending.requestId, access })
  })

  it.each(['approve', 'deny'])('inspects and pins the exact application before %s, requiring explicit automation consent', async (action) => {
    const pending = review()
    const fetcher = replies(pending, pending, { ...pending, status: action === 'approve' ? 'approved' : 'denied' })
    expect(await invoke('device', action, userCode)).toMatchObject({ code: 'permission_denied' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(output()).toContain('--yes')
    expect(await invoke('device', action, userCode, '--yes')).toEqual({ ok: true })
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(fetcher.mock.calls[2]![0]).toBe(origin + '/~device/pair/' + action)
    expect(JSON.parse(String(fetcher.mock.calls[2]![1]!.body))).toEqual({ userCode, requestId: pending.requestId })
  })

  it('reports the request without leaking private fields and never decides twice', async () => {
    const pending = { ...review('approved'), secret, deviceCode }
    const fetcher = replies(pending, pending)
    expect(await invoke('device', 'inspect', userCode)).toEqual({ ok: true })
    expect(JSON.parse(output())).toMatchObject({ deviceId, status: 'approved' })
    expect(await invoke('device', 'approve', userCode, '--yes')).toMatchObject({ code: 'conflict' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
