import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executable, type Host, hosts, type Options } from '../src/harness/adapter'
import { applyChanges, readFile } from '../src/harness/files'
import { type Action, manage } from '../src/harness/manage'

let home: string
let project: string
let bin: string
const tb = { command: process.execPath, args: [] }
function request(action: Action, host?: Host, opts: Options = {}) {
  return manage(action, host, opts, tb)
}
async function apply(action: Action, host?: Host, options: Options = {}) {
  const plan = await request(action, host, options)
  expect(plan.blocked, JSON.stringify(plan)).toBe(false)
  expect(plan.approval).toMatch(/^[a-f0-9]{64}$/)
  const done = await request(action, host, { ...options, approve: plan.approval })
  expect(done.applied).toBe(true)
  return done
}

beforeEach(() => {
  if (process.platform === 'win32') return
  home = realpathSync(mkdtempSync(join(tmpdir(), 'tb-managed-')))
  project = join(home, 'project')
  mkdirSync(project)
  bin = join(home, 'bin')
  mkdirSync(bin)
  for (const host of hosts) {
    writeFileSync(join(bin, host), '#!/bin/sh\ntouch unexpected\n', { mode: 0o700 })
  }
  vi.stubEnv('HOME', home)
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'config'))
  for (const key of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'PI_CODING_AGENT_DIR']) vi.stubEnv(key, undefined)
  vi.stubEnv('PATH', bin)
  vi.spyOn(process, 'cwd').mockReturnValue(project)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  if (home) rmSync(home, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('managed harness settings', () => {
  it('discovers without spawning, previews without writes and uninstalls even after a host disappears', async () => {
    const listed = await request('ls')
    expect(listed.items.map(item => item.host)).toEqual(hosts)
    expect(listed.items.every(item => item.program?.startsWith(bin))).toBe(true)
    const plan = await request('install', undefined, { all: true })
    expect(plan.items.every(item => item.steps.length === 1 && item.steps[0]?.role === 'activity')).toBe(true)
    expect(JSON.stringify(plan)).not.toContain('--context')
    expect(JSON.stringify(plan)).toContain('--announce')
    expect(existsSync(join(home, 'config'))).toBe(false)
    expect(existsSync(join(home, '.codex'))).toBe(false)
    await apply('install', undefined, { all: true })
    const same = await request('install', undefined, { all: true })
    expect(same).toMatchObject({ files: 0, applied: false, blocked: false })
    expect(same.approval).toBeUndefined()
    rmSync(join(bin, 'codex'))
    expect(executable('codex')).toBeUndefined()
    expect((await request('doctor', 'codex')).items[0]?.program).toBeUndefined()
    await apply('uninstall', undefined, { all: true })
    expect(existsSync(join(home, '.codex/hooks.json'))).toBe(false)
    expect(existsSync(join(home, 'unexpected'))).toBe(false)
    expect((await request('uninstall', undefined, { all: true })).files).toBe(0)
  })

  it('preserves JSONC, unrelated commands, TOML and private contents without copying them into receipts or output', async () => {
    mkdirSync(join(home, '.codex'))
    const hooks = join(home, '.codex/hooks.json')
    const config = join(home, '.codex/config.toml')
    const raw = '{\n// keep me\n"hooks":{"Stop":[{"hooks":[{"type":"command","command":"my-private-command"}]}]},"custom":true}'
    const toml = '# keep this\n[mcp_servers.other]\ncommand = "secret-not-for-logs"\n'
    writeFileSync(hooks, raw)
    writeFileSync(config, toml)
    const opts = { mcp: true, activity: true, project: 'ci' }
    const preview = await request('install', 'codex', opts)
    expect(JSON.stringify(preview)).not.toMatch(/secret-not-for-logs|my-private-command/)
    await apply('install', 'codex', opts)
    expect(readFileSync(hooks, 'utf8')).toContain('my-private-command')
    expect(readFileSync(config, 'utf8')).toContain('secret-not-for-logs')
    const root = join(home, 'config/tool-bridge/harness')
    for (const item of readdirSync(root)) expect(readFileSync(join(root, item), 'utf8')).not.toMatch(/secret-not-for-logs|my-private-command/)
    await apply('uninstall', 'codex')
    expect(readFileSync(hooks, 'utf8')).toBe(raw)
    expect(readFileSync(config, 'utf8')).toBe(toml)
  })

  it('preserves later edits and only restores missing managed entries', async () => {
    await apply('install', 'claude', { activity: true, mcp: true })
    const path = join(home, '.claude/settings.json')
    const config = JSON.parse(readFileSync(path, 'utf8'))
    delete config.hooks.Stop
    config.unrelated = true
    writeFileSync(path, JSON.stringify(config))
    expect((await request('doctor', 'claude')).items[0]?.steps[0]).toMatchObject({ status: 'partial' })
    await apply('repair', 'claude')
    const restored = JSON.parse(readFileSync(path, 'utf8'))
    expect(restored.unrelated).toBe(true)
    expect(restored.hooks.Stop).toHaveLength(1)
    await apply('uninstall', 'claude', { activity: true })
    expect(JSON.parse(readFileSync(path, 'utf8')).unrelated).toBe(true)
    expect(readFileSync(path, 'utf8')).not.toContain('activity record')
    expect(existsSync(join(home, '.claude.json'))).toBe(true)
  })

  it('refuses stale approval after a config, selection, checkout or program change', async () => {
    const files = join(project, '.mcp.json')
    const options = { scope: 'project', mcp: true }
    const { approval } = await request('install', 'claude', options)
    await expect(request('install', 'claude', { ...options, tools: true, approve: approval })).rejects.toMatchObject({ code: 'conflict' })
    renameSync(project, project + '-1')
    mkdirSync(project)
    await expect(request('install', 'claude', { ...options, approve: approval })).rejects.toMatchObject({ code: 'conflict' })
    const next = await request('install', 'claude', options)
    writeFileSync(files, '{"private":"untouched"}')
    await expect(request('install', 'claude', { ...options, approve: next.approval })).rejects.toMatchObject({ code: 'conflict' })
    const all = await request('install', undefined, { all: true })
    rmSync(join(bin, 'pi'))
    await expect(request('install', undefined, { all: true, approve: all.approval })).rejects.toMatchObject({ code: 'conflict' })
    expect(readFileSync(files, 'utf8')).toBe('{"private":"untouched"}')
  })

  it('refuses conflicting and pre-existing entries across the entire batch', async () => {
    const path = join(home, '.claude.json')
    writeFileSync(path, '{"mcpServers":{"tb_workspace":{"command":"someone-else"}}}')
    const preview = await request('install', undefined, { all: true, mcp: true })
    expect(preview.blocked).toBe(true)
    expect(preview.approval).toBeUndefined()
    expect(existsSync(join(home, '.codex/config.toml'))).toBe(false)
    await apply('install', 'pi')
    const own = join(home, '.pi/agent/extensions/tb-activity.js')
    writeFileSync(own, readFileSync(own, 'utf8') + '\n// my changes')
    for (const action of ['repair', 'install', 'uninstall'] as const) {
      expect((await request(action, 'pi')).blocked).toBe(true)
      expect(readFileSync(own, 'utf8')).toContain('my changes')
    }
  })

  it('pins history to the declared project and allows switching only selected features', async () => {
    const opts = { scope: 'project', history: true }
    await expect(request('install', 'codex', opts)).rejects.toMatchObject({ code: 'invalid_argument' })
    writeFileSync(join(project, '.tbconfig'), 'version: 1\nworkspace: demo\n')
    const done = await apply('install', 'codex', opts)
    expect(done.items[0]?.steps[0]?.launch?.args).toEqual(['workspace', 'mcp', '--history', 'demo'])
    const next = await apply('install', 'codex', { ...opts, historyContext: true })
    expect(next.items[0]?.steps[0]?.change).toBe('update')
    await apply('install', 'codex', { announceOnly: true })
    const overlap = await request('install', 'codex', { scope: 'project' })
    expect(overlap.blocked).toBe(true)
    expect((await request('install', 'codex', { mcp: true })).blocked).toBe(true)
    await apply('uninstall', 'codex', { activity: true })
    await apply('install', 'codex', { scope: 'project', announce: false })
    expect(readFileSync(join(project, '.codex/hooks.json'), 'utf8')).not.toContain('--announce')
    writeFileSync(join(project, '.tbconfig'), 'junk')
    await apply('uninstall', 'codex', { scope: 'project' })
  })

  it('does not take ownership of a pre-existing identical command during an update', async () => {
    const path = join(home, '.codex/hooks.json')
    mkdirSync(join(home, '.codex'))
    const command = tb.command + ' activity record coding --history --source codex --announce'
    const original = JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command, timeout: 5 }] }] } })
    writeFileSync(path, original)
    await apply('install', 'codex', { announceOnly: true })
    expect((await request('install', 'codex')).blocked).toBe(true)
    await apply('uninstall', 'codex')
    expect(readFileSync(path, 'utf8')).toBe(original)
  })

  it('fills gaps in a bulk install while leaving existing feature choices alone', async () => {
    await apply('install', 'codex', { project: 'work', context: true })
    const path = join(home, '.codex/hooks.json')
    const previous = readFileSync(path, 'utf8')
    await apply('install', undefined, { all: true, announceOnly: true })
    expect(readFileSync(path, 'utf8')).toBe(previous)
    expect(Object.keys(JSON.parse(readFileSync(join(home, '.claude/settings.json'), 'utf8')).hooks)).toEqual(['SessionStart'])
  })

  it('rejects excessive post-edit size before replacing any settings', async () => {
    const path = join(home, '.claude.json')
    const original = '{}'.padEnd(8 * 1024 * 1024, ' ')
    writeFileSync(path, original)
    const result = await request('install', 'claude', { mcp: true })
    expect(result).toMatchObject({ blocked: true, files: 0 })
    expect(result.approval).toBeUndefined()
  })

  it('rejects links and rolls back earlier atomic replacements if another target changed', () => {
    const a = join(home, 'a.json')
    const b = join(home, 'b.json')
    writeFileSync(a, 'original')
    const changes = [{ before: readFile(a), after: 'changed' }, { before: readFile(b), after: 'new' }]
    writeFileSync(b, 'external')
    expect(() => applyChanges(changes)).toThrow()
    expect(readFileSync(a, 'utf8')).toBe('original')
    expect(readFileSync(b, 'utf8')).toBe('external')
    linkSync(a, a + '-link')
    expect(() => readFile(a)).toThrow()
    symlinkSync(b, b + '-link')
    expect(() => readFile(b + '-link')).toThrow()
    symlinkSync(project, join(home, 'linked'))
    expect(() => readFile(join(home, 'linked', 'settings.json'))).toThrow()
    chmodSync(b, 0o666)
    expect(() => readFile(b)).toThrow()
  })
})
