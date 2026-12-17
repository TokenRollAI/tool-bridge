import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
/** Local-only replay with disposable host data, the built CLI and real stdio. */
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { Client } from '@modelcontextprotocol/client'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'tb-hook-check-'))
const cli = process.env.TB_VERIFY_BINARY
const command = cli ?? process.execPath
const prefix = cli ? [] : [fileURLToPath(new URL('../dist/index.js', import.meta.url))]
const env = { HOME: root, XDG_CONFIG_HOME: join(root, 'config'), PATH: process.env.PATH ?? '' }
const cwd = join(root, 'manager')
const label = 'coding'
function run(args: string[], input?: object, dir = cwd) {
  return execFileSync(command, [...prefix, ...args], {
    env, cwd: dir, encoding: 'utf8', timeout: 15000,
    input: input && JSON.stringify(input), stdio: ['pipe', 'pipe', 'pipe'],
  }).trim()
}
function emitter(source: string, alias: string, context: boolean) {
  const options = ['--source', source, '--project', alias, ...(context ? ['--context'] : [])]
  const { hooks } = JSON.parse(run(['activity', 'hooks', label, ...options, '--json']))
  const record = ['activity', 'record', label, '--history', ...options]
  return (event: string, data: object = {}) => {
    assert.equal(hooks[event][0].hooks[0].command, ['tb', ...record].join(' '))
    assert.equal(run(record, {
      session_id: 'same-native-id', hook_event_name: event, cwd: '/private/checkout',
      ...data,
    }), '')
  }
}

async function withHost(allow: boolean, test: (call: (name: string, args?: object, fail?: boolean) => Promise<string>) => Promise<void>) {
  const client = new Client({ name: 'master', version: '1' })
  try {
    await client.connect(new StdioClientTransport({
      command, args: [...prefix, 'workspace', 'mcp', '--history', label, ...(allow ? ['--history-context'] : [])],
      cwd, env,
    }))
    await test(async (name, args = {}, fail = false) => {
      const result = await client.callTool({ name, arguments: { ...args } })
      assert.equal(Boolean(result.isError), fail)
      const output = result.content
      assert(Array.isArray(output) && output[0]?.type === 'text')
      return output[0].text
    })
  } finally {
    await client.close()
  }
}

try {
  run(['workspace', 'init', cwd, '--name', label], undefined, root)
  const codex = emitter('codex', 'backend', false)
  const claude = emitter('claude', 'web', true)
  codex('SessionStart')
  codex('UserPromptSubmit', { prompt: 'hidden request' })
  codex('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'hidden command' } })
  claude('UserPromptSubmit', { prompt: 'Verify the login page' })
  claude('PostToolUseFailure', { tool_name: 'Edit', tool_input: { file_path: '/private/Login.tsx' } })
  claude('Stop', { last_assistant_message: 'Review requested' })
  run(['activity', 'record', label, '--history', '--project', 'batch'], { session: 'same-native-id', state: 'running' })
  const summary = run(['activity', 'sessions', label])
  console.log(summary)
  const counts = JSON.parse(run(['activity', 'history', label, '--since', '24h', '--counts-only', '--json']))
  assert.deepEqual(counts.counts.byState, { running: 1, idle: 1, waiting: 1, ended: 0 })
  assert.equal(counts.counts.events, 7)
  const dir = join(env.XDG_CONFIG_HOME, 'tool-bridge/activity')
  const persisted = readdirSync(dir).map(file => readFileSync(join(dir, file), 'utf8')).join('')
  assert.doesNotMatch(persisted, /same-native-id|\/private|hidden request|hidden command/)
  assert.doesNotMatch(summary, /Login\.tsx|Review requested/)
  const web = JSON.parse(run(['activity', 'sessions', label, '--project', 'web', '--json'])).items[0]
  assert.equal(web.toolFailures, 1)
  await withHost(false, async (call) => {
    const waiting = JSON.parse(await call('activity_sessions', { state: 'waiting' }))
    assert.equal(waiting.items[0].project, 'backend')
    assert.doesNotMatch(await call('activity_history', { session: web.session }), /Review requested|Login\.tsx/)
    await call('activity_history', { session: web.session, context: true }, true)
    codex('Interrupt')
    assert.equal(JSON.parse(await call('activity_sessions', { state: 'waiting' })).counts.sessions, 0)
    const interrupted = JSON.parse(await call('activity_sessions', { project: 'backend' })).items[0]
    assert.equal(interrupted.state, 'idle')
    assert.equal(interrupted.kind, 'Interrupt')
    codex('SessionEnd')
  })
  await withHost(true, async (call) => {
    const selection = { session: web.session, context: true }
    const history = JSON.parse(await call('activity_history', selection))
    assert.equal(history.items[0].excerpt, 'Review requested')
    assert.equal(history.items[1].file, 'Login.tsx')
    assert.equal(history.items[2].excerpt, 'Verify the login page')
    writeFileSync(join(cwd, '.tbconfig'), 'version: 1\nworkspace: different\n')
    await call('activity_history', selection, true)
  })
  const removed = JSON.parse(run(['activity', 'clear', label, '--yes', '--json']))
  assert.equal(removed.removed, 9)
  assert.equal(JSON.parse(run(['activity', 'sessions', label, '--json'])).counts.sessions, 0)
  assert.equal(JSON.parse(run(['activity', 'report', label, '--json'])).items.length, 3)
  console.log('PASS: 9 events across 3 projects, waiting and resolution, private context, stdio scope and history removal.')
} finally {
  rmSync(root, { recursive: true, force: true })
}
