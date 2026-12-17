/** Rehearse one install from the shipped entry. No real host settings or models. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = realpathSync(mkdtempSync(join(tmpdir(), 'tb-harness-')))
const cwd = join(home, 'repo')
const bin = join(home, 'bin')
const cli = process.env.TB_VERIFY_BINARY
const command = cli ?? process.execPath
const prefix = cli ? [] : [fileURLToPath(new URL('../dist/index.js', import.meta.url))]
const env = { HOME: home, XDG_CONFIG_HOME: join(home, 'config'), PATH: bin }
const options = { cwd, env, encoding: 'utf8' as const, timeout: 15000 }

function run(...args: string[]) {
  return JSON.parse(execFileSync(command, [...prefix, 'harness', ...args, '--json'], options))
}

function apply(...args: string[]) {
  const preview = run(...args)
  assert(!preview.applied && !preview.blocked && preview.approval)
  const result = run(...args, '--approve', preview.approval)
  assert(result.applied && result.files === preview.files)
  return result
}

function read(file: string) {
  return readFileSync(file, 'utf8')
}

try {
  mkdirSync(bin)
  mkdirSync(cwd)
  for (const name of ['codex', 'claude', 'agy', 'pi']) symlinkSync(process.execPath, join(bin, name))
  const user = join(home, '.claude')
  mkdirSync(user)
  const hooks = join(user, 'settings.json')
  const previous = '{"theme":"dark","hooks":{"Stop":[{"hooks":[{"type":"command","command":"existing-hook"}]}]}}\n'
  writeFileSync(hooks, previous)
  writeFileSync(join(cwd, '.tbconfig'), 'version: 1\nworkspace: demo\nresources: [tool://issues/find, context://spec/private.md]\n')
  const args = ['install', '--all', '--announce-only', '--mcp']
  assert.equal(run(...args, '--dry-run').items.length, 4)
  assert.equal(read(hooks), previous)
  assert(!existsSync(env.XDG_CONFIG_HOME))
  const result = apply(...args)
  assert(!JSON.stringify(result).includes('existing-hook'))
  assert.equal(run(...args).files, 0)
  for (const host of result.items) {
    const { launch } = host.steps.find((s: { role: string }) => s.role === 'activity')
    const event = host.host === 'agy'
      ? { hookEventName: 'SessionStart', conversationId: 'xyz', cwd }
      : { hook_event_name: 'SessionStart', session_id: 'xyz', cwd }
    const context = execFileSync(launch.command, launch.args, { ...options, input: JSON.stringify(event) })
    assert.match(context, /demo/)
    assert.match(context, /2 resources/)
    assert.doesNotMatch(context, /private\.md|existing-hook|xyz/)
  }
  assert(!existsSync(join(env.XDG_CONFIG_HOME, 'tool-bridge/activity')))
  const extension = join(home, '.pi/agent/extensions/tb-activity.js')
  assert(existsSync(extension))
  rmSync(extension)
  const check = spawnSync(command, [...prefix, 'harness', 'doctor', 'pi', '--json'], options)
  assert.equal(check.status, 1)
  assert.equal(JSON.parse(check.stdout).items[0].steps[0].status, 'missing')
  apply('repair', 'pi')
  assert(existsSync(extension))
  apply('uninstall', '--all')
  assert.equal(read(hooks), previous)
  assert(!existsSync(extension))
  assert(!existsSync(join(home, '.codex/hooks.json')))
  const projectArgs = ['install', 'codex', '--scope', 'project', '--activity', '--history', '--project', 'api']
  const project = apply(...projectArgs)
  const expected = [...prefix, 'activity', 'record', 'demo', '--history', '--source', 'codex', '--announce', '--project', 'api']
  const installed = JSON.parse(read(join(cwd, '.codex/hooks.json')))
  const actual = installed.hooks.SessionStart[0].hooks[0].command
  assert.equal(actual, [realpathSync(command), ...expected.map(arg => arg.startsWith('/') ? realpathSync(arg) : arg)].join(' '))
  const input = JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'xyz', cwd })
  // The exact command was checked above, including the trusted absolute program.
  const hint = JSON.parse(execFileSync('/bin/sh', ['-c', actual], { ...options, input }))
  assert.match(hint.hookSpecificOutput.additionalContext, /tb workspace show/)
  assert.equal(run('doctor', 'codex', '--scope', 'project').items[0].steps[0].observed.count, 1)
  assert.equal(project.items[0].steps[1].launch.args.at(-1), 'demo')
  apply('uninstall', 'codex', '--scope', 'project')
  assert(!existsSync(join(cwd, '.codex/config.toml')))
  console.log('PASS: four isolated hosts, preview, repeat, startup declaration, no capture, repair, exact removal, project session and MCP scope.')
} finally {
  rmSync(home, { recursive: true, force: true })
}
