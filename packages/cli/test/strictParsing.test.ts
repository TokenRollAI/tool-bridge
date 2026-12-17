import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildProgram } from '../src/program'
import { parseError } from './cliHarness'

/**
 * 解析严格性回归(commander@15 迁移动机)。
 *
 * 事故:citty 0.2.2 对未知 flag 静默接受——`tb connect <url> --allow git --alows ls`
 * 中拼错的 `--alows` 被当 boolean 吞掉、`ls` 变 positional,用户以为放行了 ls,
 * 实际白名单只有 git(shell 权限误配)。本文件锁定"解析层必须报错"的基本路径:
 * 未知 flag / 缺 required / 多余 positional / flag 缺值 / 未知子命令。
 */

vi.mock('../src/deviceRuntime', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/deviceRuntime')>()
  return { ...mod, runDeviceConnection: vi.fn(async () => {}) }
})

let tmpConfig: string | undefined
const oldXdg = process.env.XDG_CONFIG_HOME

beforeEach(() => {
  process.exitCode = 0
  tmpConfig = mkdtempSync(join(tmpdir(), 'tb-cli-strict-'))
  process.env.XDG_CONFIG_HOME = tmpConfig
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
})

afterEach(() => {
  process.exitCode = 0
  vi.restoreAllMocks()
  if (tmpConfig) rmSync(tmpConfig, { recursive: true, force: true })
  if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = oldXdg
})

