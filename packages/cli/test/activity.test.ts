import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Readable } from 'node:stream'
import { Command } from 'commander'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { activityReport, recordActivity } from '../src/activity/store'
import { activityCommand } from '../src/commands/activity'
import { readActivity } from '../src/activity/input'
import { configDir } from '../src/config'
import { runMain } from '../src/main'

// Guard startup cost without relying on wall-clock timings in CI.
vi.mock('../src/program', () => {
  throw new Error('Offline activity loaded the full command tree')
})
vi.mock('../src/http', () => {
  throw new Error('Offline activity loaded the HTTP client')
})

let home: string
let dir: string
let file: string
let output: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb-activity-'))
  vi.stubEnv('XDG_CONFIG_HOME', home)
  dir = join(configDir(), 'activity')
  file = join(dir, 'sessions.json')
  output = ''
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output += String(chunk)
    return true
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

async function run(...args: string[]) {
  output = ''
  await new Command('tb').addCommand(activityCommand()).parseAsync(['activity', ...args], { from: 'user' })
  return output
}

async function record(label: string, payload: unknown) {
  const stdin = Readable.from([Buffer.from(JSON.stringify(payload))])
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as typeof process.stdin)
  expect(await run('record', label)).toBe('')
}

describe('offline activity', () => {
  it('runs the production entry with global options before, between and after commands', async () => {
    const stdin = Readable.from(['{"session":"abc","state":"running"}'])
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as typeof process.stdin)
    expect(await runMain(['node', 'tb', '--json', 'activity', '--timeout', '5', 'record', 'demo', '--sk', 'test']))
      .toEqual({ ok: true })
    expect(output).toBe('')
    expect(await runMain(['activity', '--json', 'report', 'demo'], { from: 'user' })).toEqual({ ok: true })
    expect(JSON.parse(output)).toMatchObject({ items: [{ state: 'running' }] })
  })

  it('returns an empty report without creating storage, and rejects invalid thresholds', async () => {
    expect(JSON.parse(await run('report', 'demo', '--stale-after', '30m', '--json'))).toEqual({ items: [] })
    for (const bad of ['0m', '1.5s', '10min', '1h ', '999999999999999d']) {
      await expect(run('report', 'demo', '--stale-after', bad)).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    expect(existsSync(configDir())).toBe(false)
  })

  it('keeps only scoped hashes, state and local receipt time, including for real hook shapes', async () => {
    vi.setSystemTime(new Date('2026-01-02T03:04:05.000Z'))
    const label = 'scratch/private-company'
    const payload = {
      hook_event_name: 'PreToolUse', session_id: 'thread-private', tool_name: 'Bash',
      tool_input: { command: 'echo tbk_private' }, cwd: '/secret/repo', transcript_path: '/agent/history',
      prompt: 'private prompt', model: 'unlisted-model', turn_id: 'private-turn',
      state: 'ended', updatedAt: '2020-01-01T00:00:00Z',
    }
    await record(label, payload)
    const report = JSON.parse(await run('report', label, '--json'))
    const row = { session: expect.stringMatching(/^[a-f0-9]{64}$/), state: 'running', updatedAt: new Date().toISOString() }
    expect(report).toEqual({ items: [{ ...row, stale: false }] })
    expect(readdirSync(dir)).toEqual(['sessions.json'])
    const raw = readFileSync(file, 'utf8')
    expect(JSON.parse(raw)).toEqual([{ ...row, workspace: expect.stringMatching(/^[a-f0-9]{64}$/) }])
    for (const text of [label, ...Object.values(payload).map(String), 'tbk_private']) {
      expect(raw + output).not.toContain(text)
    }
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      expect(statSync(file).mode & 0o777).toBe(0o600)
    }
    await record('other', payload)
    expect(activityReport('other', 1000).items[0]?.session).not.toBe(report.items[0].session)
    await record(label, { hook_event_name: 'Stop', session_id: payload.session_id, last_assistant_message: 'secret' })
    expect(activityReport(label, 1000).items).toEqual([{ ...report.items[0], state: 'idle' }])
    expect(activityReport('other', 1000).items[0]?.state).toBe('running')
  })

  it('flags only running observations strictly older than the threshold', async () => {
    const start = Date.parse('2026-01-02T03:04:05Z')
    vi.setSystemTime(start)
    await record('demo', { session: 'a', state: 'running' })
    await record('demo', { session_id: 'b', hook_event_name: 'PermissionRequest' })
    await record('demo', { session_id: 'c', hook_event_name: 'SessionStart' })
    await record('demo', { session_id: 'd', hook_event_name: 'SessionEnd' })
    vi.setSystemTime(start + 1800000)
    expect(JSON.parse(await run('report', 'demo', '--json')).items.every((r: { stale: boolean }) => !r.stale)).toBe(true)
    vi.setSystemTime(start + 1800001)
    expect(JSON.parse(await run('report', 'demo', '--stale-after', '30m', '--json')).items).toEqual(
      ['ended', 'idle', 'waiting', 'running'].map(state => expect.objectContaining({ state, stale: state === 'running' })),
    )
    expect(await run('report', 'demo', '--stale-after', '1h')).not.toContain('yes')
  })

  it('maps manager hook events without reading tool names or notification text', async () => {
    for (const [hook_event_name, notification_type, state] of [
      ['UserPromptSubmit', undefined, 'running'],
      ['Notification', 'permission_prompt', 'waiting'],
      ['PostToolUse', undefined, 'running'],
      ['Notification', 'idle_prompt', 'idle'],
      ['SessionEnd', undefined, 'ended'],
    ]) {
      await record('team', { session_id: 'sample', hook_event_name, notification_type, message: 'private text' })
      expect(activityReport('team', 1000).items).toEqual([expect.objectContaining({ state })])
    }
    expect(readFileSync(file, 'utf8')).not.toContain('private text')
  })

  it('rejects malformed or ambiguous events without echoing input or creating files', async () => {
    for (const raw of [
      'tbk_private', '{}{}', 'null', '{"session":"tbk_private","state":"stuck"}',
      '{"session_id":"a","hook_event_name":"unknown","state":"running"}',
      '{"session":"a","session_id":"b","state":"idle"}', '{"session":" ","state":"idle"}',
      JSON.stringify({ session: 'x', state: 'idle', prompt: '界'.repeat(22000) }),
    ]) {
      await expect(readActivity(Readable.from([raw]))).rejects.toMatchObject({
        code: 'invalid_argument', message: expect.not.stringContaining('tbk_private'),
      })
    }
    expect(existsSync(configDir())).toBe(false)
  })

  it('serializes concurrent updates and caps the combined snapshot', async () => {
    await Promise.all(Array.from({ length: 8 }, (_, index) =>
      recordActivity('demo', { session: String(index), state: 'running' })))
    expect(new Set(activityReport('demo', 1000).items.map(item => item.session)).size).toBe(8)
    const [row] = JSON.parse(readFileSync(file, 'utf8'))
    const rows = Array.from({ length: 512 }, (_, i) => ({ ...row, session: i.toString(16).padStart(64, '0') }))
    writeFileSync(file, JSON.stringify(rows))
    await recordActivity('other', { session: 'new', state: 'idle' })
    expect(activityReport('demo', 1000).items).toHaveLength(511)
    expect(activityReport('other', 1000).items).toHaveLength(1)
  })

  it.each(['directory', 'symlink', 'hardlink', 'oversized', 'tampered', 'permissions'])('rejects unsafe storage (%s)', async (kind) => {
    if (kind === 'permissions' && process.platform === 'win32') return
    mkdirSync(configDir(), { mode: 0o700 })
    const target = join(home, 'unrelated')
    writeFileSync(target, '[]', { mode: 0o600 })
    if (kind === 'directory') symlinkSync(home, dir, 'dir')
    else mkdirSync(dir, { mode: 0o700 })
    if (kind === 'symlink') symlinkSync(target, file)
    if (kind === 'hardlink') linkSync(target, file)
    if (kind === 'oversized') writeFileSync(file, '[]' + ' '.repeat(128 * 1024), { mode: 0o600 })
    if (kind === 'tampered') writeFileSync(file, '[{"state":"tbk_private"}]', { mode: 0o600 })
    if (kind === 'permissions') chmodSync(dir, 0o755)
    expect(() => activityReport('demo', 1000)).toThrow('Cannot use local activity storage')
    await expect(recordActivity('demo', { session: 'x', state: 'idle' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(readFileSync(target, 'utf8')).toBe('[]')
  })
})

it('keeps a Herdr hint only on request and never from the payload', async () => {
  vi.stubEnv('HC_TERMINAL_ID', 't45')
  const event = await readActivity(Readable.from(['{"session":"a","state":"waiting","terminal":"t99"}']))
  await recordActivity('team', event)
  expect(activityReport('team', 0).items[0]).not.toHaveProperty('terminal')
  await recordActivity('team', event, true)
  expect(activityReport('team', 0).items[0]?.terminal).toBe('t45')
  vi.stubEnv('HC_TERMINAL_ID', 't45\nprivate')
  await recordActivity('team', event, true)
  expect(activityReport('team', 0).items[0]).not.toHaveProperty('terminal')
})
