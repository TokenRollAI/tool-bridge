import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  DAEMON_SERVICE,
  type DaemonDeps,
  daemonExecArgv,
  daemonLogs,
  daemonPaths,
  type DaemonPaths,
  daemonStatus,
  installDaemon,
  installJoinedDaemon,
  preflightJoinedDaemon,
  type ProcessResult,
  type ProcessRunner,
  renderSystemdUnit,
  restartDaemon,
  runDaemon,
  systemdQuote,
  uninstallDaemon,
  waitForDaemonReady,
} from '../src/daemon'
import { storePairing } from '../src/pairingCredentials'
import { runCli } from './cliHarness'

vi.mock('../src/deviceRuntime', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/deviceRuntime')>()
  return { ...mod, runDeviceConnection: vi.fn(async () => {}) }
})

function ok(stdout = ''): ProcessResult {
  return { exitCode: 0, stdout, stderr: '' }
}

const input = {
  baseUrl: 'https://tb.example',
  deviceId: 'd1',
  sk: 'tbk_test_daemon',
  expose: {},
}

let tmp: string
let paths: DaemonPaths
const oldSudoUser = process.env.SUDO_USER

beforeEach(() => {
  tmp = mkdtempSync(join(realpathSync(tmpdir()), 'tb-daemon-'))
  paths = {
    config: join(tmp, 'config', 'device.json'),
    state: join(tmp, 'config', 'state.json'),
    unit: join(tmp, 'systemd', DAEMON_SERVICE),
  }
  delete process.env.SUDO_USER
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(tmp, { recursive: true, force: true })
  if (oldSudoUser === undefined) delete process.env.SUDO_USER
  else process.env.SUDO_USER = oldSudoUser
})

function managerState(active: string, enabled: string) {
  return ok([
    `Id=${DAEMON_SERVICE}`,
    'LoadState=loaded',
    `FragmentPath=${paths.unit}`,
    `ActiveState=${active}`,
    `UnitFileState=${enabled}`,
    'DropInPaths=',
    'NeedDaemonReload=no',
  ].join('\n'))
}

function deps(runner: ProcessRunner): Partial<DaemonDeps> {
  return {
    paths,
    runner: async (exe, args, opts) => {
      const result = await runner(exe, args, opts)
      if (result.exitCode || result.stdout) return result
      if (exe === 'loginctl' && args[0] === 'show-user') return ok('no\n')
      if (exe === 'systemctl' && args[1] === 'show') {
        if (args.includes('--property=UnitPath')) return ok(`${dirname(paths.unit)} /etc/systemd/user\n`)
        return existsSync(paths.unit)
          ? managerState('active', 'enabled')
          : ok(`Id=${DAEMON_SERVICE}\nLoadState=not-found\nActiveState=inactive\nFragmentPath=\nUnitFileState=\n`)
      }
      return result
    },
    platform: 'linux',
    username: 'alice',
    getUid: () => 1000,
    interactive: false,
    execArgv: ['/usr/bin/node', '/opt/tb/dist/index.js'],
    waitForReady: async (_paths, revision) => ({
      revision,
      deviceId: 'd1',
      mountPath: 'device/d1',
      state: 'ready',
      updatedAt: new Date().toISOString(),
    }),
  }
}

describe('systemd unit', () => {
  it('只引用绝对入口与私有配置，不把 SK 写入 unit', () => {
    const unit = renderSystemdUnit(
      ['/usr/bin/node', '/opt/tool bridge/tb%entry.js'],
      '/home/alice/.config/tool-bridge/daemon/device.json',
    )
    expect(unit).toContain('Restart=always')
    expect(unit).toContain('WantedBy=default.target')
    expect(unit).toContain('"/opt/tool bridge/tb%%entry.js"')
    expect(unit).toContain('"daemon" "_run" "--config"')
    expect(unit).not.toContain('tbk_')
  })

  it('引用会阻止 systemd 展开 $/% 并拒绝控制字符', () => {
    expect(systemdQuote('/tmp/$name%id')).toBe('"/tmp/$$name%%id"')
    expect(() => systemdQuote('/tmp/a\nb')).toThrow('control character')
  })

  it('Node 入口固定 runtime + script 绝对路径', () => {
    expect(daemonExecArgv(['node', './dist/index.js'], '/usr/bin/node')).toEqual([
      '/usr/bin/node',
      join(process.cwd(), 'dist/index.js'),
    ])
  })

  it('ready 等待以同 revision 状态为准，连接错误直接失败', async () => {
    mkdirSync(join(tmp, 'config'), { recursive: true })
    writeFileSync(paths.state, JSON.stringify({
      revision: 'old',
      deviceId: 'd1',
      state: 'ready',
      updatedAt: new Date().toISOString(),
    }))
    await expect(waitForDaemonReady(paths, 'new', 5, 1)).rejects.toThrow('did not become ready')

    writeFileSync(paths.state, JSON.stringify({
      revision: 'new',
      deviceId: 'd1',
      state: 'error',
      error: 'SK rejected',
      updatedAt: new Date().toISOString(),
    }))
    await expect(waitForDaemonReady(paths, 'new', 20, 1)).rejects.toThrow('SK rejected')
  })
})

