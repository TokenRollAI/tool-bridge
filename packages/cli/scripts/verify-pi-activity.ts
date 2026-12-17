import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { piExtension } from '../src/harness/pi'

const root = mkdtempSync(join(tmpdir(), 'tb-pi-activity-'))
const cwd = join(root, 'project')
const env = {
  HOME: root, XDG_CONFIG_HOME: join(root, 'config'), PI_CODING_AGENT_DIR: join(root, 'agent'),
  PATH: process.env.PATH, HC_TERMINAL_ID: 't123',
}
const binary = process.env.TB_VERIFY_BINARY
const command = binary ?? process.execPath
const prefix = binary ? [] : [fileURLToPath(new URL('../dist/index.js', import.meta.url))]
const options = ['--source', 'pi', '--project', 'check']
type Row = { kind: string, session: string, state: string, terminal?: string }

async function history(count: number) {
  for (let i = 0; i < 25; i++) {
    const data = execFileSync(command, [...prefix, 'activity', 'history', 'coding', ...options, '--json'], {
      cwd, env, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'],
    })
    const rows: Row[] = JSON.parse(data).items
    if (rows.length >= count) {
      assert.equal(rows.length, count)
      return rows.reverse()
    }
    await delay(80)
  }
  assert.fail(`Pi history did not reach ${count} events`)
}

/** Exercise only a local extension command. Never send text to a model. */
async function check() {
  mkdirSync(cwd)
  writeFileSync(join(cwd, '.tbconfig'), 'version: 1\nworkspace: coding\n')
  const extension = join(root, 'tb-activity.js')
  const probe = join(root, 'probe.js')
  writeFileSync(extension, piExtension(command, [...prefix, 'activity', 'record', 'coding', '--history', '--announce', ...options]))
  writeFileSync(probe, `export default function probe(pi) {
    pi.registerCommand('tb-confirm', {
      description: 'Local confirmation only',
      async handler(_, ctx) { await ctx.ui.confirm('Test', 'Local confirmation') },
    })
  }`)
  const pi = spawn('pi', [
    '--offline', '--mode', 'rpc', '--no-extensions', '--no-session', '--no-mcp', '--no-skills',
    '--no-context-files', '--no-themes', '--no-prompt-templates', '--no-tools', '-e', extension, '-e', probe,
  ], { cwd, env, timeout: 30000, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'ignore'] })
  const exit = new Promise(resolve => pi.once('close', resolve))
  pi.on('error', () => {})
  pi.stdin.on('error', () => {})
  const lines = createInterface({ input: pi.stdout })[Symbol.asyncIterator]()
  function send(data: object) {
    pi.stdin.write(JSON.stringify(data) + '\n')
  }
  async function receive(type: string, id?: string) {
    for (;;) {
      const line = await lines.next()
      assert(!line.done, 'Pi RPC stopped. Check that Pi 1.5.2 is available on PATH.')
      const event = JSON.parse(line.value)
      assert.notEqual(event.type, 'agent_start')
      if (event.type === 'response') assert.equal(event.success, true)
      if (event.type === type && (!id || event.id === id)) return event
    }
  }
  try {
    send({ type: 'get_commands', id: 'commands' })
    const { data } = await receive('response', 'commands')
    assert(data.commands.some((c: { name: string, source: string }) => c.name === 'tb-confirm' && c.source === 'extension'))
    assert.equal((await history(1))[0]?.state, 'idle')
    send({ type: 'prompt', id: 'confirm', message: '/tb-confirm' })
    const prompt = await receive('extension_ui_request')
    assert.equal(prompt.method, 'confirm')
    assert.equal((await history(2))[1]?.state, 'waiting')
    send({ type: 'extension_ui_response', id: prompt.id, confirmed: false })
    assert.equal((await history(3))[2]?.state, 'idle')
    send({ type: 'new_session', id: 'new' })
    await receive('response', 'new')
    assert.equal((await history(5))[4]?.state, 'idle')
    pi.stdin.end()
    assert.equal(await exit, 0)
    const rows = await history(6)
    assert.deepEqual(rows.map(row => [row.kind, row.state]), [
      ['SessionStart', 'idle'], ['State', 'waiting'], ['State', 'idle'], ['SessionEnd', 'ended'],
      ['SessionStart', 'idle'], ['SessionEnd', 'ended'],
    ])
    const first = rows[0]!.session
    const second = rows[4]!.session
    assert.notEqual(first, second)
    assert.deepEqual(rows.map(row => row.session), [first, first, first, first, second, second])
    assert(rows.every(row => !row.terminal))
    console.log('PASS: Pi offline RPC, confirmation and dismissal, two sessions, six ordered activity events.')
  } finally {
    if (pi.exitCode === null) pi.kill('SIGKILL')
    await exit
  }
}

try {
  await check()
} finally {
  rmSync(root, { recursive: true, force: true })
}
