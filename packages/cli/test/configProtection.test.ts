import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { assertSafeExposureRoot, SYSTEM_DAEMON_DIR, SYSTEM_DAEMON_UNIT } from '../src/config'
import { checkedPairingAccess, effectivePairingUser } from '../src/pairingCredentials'
import { listProjectGrants, saveProjectGrant } from '../src/project/grants'
import { loadWorkspace, saveWorkspace } from '../src/workspace/store'
import { buildExpose } from '../src/commands/connect'

// Simulate a Linux installation redirected through symlinks into the fixture.
// Never create, modify or open any real system service file.
const aliases = vi.hoisted(() => new Map<string, string>())
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    realpathSync(path: string) {
      return fs.realpathSync(aliases.get(path) ?? path)
    },
  }
})

const target = { baseUrl: 'https://gateway.example', sk: 'tbk_local_fixture' }
const tool = { kind: 'tool', path: 'work/issues', uri: 'tool://issues' } as const
const share = (root: string) => saveProjectGrant(target.baseUrl, 'mac', {
  name: 'bridge', root, keyId: randomUUID(), editable: false, commands: [],
}, async () => {})

let temp: string
let root: string

beforeEach(() => {
  temp = realpathSync(mkdtempSync(join(tmpdir(), 'tb-protect-')))
  root = join(temp, 'checkout')
  mkdirSync(root)
  vi.stubEnv('XDG_CONFIG_HOME', join(temp, 'config'))
})

afterEach(() => {
  aliases.clear()
  vi.unstubAllEnvs()
  rmSync(temp, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('system daemon exposure boundaries', () => {
  it('protects the precise Linux paths even before install, leaving siblings available', () => {
    for (const path of [
      '/var/lib/tool-bridge', '/var/lib/tool-bridge/daemon', '/var/lib/tool-bridge/daemon/private',
      '/etc/systemd/system', '/etc/systemd/system/tool-bridge-device.service',
    ]) {
      expect(() => assertSafeExposureRoot(path)).toThrow(/overlap/)
    }
    for (const path of ['/var/lib/tool-bridge/daemon-old', '/etc/systemd/system/other.service.d']) {
      expect(() => assertSafeExposureRoot(path)).not.toThrow()
    }
  })

  it.each([
    [SYSTEM_DAEMON_DIR, 'daemon'],
    [join(SYSTEM_DAEMON_DIR, 'device.json'), 'renamed.json'],
    [SYSTEM_DAEMON_UNIT, 'unit'],
  ])('rejects %s in paired FS, project grants and workspaces, including existing records', async (systemPath, name) => {
    const destination = join(root, name)
    if (systemPath === SYSTEM_DAEMON_DIR) mkdirSync(destination)
    else writeFileSync(destination, '')
    const access = { runAs: effectivePairingUser(), fs: { roots: [root], readOnly: true } }
    expect(checkedPairingAccess(access)).toEqual(access)
    await share(root)
    saveWorkspace(target, [tool], root)
    aliases.set(systemPath, destination)
    expect(() => buildExpose({ fs: [join(temp, 'other'), root], fsReadonly: true })).toThrow(/overlap/)
    expect(() => checkedPairingAccess(access)).toThrow(/overlap/)
    expect(listProjectGrants(target.baseUrl, 'mac')).toEqual([])
    await expect(share(root)).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(() => loadWorkspace(target, root)).toThrow(/overlap/)
    expect(() => saveWorkspace(target, [tool], root)).toThrow(/overlap/)
  })

  it('protects aliased parents and descendants of additional daemon paths without replacing defaults', () => {
    const alias = join(temp, 'link')
    symlinkSync(root, alias, 'dir')
    const paths = { config: join(alias, 'daemon', 'device.json'), unit: join(temp, 'units', 'device.service') }
    for (const path of [root, join(root, 'daemon', 'files'), dirname(paths.unit), SYSTEM_DAEMON_DIR]) {
      expect(() => assertSafeExposureRoot(path, paths)).toThrow(/overlap/)
    }
    expect(() => assertSafeExposureRoot(join(root, 'daemon-old'), paths)).not.toThrow()
  })
})