describe('daemon lifecycle', () => {
  it('install 冻结目标到 0600 配置、启用 linger 并启动用户服务', async () => {
    const calls: Array<[string, string[]]> = []
    const runner: ProcessRunner = vi.fn(async (executable, args) => {
      calls.push([executable, args])
      if (executable === 'loginctl' && args[0] === 'show-user') return ok('no\n')
      return ok()
    })
    const status = await installDaemon(
      {
        baseUrl: 'https://tb.example',
        sk: 'tbk_device_secret',
        deviceId: 'ubuntu-01',
        mountPath: 'device/ubuntu-01',
        expose: { shell: { allow: ['*'] } },
        commandProfiles: [{
          version: 1,
          path: 'ops/system',
          description: 'safe operations',
          commands: [{
            name: 'system-info',
            description: 'read system information',
            executable: '/usr/bin/uname',
            effect: 'read',
          }],
        }],
      },
      deps(runner),
    )

    const config = readFileSync(paths.config, 'utf8')
    const unit = readFileSync(paths.unit, 'utf8')
    expect(JSON.parse(config)).toMatchObject({
      baseUrl: 'https://tb.example',
      sk: 'tbk_device_secret',
      deviceId: 'ubuntu-01',
      mountPath: 'device/ubuntu-01',
      expose: { shell: { allow: ['*'] } },
      commandProfiles: [expect.objectContaining({ path: 'ops/system' })],
    })
    expect(statSync(paths.config).mode & 0o777).toBe(0o600)
    expect(unit).not.toContain('tbk_device_secret')
    expect(calls).toContainEqual(['loginctl', ['enable-linger', 'alice']])
    expect(calls).toContainEqual([
      'systemctl',
      ['--user', 'enable', DAEMON_SERVICE],
    ])
    expect(calls).toContainEqual([
      'systemctl',
      ['--user', 'restart', DAEMON_SERVICE],
    ])
    expect(status).toMatchObject({ installed: true, enabled: true, active: true })
  })

  it('linger 已开启时不重复 enable；权限失败给出 sudo 修复命令', async () => {
    const enabledRunner: ProcessRunner = vi.fn(async (executable, args) =>
      executable === 'loginctl' && args[0] === 'show-user' ? ok('yes\n') : ok())
    await installDaemon(
      {
        baseUrl: 'https://tb.example',
        sk: 'tbk_x',
        deviceId: 'd1',
        expose: { shell: { allow: ['echo'] } },
      },
      deps(enabledRunner),
    )
    expect(vi.mocked(enabledRunner).mock.calls).not.toContainEqual([
      'loginctl',
      ['enable-linger', 'alice'],
    ])

    rmSync(tmp, { recursive: true, force: true })
    const deniedRunner: ProcessRunner = vi.fn(async (executable, args) => {
      if (executable === 'loginctl' && args[0] === 'show-user') return ok('no\n')
      if (executable === 'loginctl') return { exitCode: 1, stdout: '', stderr: 'denied' }
      return ok()
    })
    await expect(installDaemon(
      {
        baseUrl: 'https://tb.example',
        sk: 'tbk_x',
        deviceId: 'd1',
        expose: { shell: { allow: ['echo'] } },
      },
      deps(deniedRunner),
    )).rejects.toThrow('sudo loginctl enable-linger alice')
    expect(existsSync(paths.config)).toBe(false)
  })

  it('交互终端下用固定 sudo loginctl 命令完成一次性 linger 授权', async () => {
    const runner: ProcessRunner = vi.fn(async (executable, args) => {
      if (executable === 'loginctl' && args[0] === 'show-user') return ok('no\n')
      if (executable === 'loginctl') return { exitCode: 1, stdout: '', stderr: 'denied' }
      return ok()
    })
    await installDaemon(
      {
        baseUrl: 'https://tb.example',
        sk: 'tbk_x',
        deviceId: 'd1',
        expose: { shell: { allow: ['echo'] } },
      },
      { ...deps(runner), interactive: true },
    )
    expect(vi.mocked(runner).mock.calls).toContainEqual([
      'sudo',
      ['loginctl', 'enable-linger', 'alice'],
      { inherit: true },
    ])
  })

  it('status/restart/uninstall 幂等且不删除 login profile', async () => {
    const runner: ProcessRunner = vi.fn(async () => ok())
    await installDaemon(
      {
        baseUrl: 'https://tb.example',
        sk: 'tbk_x',
        deviceId: 'd1',
        expose: { shell: { allow: ['echo'] } },
      },
      deps(runner),
    )
    const restarted = await restartDaemon(deps(runner))
    expect(restarted.active).toBe(true)
    expect(vi.mocked(runner).mock.calls.some(call =>
      call[0] === 'systemctl'
      && JSON.stringify(call[1]) === JSON.stringify(['--user', 'restart', DAEMON_SERVICE]),
    )).toBe(true)

    const removed = await uninstallDaemon(deps(runner))
    expect(removed).toEqual({ removed: true })
    expect(await daemonStatus(deps(runner))).toEqual({
      installed: false,
      enabled: false,
      active: false,
      connection: 'unknown',
    })
    expect(await uninstallDaemon(deps(runner))).toEqual({ removed: false })
  })

  it('重复 install 会 restart 已 active 服务，失败更新会恢复旧配置', async () => {
    const runner: ProcessRunner = vi.fn(async () => ok())
    await installDaemon(
      {
        baseUrl: 'https://old.example',
        sk: 'tbk_old',
        deviceId: 'd1',
        expose: { shell: { allow: ['echo'] } },
      },
      deps(runner),
    )
    const oldConfig = readFileSync(paths.config, 'utf8')
    const restartBefore = vi.mocked(runner).mock.calls.filter(
      call => call[0] === 'systemctl' && call[1][1] === 'restart',
    ).length

    await expect(installDaemon(
      {
        baseUrl: 'https://old.example',
        sk: 'tbk_new',
        deviceId: 'd1',
        expose: { shell: { allow: ['echo'] } },
      },
      {
        ...deps(runner),
        waitForReady: async () => {
          throw new Error('not ready')
        },
      },
    )).rejects.toThrow('not ready')
    expect(readFileSync(paths.config, 'utf8')).toBe(oldConfig)
    const restartAfter = vi.mocked(runner).mock.calls.filter(
      call => call[0] === 'systemctl' && call[1][1] === 'restart',
    ).length
    // 新 revision restart 一次，rollback 后旧 revision 再 restart 一次。
    expect(restartAfter - restartBefore).toBe(2)
  })

  it('status 区分 inactive 与 systemd user bus 故障', async () => {
    const okRunner: ProcessRunner = vi.fn(async (executable, args) => {
      if (executable === 'loginctl' && args[0] === 'show-user') return ok('yes\n')
      return ok()
    })
    await installDaemon(
      {
        baseUrl: 'https://tb.example',
        sk: 'tbk_x',
        deviceId: 'd1',
        expose: { shell: { allow: ['echo'] } },
      },
      deps(okRunner),
    )
    const busDown: ProcessRunner = vi.fn(async () => ({
      exitCode: 1,
      stdout: '',
      stderr: 'Failed to connect to bus',
    }))
    await expect(daemonStatus(deps(busDown))).rejects.toThrow('Failed to connect to bus')
  })

  it('非 Linux 与 sudo/root 安装 fail closed', async () => {
    const runner: ProcessRunner = vi.fn(async () => ok())
    await expect(installDaemon(
      {
        baseUrl: 'https://tb.example',
        sk: 'tbk_x',
        deviceId: 'd1',
        expose: { shell: { allow: [] } },
      },
      { ...deps(runner), platform: 'darwin' },
    )).rejects.toThrow('Linux with systemd only')
    await expect(installDaemon(input, { ...deps(runner), getUid: () => 0 })).rejects.toThrow('--system')
    await expect(installDaemon(input, { ...deps(runner), system: true })).rejects.toThrow('requires root')
    process.env.SUDO_USER = 'alice'
    await expect(installDaemon(input, deps(runner))).rejects.toThrow('without sudo')
    expect(runner).not.toHaveBeenCalled()
  })
})

