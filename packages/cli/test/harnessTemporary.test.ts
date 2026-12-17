import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { parse } from 'smol-toml'
import { tmpdir } from 'node:os'
import { nativeHooks } from '../src/commands/activityHooks'
import { temporary } from '../src/harness/temporary'

const cwd = process.cwd()
const tb = { command: '/opt/tb', args: [] }
let dir: string

function put(path: string, text: string) {
  const file = join(dir, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text, { mode: 0o700 })
  return file
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'tb-temporary-test-')))
  mkdirSync(join(dir, 'repo/.git'), { recursive: true })
  mkdirSync(join(dir, 'repo/sub'))
  process.chdir(join(dir, 'repo/sub'))
  vi.stubEnv('HOME', dir)
  vi.stubEnv('XDG_CONFIG_HOME', join(dir, 'config'))
  vi.stubEnv('CODEX_HOME', join(dir, 'codex-user'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir, 'claude-user'))
  vi.stubEnv('PI_CODING_AGENT_DIR', join(dir, 'pi-user'))
  vi.stubEnv('PATH', join(dir, 'bin'))
  for (const name of ['pi', 'claude', 'codex', 'agy']) put('bin/' + name, 'never launch during preview')
})

afterEach(() => {
  process.chdir(cwd)
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it('injects only the requested Codex keys and never copies existing user commands or trust', () => {
  put('codex-user/config.toml', '[[hooks.PreCompact]]\nhooks=[{type="command",command="private"}]\n[mcp_servers.other]\ncommand="private"')
  put('repo/.codex/hooks.json', JSON.stringify(nativeHooks('codex', 'private')))
  const { args } = temporary('codex', { activity: true, mcp: true }, tb)
  expect(args.filter((_, i) => i % 2 === 0)).toEqual(Array(9).fill('-c'))
  const config = parse(args.filter((_, i) => i % 2).join('\n'))
  expect(config).toEqual({
    ...nativeHooks('codex', '/opt/tb activity record coding --history --source codex --announce'),
    mcp_servers: { tb_workspace: { command: '/opt/tb', args: ['workspace', 'mcp'] } },
  })
})

const inline = '[[hooks.SessionStart]]\nhooks=[{type="command",command="private"}]'
const recorder = JSON.stringify(nativeHooks('claude', 'tb activity record earlier --history'))
const mcp = '{"mcpServers":{"tb_workspace":{"command":"private"}}}'

it.each([
  ['codex', 'codex-user/config.toml', inline, false],
  ['codex', 'repo/.codex/config.toml', inline, false],
  ['codex', 'repo/sub/.codex/config.toml', 'hooks = { Stop = [] }', false],
  ['codex', 'codex-user/config.toml', 'private = [', false],
  ['codex', 'codex-user/config.toml', '[mcp_servers.tb_workspace]\ncommand="private"', true],
  ['codex', 'repo/.codex/config.toml', 'mcp_servers.tb_workspace.command="private"', true],
  ['codex', 'repo/.codex/hooks.json', recorder, false],
  ['codex', 'codex-user/hooks.json', recorder, false],
  ['claude', 'repo/.claude/settings.json', recorder, false],
  ['claude', 'repo/.claude/settings.local.json', recorder, false],
  ['claude', 'claude-user/settings.json', recorder, false],
  ['claude', 'claude-user/settings.json', JSON.stringify(nativeHooks('claude', 'tb activity announce --source claude')), false],
  ['claude', 'repo/.mcp.json', mcp, true],
  ['claude', 'claude-user/.claude.json', mcp, true],
  ['pi', 'pi-user/extensions/tb-activity.js', 'private', false],
  ['pi', 'repo/.pi/extensions/tb-activity.js', 'private', false],
  ['pi', 'repo/sub/.pi/extensions/tb-activity.ts', 'private', false],
  ['pi', 'repo/.pi/settings.json', '{"extensions":["/private/tb-activity.js"]}', false],
])('blocks %s collisions or ambiguous data in %s without writes or disclosure', (host, file, text, mcp) => {
  const path = put(file, text)
  expect(() => temporary(host, { mcp }, tb)).toThrow(/^Cannot safely add temporary/)
  expect(readFileSync(path, 'utf8')).toBe(text)
})

it('checks Claude project servers stored inside the global file, without blocking activity alone', () => {
  put('claude-user/.claude.json', JSON.stringify({ projects: { [join(dir, 'repo')]: JSON.parse(mcp) } }))
  expect(() => temporary('claude', { mcp: true }, tb)).toThrow(/tb_workspace/)
  const { args } = temporary('claude', {}, tb)
  expect(args[0]).toBe('--settings')
  expect(JSON.parse(args[1]!)).toEqual(nativeHooks('claude', '/opt/tb activity record coding --history --source claude --announce'))
})

it('rejects conflicting native overrides and unsupported temporary features', () => {
  for (const [host, arg] of [
    ['codex', '--dangerously-bypass-hook-trust'], ['codex', '-cfoo=1'], ['codex', '--cd=/somewhere'],
    ['claude', '--settings'], ['claude', '--mcp-config={}'], ['pi', '-e'], ['pi', '--approve'], ['pi', '-a'],
  ] as const) {
    expect(() => temporary(host, {}, tb, [arg])).toThrow(/Omit native/)
  }
  expect(() => temporary('agy', {}, tb)).toThrow(/no temporary/)
  expect(() => temporary('pi', { mcp: true }, tb)).toThrow(/Pi MCP/)
})

it.each(['SIGINT', 'SIGTERM'] as const)('forwards %s and removes the private Pi extension', async (signal) => {
  put('bin/pi', `#!${process.execPath}
    const fs = require('node:fs')
    process.on('${signal}', () => process.exit(42))
    fs.writeFileSync('ready', JSON.stringify(process.argv.slice(2)))
    setInterval(() => {}, 1000)
  `)
  const cli = fileURLToPath(new URL('../src/index.ts', import.meta.url))
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), cli, 'harness', 'run', 'pi', '--', '--offline'], {
    cwd: process.cwd(), env: {
      HOME: dir, TMPDIR: dir, XDG_CONFIG_HOME: join(dir, 'config'), PATH: join(dir, 'bin'),
      TSX_TSCONFIG_PATH: fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let errors = ''
  child.stderr.on('data', (chunk) => {
    errors += chunk
  })
  const exit = once(child, 'exit')
  try {
    await vi.waitFor(() => expect(existsSync('ready'), errors).toBe(true), { timeout: 5000 })
    const [flag, extension, arg] = JSON.parse(readFileSync('ready', 'utf8'))
    expect([flag, arg]).toEqual(['-e', '--offline'])
    expect(statSync(extension).mode & 0o777).toBe(0o600)
    expect(readFileSync(extension, 'utf8')).toContain('export default function activity')
    child.kill(signal)
    expect(await exit).toEqual([42, null])
    expect(existsSync(dirname(extension))).toBe(false)
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
    await exit
  }
}, 12000)

it.each(['claude', 'codex'])('limits %s announcements to startup while retaining normal recorders named announce', (host) => {
  function hooks(args: string[]) {
    return host === 'claude' ? JSON.parse(args[1]!).hooks : parse(args.filter((_, i) => i % 2).join('\n')).hooks
  }
  const only = temporary(host, { announceOnly: true }, tb)
  expect(hooks(only.args)).toEqual({
    SessionStart: [{ hooks: [{ type: 'command', command: '/opt/tb activity announce --source ' + host, timeout: 5 }] }],
  })
  const recording = temporary(host, { workspace: 'announce', announce: false }, tb)
  expect(hooks(recording.args)).toEqual(nativeHooks(host, '/opt/tb activity record announce --history --source ' + host).hooks)
})
