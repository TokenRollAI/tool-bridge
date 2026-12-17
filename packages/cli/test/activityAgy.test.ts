import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activityReport, hash } from '../src/activity/store'
import { activityCommand } from '../src/commands/activity'
import { history, sessions } from '../src/activity/query'
import { configDir } from '../src/config'
import { runMain } from '../src/main'

let home: string
let output: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb-activity-agy-'))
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

const metadata = {
  conversationId: 'private-child', rootConversationId: 'private-parent',
  transcriptPath: '/private/transcript.jsonl', cwd: '/private/project',
  lastUserInput: 'private request', last_assistant_message: 'private response',
}
const toolCall = { name: 'run_command', args: { CommandLine: 'private command' }, id: 'private-id' }
const args = ['activity', 'record', 'team', '--history', '--source', 'agy']

function stdin(payload: unknown) {
  const stream = Readable.from([JSON.stringify(payload)])
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(stream as typeof process.stdin)
}

async function record(payload: unknown, argv = args) {
  output = ''
  stdin(payload)
  expect(await runMain(argv, { from: 'user' })).toEqual({ ok: true })
  return output
}

function saved() {
  const dir = join(configDir(), 'activity')
  return readdirSync(dir).map(file => readFileSync(join(dir, file), 'utf8')).join('\n')
}

describe('Antigravity command hooks', () => {
  it('replays the generated handlers, leaves host decisions alone and stores only public metadata', async () => {
    const options = ['--source', 'agy', '--project', 'web', '--tb', '/opt/bin/tb', '--herdr']
    expect(await runMain(['activity', 'hooks', 'team', ...options], { from: 'user' })).toEqual({ ok: true })
    expect(readdirSync(home)).toEqual([])
    const config = JSON.parse(output)
    const command = '/opt/bin/tb activity record team --history --source agy --project web --herdr'
    const handler = { type: 'command', command, timeout: 5 }
    const tools = { matcher: '*', hooks: [handler] }
    expect(config).toEqual({
      tb_workspace: {
        SessionStart: [handler], PreInvocation: [handler], PreToolUse: [tools], PostToolUse: [tools], Stop: [handler],
      },
    })
    vi.stubEnv('HC_TERMINAL_ID', 't42')
    async function replay(hookEventName: string, fields = {}) {
      const entry = config.tb_workspace[hookEventName][0]
      const argv = (entry.hooks?.[0] ?? entry).command.split(' ').slice(1)
      const reply = await record({ ...metadata, hookEventName, ...fields }, argv)
      expect(JSON.parse(reply)).toEqual(hookEventName === 'Stop' ? { decision: 'stop' } : {})
    }
    await replay('SessionStart')
    await replay('PreInvocation', { invocationNum: 0 })
    await replay('PreToolUse', { toolCall })
    await replay('PostToolUse', { toolCall, error: '', result: 'private result' })
    await replay('PostToolUse', { toolCall, error: 'private error' })
    await replay('Stop', { fullyIdle: false })
    expect(activityReport('team', Infinity).items[0]?.state).toBe('running')
    await replay('Stop', { fullyIdle: true, error: 'private stop error' })
    const report = history('team', { source: 'agy' })
    expect(report.counts).toMatchObject({ sessions: 1, events: 7, toolFailures: 1 })
    expect(report.items).toMatchObject([
      { kind: 'Stop', state: 'idle', terminal: 't42', project: 'web', session: hash('team', 'agy', 'web', metadata.conversationId) },
      { kind: 'Stop', state: 'running' },
      { kind: 'PostToolUseFailure', state: 'running', tool: 'run_command' },
      { kind: 'PostToolUse', state: 'running', tool: 'run_command' },
      { kind: 'PreToolUse', state: 'running', tool: 'run_command' },
      { kind: 'PreInvocation', state: 'running' },
      { kind: 'SessionStart', state: 'idle' },
    ])
    expect(saved()).not.toMatch(/private|excerpt|toolCall|transcript|decision/)
  })

  it('allows a screened first-invocation excerpt only with explicit context', async () => {
    const argv = [...args, '--context']
    for (const [invocationNum, lastUserInput] of [[0, 'review\nchanges'], [1, 'private duplicate'], [0, 'tbk_private']]) {
      await record({ ...metadata, hookEventName: 'PreInvocation', invocationNum, lastUserInput }, argv)
    }
    await record({ ...metadata, hookEventName: 'PostToolUse', toolCall: { ...toolCall, name: 'tbk_private' },
      result: 'private output', error: 'private error', tool_input: { file_path: '/private/private.txt' } }, argv)
    await record({ ...metadata, hookEventName: 'Stop', fullyIdle: true }, argv)
    expect(saved()).not.toMatch(/private|tbk_/)
    expect(JSON.stringify(history('team'))).not.toContain('review')
    const session = sessions('team').items[0]!.session
    const rows = history('team', { session, context: true, kind: 'PreInvocation' }).items
    expect(rows.map(row => row.excerpt)).toEqual([undefined, undefined, 'review changes'])
  })

  it('rejects malformed, mixed and misrouted events without leaking input or recording a fallback', async () => {
    const native = { ...metadata, hookEventName: 'SessionStart' }
    const other = { hook_event_name: 'SessionStart', session_id: 'private-other' }
    for (const [payload, flags] of [
      [native, []], [native, ['--history', '--source', 'codex']], [native, ['--history', '--source', 'pi']],
      [other], [{ ...native, ...other }], [{ ...native, session: 'private', state: 'waiting' }],
      [{ ...native, conversationId: '' }], [{ ...native, hookEventName: 'private-unsupported' }],
      [{ ...native, hookEventName: 'PreToolUse' }], [{ ...native, hookEventName: 'PostToolUse', toolCall, error: {} }],
      [{ ...native, hookEventName: 'Stop', fullyIdle: 'false' }], [{ ...native, result: 'x'.repeat(65536) }],
    ] as const) {
      stdin(payload)
      const result = activityCommand().parseAsync(['record', 'team', ...(flags ?? args.slice(3))], { from: 'user' })
      await expect(result).rejects.toMatchObject({ code: 'invalid_argument', message: expect.not.stringContaining('private') })
    }
    expect(output).toBe('')
    expect(readdirSync(home)).toEqual([])
  })

  it('keeps generic input silent and separates pi and agy histories', async () => {
    const payload = { session: 'local', state: 'waiting' }
    for (const source of ['agy', 'pi']) {
      expect(await record(payload, ['activity', 'record', 'team', '--history', '--source', source])).toBe('')
    }
    expect(sessions('team').counts.sessions).toBe(2)
    expect(history('team', { source: 'pi' }).items).toMatchObject([{ kind: 'State', state: 'waiting' }])
    expect(history('team', { source: 'agy' }).items).toMatchObject([{ kind: 'State', state: 'waiting' }])
  })
})
