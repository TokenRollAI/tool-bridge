import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Readable } from 'node:stream'
import { Command } from 'commander'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { activityCommand } from '../src/commands/activity'
import { history, sessions } from '../src/activity/query'
import { activityReport } from '../src/activity/store'
import { readActivity } from '../src/activity/input'
import { configDir } from '../src/config'

let home: string
let output: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb-capture-'))
  vi.stubEnv('XDG_CONFIG_HOME', home)
  output = ''
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output += String(chunk)
    return true
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

function run(...args: string[]) {
  return new Command('tb').addCommand(activityCommand()).parseAsync(['activity', ...args], { from: 'user' })
}

async function record(payload: unknown, ...args: string[]) {
  const input = Readable.from([JSON.stringify(payload)])
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as typeof process.stdin)
  await run('record', 'team', ...args)
  expect(output).toBe('')
}
function saved() {
  const root = join(configDir(), 'activity')
  return readdirSync(root).map(name => readFileSync(join(root, name), 'utf8')).join('\n')
}
const capture = ['--history', '--source', 'codex', '--project', 'api']
const untrusted = {
  session_id: 'private-session', cwd: '/private/project', prompt: 'request excerpt',
  tool_name: 'Read', tool_input: { file_path: '/private/project/index.ts', command: 'sensitive command' },
  last_assistant_message: 'response excerpt', tool_response: 'private output', transcript_path: '/private/transcript',
  terminal: 't9999', source: 'spoof', updatedAt: '2020-10-11T01:02:03Z', project: 'spoof',
}

describe('opt-in activity capture', () => {
  it('projects only allowed fields, distinguishes sources and aliases, and leaves the initial snapshot intact', async () => {
    await record({ ...untrusted, hook_event_name: 'SessionStart' })
    expect(history('team').items).toEqual([])
    for (const kind of ['UserPromptSubmit', 'PostToolUse', 'PermissionRequest', 'Stop']) {
      await record({ ...untrusted, hook_event_name: kind }, ...capture)
    }
    await record({ ...untrusted, hook_event_name: 'SessionEnd' }, '--history', '--source', 'claude', '--project', 'api')
    await record({ ...untrusted, hook_event_name: 'PostToolUseFailure' }, '--history', '--source', 'codex', '--project', 'ui')
    const rows = sessions('team')
    expect(rows.counts).toMatchObject({ sessions: 3, events: 6, toolFailures: 1 })
    expect(new Set(rows.items.map(item => item.session)).size).toBe(3)
    expect(rows.items.map(item => item.state)).toEqual(['running', 'ended', 'idle'])
    expect(activityReport('team', Infinity).items).toHaveLength(4)
    expect(history('team', { project: 'api', source: 'codex' }).items[1]?.tool).toBe('Read')
    expect(saved()).not.toMatch(/private|excerpt|spoof|sensitive|index\.ts|t9999|2020-10-11/)
  })

  it('requires a second explicit choice to reveal approved excerpts on a single session', async () => {
    for (const kind of ['UserPromptSubmit', 'PostToolUse', 'Stop']) {
      await record({ ...untrusted, hook_event_name: kind }, ...capture, '--context')
    }
    const session = sessions('team').items[0]!.session
    const hidden = JSON.stringify([sessions('team'), history('team', { session }), activityReport('team', 0)])
    expect(hidden).not.toMatch(/excerpt|index\.ts/)
    expect(saved()).not.toMatch(/private|sensitive|spoof/)
    const rows = history('team', { session, context: true }).items
    expect(rows.map(row => row.excerpt ?? row.file)).toEqual(['response excerpt', 'index.ts', 'request excerpt'])
    expect(() => history('team', { context: true })).toThrow()
    await expect(run('clear', 'team')).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(history('team').items).toHaveLength(3)
    await run('clear', 'team', '--yes', '--json')
    expect(JSON.parse(output)).toEqual({ removed: 3 })
    expect(saved()).not.toMatch(/excerpt|index\.ts/)
    expect(activityReport('team', 0).items).toHaveLength(1)
  })

  it('does not keep suspect text even when the credential falls past the preview', async () => {
    for (const text of ['tbk_dont_store', 'a@company.com', '授权 Bearer token', 'a '.repeat(200) + 'password=bad',
      'https://user:pass@host', '-----BEGIN PRIVATE KEY-----', '\x1b[31mhello', 'x'.repeat(64000)]) {
      const event = await readActivity(Readable.from([JSON.stringify({ session: 'one', state: 'waiting', note: text })]),
        { source: 'generic', context: true })
      expect(event.details?.excerpt).toBeUndefined()
    }
    await record({ session: 'one', state: 'waiting', note: '请确认\n' + '输入'.repeat(300) }, '--history', '--context')
    const session = sessions('team').items[0]!.session
    const excerpt = history('team', { session, context: true }).items[0]?.excerpt
    expect(excerpt).toHaveLength(320)
    expect(excerpt).toMatch(/^请确认 输入.*…$/)
    await record({ ...untrusted, hook_event_name: 'PreToolUse', tool_name: 'tbk_no', tool_input: { file_path: '/home/user/.env' } }, ...capture, '--context')
    expect(saved()).not.toMatch(/tbk_no|\.env/)
  })

  it('requires explicit history and rejects invalid settings before reading stdin', async () => {
    for (const flags of [['--context'], ['--source', 'codex'], ['--project', 'a'], ['--history', '--source', 'custom'],
      ['--history', '--project', 'tbk_private'], ['--history', '--project', '../demo']]) {
      await expect(run('record', 'team', ...flags)).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    expect(readdirSync(home)).toEqual([])
  })
})