describe('未知 flag 必须报错(事故回归)', () => {
  it('tb connect --alows(--allow 拼错)→ unknownOption,绝不静默接受', async () => {
    expect(
      await parseError(['connect', 'https://gw.example', '--allow', 'git', '--alows', 'ls']),
    ).toBe('commander.unknownOption')
  })

  it('每个叶子命令的未知 flag 都报错', async () => {
    const cases: string[][] = [
      ['project', 'open', 'device/mac/projects/bridge', '--bogus'],
      ['project', 'info', 'device/mac/projects/bridge', '--bogus'],
      ['project', 'doctor', '--bogus'],
      ['share', 'add', '.', '--to', 'caller', '--bogus'],
      ['share', 'list', '--bogus'],
      ['share', 'revoke', 'bridge', '--to', 'caller', '--bogus'],
      ['setup', 'status', '--bogus'],
      ['setup', 'pair', '--directory', '/tmp/bootstrap', '--bogus'],
      ['setup', 'defaults', '--token-file', 'token', '--bogus'],
      ['setup', 'configure', '--token-file', 'token', '--bogus'],
      ['setup', 'recover', '--token-file', 'token', '--bogus'],
      ['config', 'schema', '--bogus'],
      ['config', 'get', '--bogus'],
      ['config', 'status', '--bogus'],
      ['config', 'validate', '--bogus'],
      ['config', 'update', '--revision', '0', '--bogus'],
      ['config', 'apply', '--revision', '0', '--bogus'],
      ['storage', 'list', '--bogus'],
      ['storage', 'get', 'id', '--bogus'],
      ['storage', 'add', '--bogus'],
      ['storage', 'test', 'id', '--revision', '0', '--bogus'],
      ['storage', 'activate', 'id', '--revision', '0', '--active-revision', '0', '--bogus'],
      ['storage', 'rm', 'id', '--revision', '0', '--bogus'],
      ['storage', 'update', 'id', '--revision', '0', '--bogus'],
      ['deployment', 'schema', '--bogus'],
      ['deployment', 'get', '--bogus'],
      ['deployment', 'status', '--bogus'],
      ['deployment', 'update', '--revision', '0', '--bogus'],
      ['deployment', 'agent', '--compose', 'compose.yml', '--bogus'],
      ['maintenance', 'status', '--bogus'],
      ['maintenance', 'database', '--revision', '0', '--instance-id', 'instance', '--bogus'],
      ['maintenance', 'rotate-database-credentials', '--revision', '0', '--instance-id', 'instance', '--bogus'],
      ['maintenance', 'redis', '--revision', '0', '--bogus'],
      ['keys', 'status', '--bogus'],
      ['keys', 'rotate', '--revision', '0', '--target', 'encryption', '--bogus'],
      ['keys', 'retire', 'key', '--revision', '0', '--target', 'encryption', '--bogus'],
      ['keys', 'resume', 'job', '--bogus'],
      ['keys', 'backup', '--out', 'backup.json', '--bogus'],
      ['status', '--bogus'],
      ['login', '--bogus'],
      ['whoami', '--bogus'],
      ['use', 'p', '--bogus'],
      ['sk', 'list', '--bogus'],
      ['sk', 'create', '--owner', 'user:a', '--bogus'],
      ['sk', 'rm', 'id1', '--bogus'],
      ['secret', 'set', '--name', 'n', '--value', 'v', '--bogus'],
      ['secret', 'ls', '--bogus'],
      ['secret', 'rm', 'n', '--bogus'],
      ['federation', 'ls', '--bogus'],
      ['federation', 'add', 'example.com', '--bogus'],
      ['federation', 'rm', 'example.com', '--bogus'],
      ['note', 'ls', '--bogus'],
      ['note', 'get', 'p', '--bogus'],
      ['note', 'set', 'p', 'text', '--bogus'],
      ['note', 'rm', 'p', '--bogus'],
      ['feedback', 'ls', 'p', '--bogus'],
      ['feedback', 'get', 'p', 'fb_x', '--bogus'],
      ['feedback', 'submit', 'p', '--title', 't', '--detail', 'd', '--bogus'],
      ['feedback', 'vote', 'p', 'fb_x', 'up', '--bogus'],
      ['feedback', 'rm', 'p', 'fb_x', '--bogus'],
      ['discover', 'bridge', '--bogus'],
      ['work', 'ls', '--bogus'],
      ['work', 'discover', '--github', 'owner/repo', '--bogus'],
      ['work', 'remember', '4', '--github', 'owner/repo', '--goal', 'ship', '--approve', 'abc', '--bogus'],
      ['work', 'journal', '--bogus'],
      ['work', 'forget', 'id', '--bogus'],
      ['work', 'track', 'goal', 'task', '--bogus'],
      ['work', 'review', 'task', 'accepted', '--bogus'],
      ['work', 'untrack', 'task', '--bogus'],
      ['work', 'clear-unavailable', '--if-revision', '1', '--confirm', 'approval', '--bogus'],
      ['workspace', 'init', 'manager', '--bogus'],
      ['workspace', 'brief', '--bogus'],
      ['workspace', 'facts', '--bogus'],
      ['workspace', 'pin', 'tool://a/get', '--bogus'],
      ['workspace', 'call', 'tool://a/get', '--bogus'],
      ['workspace', 'material', 'context://a/spec.md', '--bogus'],
      ['workspace', 'open', 'material.json', '--bogus'],
      ['workspace', 'links', 'ls', '--bogus'],
      ['workspace', 'links', 'propose', 'a.json', 'b.json', '--if-revision', '0', '--bogus'],
      ['workspace', 'links', 'confirm', 'id', '--if-revision', '1', '--bogus'],
      ['workspace', 'links', 'remove', 'id', '--if-revision', '2', '--bogus'],
      ['workspace', 'plan', '--bogus'],
      ['workspace', 'apply', '--approve', 'test', '--bogus'],
      ['workspace', 'bind', 'bridge', '--bogus'],
      ['workspace', 'show', '--bogus'],
      ['workspace', 'unbind', '--all', '--bogus'],
      ['workspace', 'ls', '--bogus'],
      ['workspace', 'read', 'a.txt', '--bogus'],
      ['workspace', 'grep', 'pattern', '--bogus'],
      ['workspace', 'get', 'skill://team/review', '--bogus'],
      ['workspace', 'mcp', '--bogus'],
      ['activity', 'record', 'team', '--bogus'],
      ['activity', 'announce', '--source', 'pi', '--bogus'],
      ['activity', 'report', 'team', '--bogus'],
      ['activity', 'sessions', 'team', '--bogus'],
      ['activity', 'history', 'team', '--bogus'],
      ['activity', 'hooks', 'team', '--source', 'codex', '--bogus'],
      ['activity', 'clear', 'team', '--yes', '--bogus'],
      ['harness', 'ls', '--bogus'],
      ['harness', 'doctor', '--bogus'],
      ['harness', 'install', 'codex', '--bogus'],
      ['harness', 'repair', 'claude', '--bogus'],
      ['harness', 'uninstall', 'pi', '--bogus'],
      ['harness', 'run', 'codex', '--bogus'],
      ['harness', 'export', '--bogus'],
      ['agent', 'register', 'reviewer', '--bogus'],
      ['agent', 'ls', '--bogus'],
      ['agent', 'open', 'reviewer', '--bogus'],
      ['agent', 'watch', 'reviewer', '--bogus'],
      ['agent', 'heartbeat', '--bogus'],
      ['agent', 'close', '--bogus'],
      ['delegate', 'agent://reviewer', 'review', '--bogus'],
      ['task', 'ls', '--bogus'],
      ['task', 'get', 'id', '--bogus'],
      ['task', 'claim', 'id', '--bogus'],
      ['task', 'check', 'id', '--bogus'],
      ['task', 'mcp', 'id', '--bogus'],
      ['task', 'open', 'id', '--bogus'],
      ['task', 'ls-files', 'id', '--bogus'],
      ['task', 'read', 'id', 'src/index.ts', '--bogus'],
      ['task', 'grep', 'id', 'pattern', '--bogus'],
      ['task', 'complete', 'id', 'report', '--bogus'],
      ['task', 'decline', 'id', 'reason', '--bogus'],
      ['task', 'cancel', 'id', '--bogus'],
      ['assistant', 'name', 'list_calendars', '--bogus'],
      ['search', 'query', '--bogus'],
      ['ls', '--bogus'],
      ['tree', '--bogus'],
      ['help', '--bogus'],
      ['tool', 'mount', 'p', '--kind', 'mcp', '--url', 'u', '--bogus'],
      ['tool', 'auth', 'p', '--bogus'],
      ['tool', 'rm', 'p', '--bogus'],
      ['server', 'add', 'p', '--remote-url', 'u', '--bogus'],
      ['server', 'ls', '--bogus'],
      ['server', 'rm', 'p', '--bogus'],
      ['call', 'p/cmd', '--bogus'],
      ['ctx', 'ls', 'ns', '--bogus'],
      ['ctx', 'cat', 'ns', 'e', '--bogus'],
      ['ctx', 'put', 'ns', 'e', '--content', 'c', '--bogus'],
      ['ctx', 'upload', 'ns', 'e', '--file', 'photo.jpg', '--bogus'],
      ['ctx', 'patch', 'ns', 'e', '--content', 'c', '--bogus'],
      ['ctx', 'rm', 'ns', 'e', '--bogus'],
      ['ctx', 'search', 'ns', 'q', '--bogus'],
      ['ctx', 'mount', 'p', '--provider', 'storage', '--bogus'],
      ['ctx', 'unmount', 'p', '--bogus'],
      ['store', 'upload', 'photo.jpg', '--bogus'],
      ['store', 'stat', 'store://default/obj_1', '--bogus'],
      ['store', 'get', 'store://default/obj_1', '--bogus'],
      ['store', 'share', 'store://default/obj_1', '--bogus'],
      ['store', 'revoke-share', 'share_1', '--bogus'],
      ['store', 'rm', 'store://default/obj_1', '--bogus'],
      ['store', 'list', '--bogus'],
      ['skill', 'ls', 'hub', '--bogus'],
      ['skill', 'get', 'hub', 'id', '--bogus'],
      ['skill', 'search', 'hub', 'q', '--bogus'],
      ['skill', 'publish', 'hub', 'dir', '--bogus'],
      ['skill', 'rm', 'hub', 'id', '--bogus'],
      ['skill', 'mount', 'hub', '--bogus'],
      ['skill', 'unmount', 'hub', '--bogus'],
      ['connect', '--bogus'],
      ['join', '--bogus'],
      ['device', 'invite', 'build-01', '--bogus'],
      ['daemon', 'install', '--bogus'],
      ['daemon', 'status', '--bogus'],
      ['daemon', 'logs', '--bogus'],
      ['daemon', 'restart', '--bogus'],
      ['daemon', 'uninstall', '--bogus'],
      ['daemon', '_run', '--config', '/tmp/device.json', '--bogus'],
      ['device', 'ls', '--bogus'],
      ['device', 'inspect', 'M7KF-W2QP', '--bogus'],
      ['device', 'approve', 'M7KF-W2QP', '--bogus'],
      ['device', 'deny', 'M7KF-W2QP', '--bogus'],
      ['pub', 'p', '--type', 'a', '--data-file', 'f', '--bogus'],
      ['sub', 'p', '--bogus'],
      ['wait', 'p', '--bogus'],
      ['topic', 'create', 'p', '--bogus'],
      ['device', 'session', 'run', 'p', '--bogus'],
      ['device', 'session', 'wait', 'p', 's', '--bogus'],
      ['device', 'session', 'start', 'p', '--bogus'],
      ['device', 'session', 'list', 'p', '--bogus'],
      ['device', 'session', 'observe', 'p', 's', '--bogus'],
      ['device', 'session', 'stop', 'p', 's', '--bogus'],
      ['device', 'op', 'ls', 'd', '--bogus'],
      ['device', 'op', 'get', 'd', 'dop_x', '--bogus'],
      ['device', 'op', 'cancel', 'd', 'dop_x', '--bogus'],
      ['mount', 'fs', '/tmp', '--bogus'],
      ['plugin', 'install', 's', '--secret-ref', 'token', '--bogus'],
      ['plugin', 'preview', 'id', '--bogus'],
      ['plugin', 'upgrade', 'id', '--bogus'],
      ['plugin', 'rollback', 'id', '--bogus'],
      ['plugin', 'init', 'p', '--bogus'],
      ['plugin', 'dev', '--bogus'],
      ['plugin', '_dev-worker', '--bogus'],
      ['plugin', 'register', '--file', 'f', '--bogus'],
      ['plugin', 'list', '--bogus'],
      ['plugin', 'get', 'id', '--bogus'],
      ['plugin', 'update', 'id', '--file', 'f', '--bogus'],
      ['plugin', 'health', 'id', '--bogus'],
      ['plugin', 'rm', 'id', '--bogus'],
      ['integration', 'catalog', '--bogus'],
      ['integration', 'add', 'p', '--provider', 'x', '--bogus'],
      ['integration', 'auth', 'p', '--bogus'],
      ['integration', 'ls', '--bogus'],
      ['integration', 'rm', 'p', '--bogus'],
      ['sk', 'get', 'id1', '--bogus'],
      ['sk', 'update', 'id1', '--disable', '--bogus'],
      ['sk', 'disable', 'id1', '--bogus'],
      ['sk', 'enable', 'id1', '--bogus'],
    ]
    const program = buildProgram()
    const leafPaths = (command: ReturnType<typeof buildProgram>, prefix: string[] = []): string[] =>
      command.commands.flatMap(child =>
        child.commands.length > 0
          ? leafPaths(child, [...prefix, child.name()])
          : [[...prefix, child.name()].join(' ')],
      )
    const covered = cases.map((argv) => {
      let command = program
      const names: string[] = []
      for (const token of argv) {
        const child = command.commands.find(candidate =>
          candidate.name() === token || candidate.aliases().includes(token))
        if (child === undefined) break
        names.push(child.name())
        command = child
      }
      return names.join(' ')
    })
    expect(new Set(covered)).toEqual(new Set(leafPaths(program)))
    for (const argv of cases) {
      expect(await parseError(argv), `argv: ${argv.join(' ')}`).toBe('commander.unknownOption')
    }
  })
})

