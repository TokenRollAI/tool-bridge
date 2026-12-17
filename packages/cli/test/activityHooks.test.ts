import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Readable } from 'node:stream'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { activityCommand } from '../src/commands/activity'
import { readHistory } from '../src/activity/historyStore'
import { initWorkspace } from '../src/workspace/starter'
import { runMain } from '../src/main'

let home: string
let output: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb-activity-hooks-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'config'))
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

async function snippet(...args: string[]) {
  output = ''
  await activityCommand().parseAsync(['hooks', ...args], { from: 'user' })
  return JSON.parse(output).hooks
}

describe('tb activity hooks', () => {
  it.each(['codex', 'claude'])('prints only the %s settings, ready to pass stdin to the recorder', async (source) => {
    const claude = source === 'claude'
    const args = claude ? ['--tb', '/opt/bin/tb', '--project', 'web.v2', '--herdr', '--context', '--json'] : []
    const hooks = await snippet('sample-label', '--source', source, ...args)
    expect(readdirSync(home)).toEqual([])
    const command = claude
      ? '/opt/bin/tb activity record sample-label --history --source claude --project web.v2 --herdr --context'
      : 'tb activity record sample-label --history --source codex'
    const events = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Stop', 'SessionEnd']
    events.push(claude ? 'PostToolUseFailure' : 'Interrupt')
    expect(Object.keys(hooks).sort()).toEqual(events.sort())
    for (const name of events) {
      expect(hooks[name]).toEqual([{ hooks: [{ type: 'command', command, timeout: name === 'SessionEnd' || name === 'Interrupt' ? 3 : 5 }] }])
    }

    vi.stubEnv('HC_TERMINAL_ID', 't42')
    const kind = claude ? 'PostToolUseFailure' : 'PermissionRequest'
    const stdin = Readable.from([JSON.stringify({
      hook_event_name: kind, session_id: 'local-id', tool_name: 'Edit', tool_input: { file_path: '/private/app.ts' },
    })])
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as typeof process.stdin)
    output = ''
    const argv = hooks[kind][0].hooks[0].command.split(' ').slice(1)
    expect(await runMain(argv, { from: 'user' })).toEqual({ ok: true })
    expect(output).toBe('')
    const { events: rows } = readHistory('sample-label')
    expect(rows).toMatchObject([{ source, kind, state: claude ? 'running' : 'waiting', tool: 'Edit' }])
    if (claude) expect(rows[0]).toMatchObject({ project: 'web.v2', terminal: 't42', file: 'app.ts' })
    else expect(JSON.stringify(rows)).not.toMatch(/terminal|app\.ts|project/)
  })

  it('rejects shell syntax, unsafe paths, flag injection and unrecognized hosts before emitting a snippet', async () => {
    for (const value of ['a;id', 'a$(id)', 'a\n', 'a b', 'x\'y', 'a|b', '--context', 'tbk_private', 'a'.repeat(65)]) {
      await expect(snippet('--source', 'codex', '--', value)).rejects.toMatchObject({ code: 'invalid_argument' })
      await expect(snippet('demo', '--source', 'claude', '--project', value)).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    for (const label of ['Upper', 'a'.repeat(64)]) {
      await expect(snippet(label, '--source', 'codex')).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    for (const tb of ['other', './tb', '/bin/sh', '/a/../tb', '/a b/tb', '/x;id/tb', '/$(id)/tb', '/bin/tb\n', 'tb --context']) {
      await expect(snippet('demo', '--source', 'codex', '--tb', tb)).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    for (const source of ['generic', 'agy', 'codex && id']) {
      await expect(snippet('demo', '--source', source)).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    expect(output).toBe('')
    expect(readdirSync(home)).toEqual([])
  })

  it('uses the installed label throughout the guide and keeps bundled Claude hooks snapshot-only', () => {
    const { root, workspace } = initWorkspace(join(home, 'manager'), false)
    const guide = readFileSync(join(root, 'README.md'), 'utf8')
    for (const command of ['hooks', 'history', 'sessions', 'clear']) {
      expect(guide).toContain('tb activity ' + command + ' ' + workspace)
    }
    expect(guide).toContain('tb workspace mcp --history ' + workspace + ' --history-context')
    const plugin = readFileSync(join(root, 'adapters/claude/hooks/hooks.json'), 'utf8')
    expect(plugin).toContain('tb activity record ' + workspace)
    expect(plugin).not.toContain('--history')
  })
})
