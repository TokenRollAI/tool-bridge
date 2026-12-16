import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listProjectGrants, requireProjectGrant, revokeProjectGrant, saveProjectGrant } from '../src/project/grants'
import { storePairing } from '../src/pairingCredentials'
import { configDir } from '../src/config'
import { runCli } from './cliHarness'

const origin = 'https://tb.example'
const device = 'build-01'
const keyId = randomUUID()
let temp: string
let root: string
const previousExit = process.exitCode

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'tb-project-grants-'))
  root = join(temp, 'Bridge')
  mkdirSync(root)
  vi.stubEnv('XDG_CONFIG_HOME', join(temp, 'config'))
  vi.stubEnv('TB_BASE_URL', origin)
  vi.stubEnv('TB_SK', 'tbk_not_for_storage')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = previousExit
  rmSync(temp, { recursive: true, force: true })
})

function request() {
  return { root, name: 'bridge', keyId, editable: false, commands: [] }
}

async function cli(...args: string[]) {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  process.exitCode = 0
  try {
    await runCli(args)
    const output = stdout.mock.calls.map(c => String(c[0])).join('')
    expect(stderr).not.toHaveBeenCalled()
    expect(output).not.toContain('tbk_')
    return { data: JSON.parse(output), status: process.exitCode }
  } finally {
    stdout.mockRestore()
    stderr.mockRestore()
  }
}