describe('缺 required option / positional 必须报错', () => {
  it.each([
    [['work', 'clear-unavailable', '--if-revision', '1'], 'commander.missingMandatoryOptionValue'],
    [['work', 'clear-unavailable', '--confirm', 'approval'], 'commander.missingMandatoryOptionValue'],
    [['work', 'discover'], 'commander.missingMandatoryOptionValue'],
    [['work', 'remember', '4', '--github', 'owner/repo', '--goal', 'ship'], 'commander.missingMandatoryOptionValue'],
    [['work', 'forget'], 'commander.missingArgument'],
    [['work', 'track', 'goal'], 'commander.missingArgument'],
    [['work', 'review', 'task'], 'commander.missingArgument'],
    [['work', 'untrack'], 'commander.missingArgument'],
    [['sk', 'create'], 'commander.missingMandatoryOptionValue'],
    [['tool', 'mount', 'p'], 'commander.missingMandatoryOptionValue'],
    [['ctx', 'mount', 'p'], 'commander.missingMandatoryOptionValue'],
    // call 只接受完整命令路径，不存在额外的 required option。
    [['plugin', 'register'], 'commander.missingMandatoryOptionValue'],
    [['secret', 'set'], 'commander.missingMandatoryOptionValue'],
    [['sk', 'rm'], 'commander.missingArgument'],
    [['sk', 'get'], 'commander.missingArgument'],
    [['sk', 'update'], 'commander.missingArgument'],
    [['sk', 'disable'], 'commander.missingArgument'],
    [['sk', 'enable'], 'commander.missingArgument'],
    [['secret', 'rm'], 'commander.missingArgument'],
    [['tool', 'rm'], 'commander.missingArgument'],
    [['tool', 'auth'], 'commander.missingArgument'],
    [['server', 'rm'], 'commander.missingArgument'],
    [['ctx', 'cat', 'ns'], 'commander.missingArgument'],
    [['ctx', 'rm', 'ns'], 'commander.missingArgument'],
    [['ctx', 'search', 'ns'], 'commander.missingArgument'],
    [['store', 'upload'], 'commander.missingArgument'],
    [['store', 'stat'], 'commander.missingArgument'],
    [['store', 'get'], 'commander.missingArgument'],
    [['store', 'share'], 'commander.missingArgument'],
    [['store', 'revoke-share'], 'commander.missingArgument'],
    [['store', 'rm'], 'commander.missingArgument'],
    [['skill', 'ls'], 'commander.missingArgument'],
    [['skill', 'get', 'hub'], 'commander.missingArgument'],
    [['skill', 'search', 'hub'], 'commander.missingArgument'],
    [['skill', 'publish', 'hub'], 'commander.missingArgument'],
    [['skill', 'rm', 'hub'], 'commander.missingArgument'],
    [['skill', 'unmount'], 'commander.missingArgument'],
    [['mount', 'fs'], 'commander.missingArgument'],
    [['plugin', 'get'], 'commander.missingArgument'],
    [['daemon', '_run'], 'commander.missingMandatoryOptionValue'],
  ])('%j → %s', async (argv, code) => {
    expect(await parseError(argv as string[])).toBe(code)
  })
})