describe('daemon run', () => {
  it('从私有配置启动连接，并只把非敏感状态写入 state 文件', async () => {
    const { runDeviceConnection } = await import('../src/deviceRuntime')
    const config = {
      version: 1,
      revision: 'rev-1',
      baseUrl: 'https://tb.example',
      sk: 'tbk_never_in_state',
      deviceId: 'd1',
      mountPath: 'device/d1',
      expose: { shell: { allow: ['echo'] } },
      commandProfiles: [{
        version: 1,
        path: 'ops/system',
        description: 'safe operations',
        commands: [{
          name: 'system-info',
          description: 'read system information',
          executable: '/usr/bin/uname',
          effect: 'read',
        }],
      }],
    }
    mkdirSync(dirname(paths.config), { mode: 0o700 })
    mkdirSync(dirname(paths.unit))
    writeFileSync(paths.unit, renderSystemdUnit(['/opt/tb'], paths.config))
    writeFileSync(paths.config, JSON.stringify(config), { mode: 0o600 })
    vi.mocked(runDeviceConnection).mockImplementationOnce(async (opts) => {
      opts.onReady?.('device/d1')
    })

    await runDaemon(paths.config, deps(async () => ok()))
    expect(vi.mocked(runDeviceConnection)).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: 'https://tb.example',
        sk: 'tbk_never_in_state',
        deviceId: 'd1',
        commandProfiles: [expect.objectContaining({ path: 'ops/system' })],
      }),
    )
    const state = readFileSync(paths.state, 'utf8')
    expect(JSON.parse(state)).toMatchObject({
      revision: 'rev-1',
      state: 'ready',
      mountPath: 'device/d1',
    })
    expect(state).not.toContain('tbk_never_in_state')
    vi.mocked(runDeviceConnection).mockRejectedValueOnce(new Error('rejected ' + config.sk))
    await expect(runDaemon(paths.config, deps(async () => ok()))).rejects.toThrow('rejected [redacted]')
    expect(readFileSync(paths.state, 'utf8')).not.toContain(config.sk)
  })
})