describe('tb share', () => {
  it('rejects a shell pairing for new projects but still lets users inspect and revoke older shares', async () => {
    const args = ['share', root, '--device-id', device, '--to', keyId, '--json', '--yes']
    expect((await cli(...args)).status).toBe(0)
    storePairing({
      origin, deviceId: device, keyId: randomUUID(), secret: 'tbk_device',
      access: { runAs: 'user', shell: { allow: ['git'] } },
    })
    const result = await cli(...args, '--name', 'different')
    expect(result.data).toMatchObject({ code: 'permission_denied', error: expect.stringContaining('separate project device') })
    const shares = await cli('share', 'list', '--device-id', device, '--json')
    expect(shares.data.items).toMatchObject([{ name: 'bridge', status: 'unavailable' }])
    expect((await cli('share', 'revoke', 'bridge', '--device-id', device, '--to', keyId, '--json')).status).toBe(0)
    expect(listProjectGrants(origin, device, true)).toEqual([])
    storePairing({ origin, deviceId: 'projects', keyId: randomUUID(), secret: 'tbk_project' })
    expect((await cli('share', root, '--device-id', 'projects', '--to', keyId, '--json', '--yes')).status).toBe(0)
  })

  it('requires first approval, preserves binding on repeat, and rotates on scope changes', async () => {
    const args = ['share', root, '--device-id', device, '--to', keyId]
    const initial = await cli(...args, '--json')
    expect(initial.status).toBe(1)
    expect(initial.data.error).toContain('--yes')
    expect(listProjectGrants(origin, device)).toEqual([])
    const result = await cli(...args, '--json', '--yes')
    expect(result.status).toBe(0)
    expect(result.data.hint).toContain('tb workspace bind device://build-01/projects/bridge')
    expect(result.data.hint.indexOf('tb workspace bind')).toBeLessThan(result.data.hint.indexOf('tb project open'))
    expect(result.data.hint).toContain('tb project open device/build-01/projects/bridge')
    const first = result.data.grant
    expect(first).toMatchObject({ name: 'bridge', deviceId: device, keyId, origin, editable: false, commands: [] })
    expect(first).not.toHaveProperty('expiresAt')
    expect((await cli('--json', ...args)).data.grant.binding).toBe(first.binding)
    const flags = ['--git-diff', '--node-test', '--edit', '--json']
    const denied = await cli(...args, ...flags)
    expect(denied.data.error).toMatch(/Tests run project code/)
    expect(requireProjectGrant(origin, device, 'bridge', keyId)).toEqual(first)
    const wider = (await cli(...args, ...flags, '--yes')).data.grant
    expect(wider.binding).not.toBe(first.binding)
    expect(wider.commands).toEqual(['git diff --stat', 'node --test'])
    expect(wider.editable).toBe(true)
    const reduced = (await cli(...args, '--json')).data.grant
    expect(reduced.binding).not.toBe(wider.binding)
    expect(reduced).toMatchObject({ editable: false, commands: [] })
    const dir = join(configDir(), 'projects')
    const file = join(dir, readdirSync(dir)[0]!)
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(statSync(dir).mode & 0o777).toBe(0o700)
    }
    expect(readFileSync(file, 'utf8')).not.toContain('tbk_')
    expect((await cli('share', '--json', 'list', '--device-id', device)).data.items)
      .toEqual([{ ...reduced, status: 'active' }])
    expect((await cli('share', 'revoke', 'bridge', '--device-id', device, '--to', keyId, '--json')).status).toBe(0)
    expect(() => requireProjectGrant(origin, device, 'bridge', keyId)).toThrow(/No active/)
    expect(statSync(root).isDirectory()).toBe(true)
  })

  it('isolates origin, device and recipient; rejects a name collision and preserves other recipients on revoke', async () => {
    const other = randomUUID()
    const approve = vi.fn(async () => {})
    await saveProjectGrant(origin + '/', device, request(), approve)
    await saveProjectGrant(origin, device, { ...request(), keyId: other }, approve)
    expect(approve).toHaveBeenCalledTimes(2)
    expect(listProjectGrants('https://different.example', device)).toHaveLength(0)
    expect(listProjectGrants(origin, 'different')).toHaveLength(0)
    expect(() => requireProjectGrant(origin, device, 'bridge', randomUUID())).toThrow(/No active/)
    const second = join(temp, 'Other')
    mkdirSync(second)
    await expect(saveProjectGrant(origin, device, { ...request(), root: second }, approve)).rejects.toMatchObject({ code: 'conflict' })
    revokeProjectGrant(origin, device, 'bridge', keyId)
    expect(requireProjectGrant(origin, device, 'bridge', other).keyId).toBe(other)
  })

  it('invalidates revoked or replaced grants during a pending confirmation', async () => {
    await saveProjectGrant(origin, device, request(), async () => {})
    await expect(saveProjectGrant(origin, device, { ...request(), editable: true }, async () => {
      revokeProjectGrant(origin, device, 'bridge', keyId)
    })).rejects.toMatchObject({ code: 'conflict' })
    expect(listProjectGrants(origin, device)).toEqual([])
    await expect(saveProjectGrant(origin, device, request(), async () => {
      renameSync(root, root + '-old')
      mkdirSync(root)
    })).rejects.toMatchObject({ code: 'conflict' })
    expect(listProjectGrants(origin, device)).toEqual([])
  })

  it('ignores replaced directories without disabling other roots or exposing paths in runtime errors', async () => {
    const second = join(temp, 'second')
    mkdirSync(second)
    await saveProjectGrant(origin, device, request(), async () => {})
    await saveProjectGrant(origin, device, { ...request(), root: second, name: 'other' }, async () => {})
    renameSync(root, root + '-old')
    mkdirSync(root)
    expect(listProjectGrants(origin, device).map(g => g.name)).toEqual(['other'])
    expect(() => requireProjectGrant(origin, device, 'bridge', keyId)).toThrow(/^No active project grant for this key$/)
    const result = await cli('share', 'list', '--device-id', device, '--json')
    expect(result.data.items.map((i: { status: string }) => i.status)).toEqual(['unavailable', 'active'])
    revokeProjectGrant(origin, device, 'bridge', keyId)
    expect(listProjectGrants(origin, device, true)).toHaveLength(1)
  })

  it('never replaces an existing permanent grant with --ttl, even with --yes', async () => {
    const args = ['share', root, '--device-id', device, '--to', keyId, '--json', '--yes']
    const original = (await cli(...args, '--edit')).data.grant
    const denied = await cli(...args, '--ttl', '60')
    expect(denied.status).toBe(1)
    expect(denied.data.code).toBe('conflict')
    expect(denied.data.error).toMatch(/Revoke it first or use a different key ID/)
    expect(requireProjectGrant(origin, device, 'bridge', keyId)).toEqual(original)
    revokeProjectGrant(origin, device, 'bridge', keyId)
    const fresh = (await cli(...args, '--ttl', '60')).data.grant
    expect(fresh.binding).not.toBe(original.binding)
    expect(fresh.expiresAt).toBeDefined()
    expect(requireProjectGrant(origin, device, 'bridge', keyId)).toEqual(fresh)
  })

  it('requires approval to extend a deadline or make a temporary share permanent', async () => {
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    const args = ['share', root, '--device-id', device, '--to', keyId, '--json']
    const first = (await cli(...args, '--ttl', '5', '--yes')).data.grant
    expect(first.expiresAt).toBe(new Date(now + 5000).toISOString())
    expect((await cli(...args, '--ttl', '6')).status).toBe(1)
    expect((await cli(...args)).status).toBe(1)
    vi.spyOn(Date, 'now').mockReturnValue(now + 5000)
    expect(listProjectGrants(origin, device)).toHaveLength(0)
    expect(() => requireProjectGrant(origin, device, 'bridge', keyId)).toThrow(/No active/)
    expect((await cli(...args, '--ttl', '5', '--yes')).data.grant.binding).not.toBe(first.binding)
  })

  it('never shares the local approval store or the CLI credentials', async () => {
    const approve = async () => {}
    mkdirSync(configDir(), { recursive: true })
    for (const path of [temp, configDir()]) {
      await expect(saveProjectGrant(origin, device, { ...request(), root: path }, approve))
        .rejects.toMatchObject({ code: 'invalid_argument' })
    }
    expect(listProjectGrants(origin, device)).toEqual([])
  })

  it('rejects invalid inputs and unsafe storage without persistence or leaking secrets', async () => {
    const args = ['share', root, '--device-id', device, '--yes', '--json']
    expect((await cli(...args, '--to', 'tbk_no_secret_in_argv')).status).toBe(1)
    for (const flags of [['--name', '../other'], ['--ttl', '0'], ['--base-url', 'http://tb.example'], ['--temporary']]) {
      expect((await cli(...args, '--to', keyId, ...flags)).status).toBe(1)
    }
    expect(listProjectGrants(origin, device)).toHaveLength(0)
    await saveProjectGrant(origin, device, request(), async () => {})
    const dir = join(configDir(), 'projects')
    writeFileSync(join(dir, readdirSync(dir)[0]!), 'bad private data')
    expect(() => requireProjectGrant(origin, device, 'bridge', keyId)).toThrow(/^Cannot read project grants$/)
  })
})