describe('多余 positional / flag 缺值 / 未知子命令', () => {
  it('多余 positional 报错(citty 会静默塞进 _)', async () => {
    expect(await parseError(['connect', 'https://gw.example', 'extra'])).toBe(
      'commander.excessArguments',
    )
    expect(await parseError(['sk', 'rm', 'id1', 'id2'])).toBe('commander.excessArguments')
  })

  it('string flag 缺值报错(citty 会给空串或吞下一个 flag)', async () => {
    expect(await parseError(['connect', '--allow'])).toBe('commander.optionMissingArgument')
    expect(await parseError(['sk', 'create', '--owner'])).toBe('commander.optionMissingArgument')
  })

  it('未知子命令报错', async () => {
    expect(await parseError(['sk', 'creat'])).toBe('commander.unknownCommand')
    expect(await parseError(['ctx', 'putt', 'ns', 'e'])).toBe('commander.unknownCommand')
  })
})

describe('--no-shell 语义(commander 原生否定 flag)', () => {
  it('--no-shell + --fs → 只暴露 fs', async () => {
    const { runDeviceConnection } = await import('../src/deviceRuntime')
    const { runCli } = await import('./cliHarness')
    await runCli([
      'connect',
      '--base-url',
      'https://gw',
      '--sk',
      'tbk_x',
      '--device-id',
      'd-noshell',
      '--no-shell',
      '--fs',
      '/tmp/tb-shared-dir',
    ])
    expect(vi.mocked(runDeviceConnection)).toHaveBeenCalledWith(
      expect.objectContaining({ expose: { fs: { roots: ['/tmp/tb-shared-dir'], readOnly: false } } }),
    )
  })

  it('缺省暴露 shell(allow 默认空 = 拒绝一切)', async () => {
    const { runDeviceConnection } = await import('../src/deviceRuntime')
    const { runCli } = await import('./cliHarness')
    await runCli([
      'connect',
      '--base-url',
      'https://gw',
      '--sk',
      'tbk_x',
      '--device-id',
      'd-default',
    ])
    expect(vi.mocked(runDeviceConnection)).toHaveBeenCalledWith(
      expect.objectContaining({ expose: { shell: { allow: [] } } }),
    )
  })
})

describe('tb help 让位为业务命令', () => {
  it('buildProgram 不注册内置 help 子命令(help [path] 是节点 ~help)', () => {
    const names = buildProgram().commands.map(c => c.name())
    expect(names.filter(n => n === 'help')).toHaveLength(1)
  })
})