describe('daemon command safety UX', () => {
  it(`非交互 --allow '*' 必须显式 --yes`, async () => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    process.exitCode = 0
    await runCli([
      'daemon',
      'install',
      '--base-url',
      'https://tb.example',
      '--sk',
      'tbk_device',
      '--device-id',
      'd1',
      '--allow',
      '*',
    ])
    expect(stderr.mock.calls.map(call => String(call[0])).join('')).toContain('pass --yes')
    expect(process.exitCode).toBe(1)
    process.exitCode = 0
  })

  it('CLI 显式 --system 复用长期配对，--yes 单独使用不能选择系统服务', async () => {
    vi.stubEnv('XDG_CONFIG_HOME', tmp)
    vi.stubEnv('TB_SK', undefined)
    vi.stubEnv('TB_BASE_URL', undefined)
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    storePairing({ origin: input.baseUrl, deviceId: input.deviceId, secret: input.sk, keyId: crypto.randomUUID() })
    const install = vi.spyOn(await import('../src/daemon'), 'installDaemon').mockResolvedValue({
      installed: true, active: true, enabled: true, connection: 'ready',
    })
    const args = ['daemon', 'install', '--device-id', input.deviceId, '--yes']
    await runCli(args)
    await runCli([...args, '--system'])
    expect(install).toHaveBeenNthCalledWith(1, input, { system: false })
    expect(install).toHaveBeenNthCalledWith(2, input, { system: true })
    expect(stdout.mock.calls.flat().join('')).not.toContain(input.sk)
  })
})

function systemDeps(runner: ProcessRunner) {
  const binary = join(tmp, 'installer-tb')
  writeFileSync(binary, 'standalone test binary', { mode: 0o700 })
  return { ...deps(runner), getUid: () => 0, execArgv: [binary] }
}

describe('joined daemon and Linux system services', () => {
  it('用户 unit 遵循 XDG，兼容旧 HOME 路径，系统路径不受会话环境影响', () => {
    vi.stubEnv('HOME', tmp)
    const xdg = join(tmp, 'custom')
    vi.stubEnv('XDG_CONFIG_HOME', xdg)
    const user = daemonPaths(false)
    expect(user.unit).toBe(join(xdg, 'systemd/user', DAEMON_SERVICE))
    expect(user.config).toBe(join(xdg, 'tool-bridge/daemon/device.json'))
    const legacy = join(tmp, '.config/systemd/user', DAEMON_SERVICE)
    mkdirSync(dirname(legacy), { recursive: true })
    mkdirSync(dirname(user.config), { recursive: true })
    writeFileSync(legacy, '')
    writeFileSync(user.config, '')
    expect(daemonPaths(false).unit).toBe(legacy)
    expect(daemonPaths(true).unit).toBe('/etc/systemd/system/' + DAEMON_SERVICE)
    expect(daemonPaths(true).config).toBe('/var/lib/tool-bridge/daemon/device.json')
  })

  it('用户会话总线不可用、管理器不搜索目标目录或 linger 未知时预检停止', async () => {
    const runner = vi.fn<ProcessRunner>(async () => ok())
    const options = deps(runner)
    runner.mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: 'Failed to connect to bus' })
    await expect(preflightJoinedDaemon(input, options)).rejects.toThrow('login session')
    runner.mockImplementation(async (_, args) => args.includes('--property=UnitPath')
      ? ok('/home/alice/.config/systemd/user /etc/systemd/user')
      : ok())
    await expect(preflightJoinedDaemon(input, options)).rejects.toThrow('XDG_CONFIG_HOME')
    runner.mockImplementation(async exe => exe === 'loginctl' ? ok('unknown') : ok())
    await expect(preflightJoinedDaemon(input, options)).rejects.toThrow('linger state')
    expect(runner.mock.calls.every(([, args]) => args[1] === 'show' || args[0] === 'show-user')).toBe(true)
    expect(existsSync(paths.config)).toBe(false)
  })

  it.each([true, false])('已安装服务拒绝 manager 别名、路径偏移、过期和覆盖配置，system=%s', async (system) => {
    const runner = vi.fn<ProcessRunner>(async () => ok())
    const options = system ? systemDeps(runner) : deps(runner)
    await installJoinedDaemon(input, options)
    const original = readFileSync(paths.config, 'utf8')
    const loaded = managerState('inactive', 'disabled').stdout
    runner.mockClear()
    for (const state of [
      loaded.replace(DAEMON_SERVICE, 'unrelated.service'),
      loaded.replace(paths.unit, '/etc/other.service'),
      loaded.replace('NeedDaemonReload=no', 'NeedDaemonReload=yes'),
      loaded.replace('DropInPaths=', 'DropInPaths=/run/override.conf'),
      loaded.replace('inactive', 'deactivating'),
      loaded.replace('disabled', 'masked'),
    ]) {
      runner.mockResolvedValueOnce(ok(state))
      await expect(installJoinedDaemon(input, options)).rejects.toThrow(/conflicting|snapshot/)
    }
    expect(runner.mock.calls.every(([, args]) => args[1] === 'show')).toBe(true)
    expect(readFileSync(paths.config, 'utf8')).toBe(original)
  })

  it.each([
    { system: true, active: false, enabled: false },
    { system: true, active: false, enabled: true },
    { system: false, active: true, enabled: false },
    { system: false, active: true, enabled: true },
    { system: false, active: false, enabled: false },
  ])('更新失败恢复文件和独立状态 $system / active=$active / enabled=$enabled', async (before) => {
    const runner = vi.fn<ProcessRunner>(async () => ok())
    const options = before.system ? systemDeps(runner) : deps(runner)
    await installJoinedDaemon(input, options)
    const original = readFileSync(paths.config, 'utf8')
    const originalUnit = readFileSync(paths.unit, 'utf8')
    chmodSync(paths.unit, 0o600)
    writeFileSync(paths.state, 'old state', { mode: 0o600 })
    let { active, enabled } = before
    let linger = before.enabled
    const starts: string[] = []
    runner.mockImplementation(async (exe, args) => {
      if (exe === 'loginctl') {
        if (args[0] === 'show-user') return ok(linger ? 'yes' : 'no')
        linger = args[0] === 'enable-linger'
        return ok()
      }
      if (args[1] === 'show') return managerState(active ? 'active' : 'inactive', enabled ? 'enabled' : 'disabled')
      if (args[1] === 'enable') enabled = true
      if (args[1] === 'disable') enabled = false
      if (args[1] === 'stop') {
        active = false
        writeFileSync(paths.state, 'stopped')
      }
      if (args[1] === 'restart') {
        active = true
        starts.push(JSON.parse(readFileSync(paths.config, 'utf8')).sk)
      }
      return ok()
    })
    await expect(installJoinedDaemon({ ...input, sk: 'new' }, {
      ...options,
      waitForReady: async () => { throw new Error('not ready') },
    })).rejects.toThrow('Previous daemon configuration restored')
    expect(starts).toEqual(before.active ? ['new', input.sk] : ['new'])
    expect({ active, enabled, linger }).toEqual({ active: before.active, enabled: before.enabled, linger: before.enabled })
    expect(readFileSync(paths.config, 'utf8')).toBe(original)
    expect(readFileSync(paths.state, 'utf8')).toBe('old state')
    expect(readFileSync(paths.unit, 'utf8')).toBe(originalUnit)
    expect(statSync(paths.unit).mode & 0o777).toBe(0o600)
  })

  it('linger 授权期间出现冲突，回退 linger 且不改写其他服务', async () => {
    mkdirSync(dirname(paths.unit))
    const runner = vi.fn<ProcessRunner>(async (_, args) => {
      if (args[0] === 'enable-linger') writeFileSync(paths.unit, 'unrelated')
      return ok()
    })
    await expect(installJoinedDaemon(input, deps(runner))).rejects.toThrow('conflicting systemd unit')
    expect(runner.mock.calls.at(-1)?.[1]).toEqual(['disable-linger', 'alice'])
    expect(readFileSync(paths.unit, 'utf8')).toBe('unrelated')
    expect(existsSync(paths.config)).toBe(false)
  })

  it('首次用户安装接受 not-found 的退出码 4，启动失败撤销服务、文件与本次 linger', async () => {
    const runner = vi.fn<ProcessRunner>(async (_, args) => {
      if (args[1] === 'show' && args.includes(DAEMON_SERVICE) && !existsSync(paths.unit)) {
        return { exitCode: 4, stdout: `Id=${DAEMON_SERVICE}\nLoadState=not-found\nActiveState=inactive\n`, stderr: '' }
      }
      if (args[1] === 'restart') return { exitCode: 1, stdout: '', stderr: 'start failed' }
      return ok()
    })
    await expect(installJoinedDaemon(input, deps(runner))).rejects.toThrow('Daemon installation rolled back')
    expect(runner.mock.calls.slice(-4).map(([, args]) => args)).toEqual([
      ['--user', 'stop', DAEMON_SERVICE],
      ['--user', 'disable', DAEMON_SERVICE],
      ['--user', 'daemon-reload'],
      ['disable-linger', 'alice'],
    ])
    for (const path of Object.values(paths)) expect(existsSync(path)).toBe(false)
  })

  it('enable 部分失败时撤销自启，无需启动旧进程；回滚错误不阻断文件与 linger 恢复', async () => {
    const runner = vi.fn<ProcessRunner>(async () => ok())
    const options = deps(runner)
    await installJoinedDaemon(input, options)
    const original = readFileSync(paths.config, 'utf8')
    runner.mockClear()
    runner.mockImplementation(async (_, args) => {
      if (args[1] === 'show') return managerState('inactive', 'disabled')
      if (['enable', 'disable'].includes(args[1]!)) return { exitCode: 1, stdout: '', stderr: 'denied' }
      return ok()
    })
    await expect(installJoinedDaemon(input, options)).rejects.toThrow(/Rollback incomplete: .*disable/)
    expect(runner.mock.calls.some(([, args]) => args[1] === 'restart')).toBe(false)
    expect(runner.mock.calls.at(-1)?.[1]).toEqual(['disable-linger', 'alice'])
    expect(readFileSync(paths.config, 'utf8')).toBe(original)
  })

  it('root 显式安装后以系统身份管理，保留私有副本，不改变 systemd 目录权限', async () => {
    const runner = vi.fn<ProcessRunner>(async () => ok())
    const options = systemDeps(runner)
    process.env.SUDO_USER = 'alice'
    expect(daemonPaths(true).unit).toBe('/etc/systemd/system/' + DAEMON_SERVICE)
    expect(daemonPaths(true).config).toBe('/var/lib/tool-bridge/daemon/device.json')
    mkdirSync(dirname(paths.unit), { mode: 0o755 })
    chmodSync(dirname(paths.unit), 0o755)
    await preflightJoinedDaemon(input, options)
    expect(existsSync(paths.config)).toBe(false)
    expect(runner.mock.calls.map(call => call[1][1])).toEqual(['show'])
    await installDaemon({ ...input, expose: { runAs: 'root', shell: { allow: ['echo'] } } }, { ...options, system: true })
    const unit = readFileSync(paths.unit, 'utf8')
    const [binary] = JSON.parse(readFileSync(paths.config, 'utf8')).execArgv
    expect(dirname(binary)).toBe(dirname(paths.config))
    expect(unit).toContain('User=root')
    expect(unit).toContain('WantedBy=multi-user.target')
    expect(unit).toContain(`ExecStart="${binary}" "daemon" "_run" "--config" "${paths.config}"`)
    expect(unit).not.toContain('node')
    expect(unit).not.toContain('installer-tb')
    expect(unit).not.toContain(input.sk)
    expect(statSync(dirname(paths.unit)).mode & 0o777).toBe(0o755)
    expect(statSync(dirname(paths.config)).mode & 0o777).toBe(0o700)
    expect(statSync(paths.config).mode & 0o777).toBe(0o600)
    expect(statSync(binary).mode & 0o777).toBe(0o700)
    rmSync(options.execArgv[0]!)
    expect(readFileSync(binary, 'utf8')).toBe('standalone test binary')
    const { runDeviceConnection } = await import('../src/deviceRuntime')
    vi.mocked(runDeviceConnection).mockImplementationOnce(async opts => opts.onReady?.('device/d1'))
    await runDaemon(paths.config, options)
    expect(await daemonStatus(options)).toMatchObject({ installed: true, active: true, connection: 'ready' })
    await daemonLogs({ follow: true, lines: 20 }, options)
    await restartDaemon(options)
    expect(await uninstallDaemon(options)).toEqual({ removed: true })
    expect(existsSync(binary)).toBe(false)
    expect(await uninstallDaemon(options)).toEqual({ removed: false })
    expect(runner.mock.calls.every(([exe, args]) => ['systemctl', 'journalctl'].includes(exe) && args[0] === '--system')).toBe(true)
    expect(runner.mock.calls).toContainEqual(['journalctl', ['--system', '--unit', DAEMON_SERVICE, '--lines', '20', '--follow'], { inherit: true }])
    expect(runner.mock.calls).toContainEqual(['systemctl', ['--system', 'disable', '--now', DAEMON_SERVICE], undefined])
    expect(JSON.stringify(runner.mock.calls)).not.toContain(input.sk)
  })

  it('普通用户 join 保留 user scope 和 linger，root join 自动选择 system', async () => {
    const runner = vi.fn<ProcessRunner>(async () => ok())
    await preflightJoinedDaemon(input, deps(runner))
    expect(runner.mock.calls.some(([, args]) => args[0] === 'enable-linger')).toBe(false)
    await installJoinedDaemon(input, deps(runner))
    expect(runner.mock.calls.some(([, args]) => args[0] === 'enable-linger')).toBe(true)
    expect(runner.mock.calls.some(([, args]) => args[0] === '--user')).toBe(true)
    await uninstallDaemon(deps(runner))
    runner.mockClear()
    await installJoinedDaemon(input, systemDeps(runner))
    expect(runner.mock.calls.every(([, args]) => args[0] === '--system')).toBe(true)
  })

  it('平台、有效 UID、manager 和目标冲突都在消费码之前检查，安装时再次检查', async () => {
    const runner = vi.fn<ProcessRunner>(async () => ok())
    const options = systemDeps(runner)
    await expect(preflightJoinedDaemon(input, { ...options, platform: 'darwin' })).rejects.toThrow('Linux')
    await expect(preflightJoinedDaemon(input, { ...options, getUid: () => undefined })).rejects.toThrow('effective')
    runner.mockResolvedValueOnce({ exitCode: 1, stderr: 'Failed to connect to bus', stdout: '' })
    await expect(preflightJoinedDaemon(input, options)).rejects.toThrow('connect to bus')
    await preflightJoinedDaemon(input, options)
    await installJoinedDaemon(input, options)
    const original = readFileSync(paths.config, 'utf8')
    runner.mockClear()
    for (const target of [{ ...input, deviceId: 'other' }, { ...input, baseUrl: 'https://other.example' }]) {
      await expect(preflightJoinedDaemon(target, options)).rejects.toThrow('different device or gateway')
      await expect(installJoinedDaemon(target, options)).rejects.toThrow('different device or gateway')
    }
    expect(readFileSync(paths.config, 'utf8')).toBe(original)
    expect(runner).not.toHaveBeenCalled()
  })

  it('拒绝接管同名 vendor unit、覆盖配置、软链接及非本服务的 unit', async () => {
    const runner = vi.fn<ProcessRunner>(async () => ok())
    const options = systemDeps(runner)
    for (const state of ['LoadState=loaded\nFragmentPath=/usr/lib/systemd/system/other.service',
      'LoadState=masked', 'LoadState=not-found\nDropInPaths=/etc/override.conf']) {
      runner.mockResolvedValueOnce(ok(state))
      await expect(preflightJoinedDaemon(input, options)).rejects.toThrow('conflicting systemd unit')
    }
    mkdirSync(dirname(paths.unit))
    symlinkSync(join(tmp, 'unrelated'), paths.unit)
    await expect(installJoinedDaemon(input, options)).rejects.toThrow('unsafe daemon file')
    rmSync(paths.unit)
    await installJoinedDaemon(input, options)
    writeFileSync(paths.unit, '[Service]\nExecStart=/bin/other\n')
    runner.mockClear()
    await expect(installJoinedDaemon(input, options)).rejects.toThrow('modified service')
    await expect(uninstallDaemon(options)).rejects.toThrow('modified service')
    await expect(restartDaemon(options)).rejects.toThrow('modified service')
    expect(readFileSync(paths.unit, 'utf8')).toContain('/bin/other')
    expect(runner).not.toHaveBeenCalled()
  })

  it('预检期间出现同名服务时不会覆盖或停用它', async () => {
    mkdirSync(dirname(paths.unit))
    const runner = vi.fn<ProcessRunner>(async () => {
      writeFileSync(paths.unit, 'unrelated')
      return ok(`Id=${DAEMON_SERVICE}\nLoadState=not-found\nActiveState=inactive`)
    })
    await expect(installJoinedDaemon(input, systemDeps(runner))).rejects.toThrow('conflicting daemon')
    expect(readFileSync(paths.unit, 'utf8')).toBe('unrelated')
    expect(existsSync(paths.config)).toBe(false)
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it('reload 期间同一路径被换成其他 unit，拒绝启用且回滚不会覆盖它', async () => {
    const runner = vi.fn<ProcessRunner>(async (_, args) => {
      if (args[1] === 'daemon-reload' && existsSync(paths.config)) writeFileSync(paths.unit, 'unrelated')
      return ok()
    })
    await expect(installJoinedDaemon(input, systemDeps(runner))).rejects.toThrow('Rollback incomplete')
    expect(readFileSync(paths.unit, 'utf8')).toBe('unrelated')
    expect(existsSync(paths.config)).toBe(false)
    expect(runner.mock.calls.every(([, args]) => args[1] === 'show' || args[1] === 'daemon-reload')).toBe(true)
  })

  it('root 拒绝任意配置、权限过宽、运行身份不符与暴露 daemon 私有目录', async () => {
    const options = systemDeps(async () => ok())
    await expect(runDaemon('/tmp/untrusted.json', options)).rejects.toThrow('unexpected system')
    await expect(installJoinedDaemon({ ...input, expose: { runAs: 'user' } }, options)).rejects.toThrow('runtime user')
    await expect(installJoinedDaemon({ ...input, expose: { fs: { roots: [tmp] } } }, options)).rejects.toThrow('cannot expose')
    await installJoinedDaemon(input, options)
    chmodSync(paths.config, 0o644)
    await expect(runDaemon(paths.config, options)).rejects.toThrow('unsafe daemon file')
    await expect(preflightJoinedDaemon(input, options)).rejects.toThrow('unsafe daemon file')
  })

  it('首次失败清理安装，更新失败恢复可执行文件与旧配置，重试后清理旧副本', async () => {
    const options = systemDeps(async () => ok())
    const failing = {
      ...options,
      waitForReady: async () => {
        throw new Error('registration failed')
      },
    }
    await expect(installJoinedDaemon(input, failing)).rejects.toThrow('tb daemon install --system')
    expect(existsSync(paths.config)).toBe(false)
    expect(existsSync(paths.unit)).toBe(false)
    await installJoinedDaemon(input, options)
    const previous = readFileSync(paths.config, 'utf8')
    const [old] = JSON.parse(previous).execArgv
    await expect(installJoinedDaemon(input, failing)).rejects.toThrow('Previous daemon configuration restored')
    expect(readFileSync(paths.config, 'utf8')).toBe(previous)
    expect(readFileSync(paths.unit, 'utf8')).toContain(old)
    expect(existsSync(old)).toBe(true)
    await installJoinedDaemon(input, options)
    expect(existsSync(old)).toBe(false)
  })
})
