import type { StructuredCommandProfile } from '@tool-bridge/core/node'
import type { DeviceExpose } from '@tool-bridge/core'
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import { homedir, userInfo } from 'node:os'
import { spawn } from 'node:child_process'
import lockfile from 'proper-lockfile'
import { assertSafeExposureRoot, configDir, DAEMON_SERVICE, SYSTEM_DAEMON_DIR, SYSTEM_DAEMON_UNIT } from './config'
import { runDeviceConnection } from './deviceRuntime'
import { CliError } from './http'

export { DAEMON_SERVICE }

export interface DaemonConfig {
  baseUrl: string
  commandProfiles?: StructuredCommandProfile[]
  deviceId: string
  execArgv?: string[]
  expose: DeviceExpose
  mountPath?: string
  projects?: boolean
  revision: string
  shellSessionPath?: string
  sk: string
  version: 1
}

export type DaemonConnectionState = 'connecting' | 'ready' | 'reconnecting' | 'error'

export interface DaemonState {
  deviceId: string
  error?: string
  mountPath?: string
  revision: string
  state: DaemonConnectionState
  updatedAt: string
}

export interface DaemonPaths {
  config: string
  state: string
  unit: string
}

export interface ProcessResult {
  exitCode: number
  stderr: string
  stdout: string
}

export type ProcessRunner = (
  executable: string,
  args: string[],
  opts?: { inherit?: boolean },
) => Promise<ProcessResult>

export interface DaemonInstallInput {
  baseUrl: string
  commandProfiles?: StructuredCommandProfile[]
  deviceId: string
  expose: DeviceExpose
  mountPath?: string
  projects?: boolean
  shellSessionPath?: string
  sk: string
}

export interface DaemonStatus {
  active: boolean
  connection: DaemonConnectionState | 'unknown'
  deviceId?: string
  enabled: boolean
  installed: boolean
  mountPath?: string
}

export interface DaemonDeps {
  execArgv: string[]
  getUid: () => number | undefined
  interactive: boolean
  paths: DaemonPaths
  platform: NodeJS.Platform
  runner: ProcessRunner
  system: boolean
  username: string
  waitForReady: (paths: DaemonPaths, revision: string) => Promise<DaemonState>
}

function atomicWrite(path: string, content: string, mode: number): void {
  // The unit lives in a shared systemd directory. Never chmod its parent.
  writeFileAtomic.sync(path, content, { mode })
}

function writeUnit(path: string, unit: string, updating: boolean) {
  if (updating) return atomicWrite(path, unit, 0o644)
  // Publish a complete new unit without replacing a file created during preflight.
  const staged = path + '.' + crypto.randomUUID()
  try {
    atomicWrite(staged, unit, 0o644)
    linkSync(staged, path)
  } finally {
    rmSync(staged, { force: true })
  }
}

function parseJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    // JSON.parse errors can include part of the credential.
    throw new CliError(`cannot read daemon file "${path}"`)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertDaemonConfig(value: unknown): asserts value is DaemonConfig {
  if (!isRecord(value)
    || value.version !== 1
    || (value.execArgv !== undefined && (!Array.isArray(value.execArgv)
      || !value.execArgv.every(arg => typeof arg === 'string' && isAbsolute(arg))))
    || typeof value.baseUrl !== 'string'
    || typeof value.sk !== 'string' || !value.sk
    || typeof value.deviceId !== 'string'
    || typeof value.revision !== 'string'
    || (value.shellSessionPath !== undefined && typeof value.shellSessionPath !== 'string')
    || !isRecord(value.expose)
    || (value.projects !== undefined && typeof value.projects !== 'boolean')
    || (value.commandProfiles !== undefined && !Array.isArray(value.commandProfiles))
    || (value.mountPath !== undefined && typeof value.mountPath !== 'string')) {
    throw new CliError('invalid daemon config')
  }
}

function parseState(path: string): DaemonState | undefined {
  if (!existsSync(path)) return undefined
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as unknown
    if (!isRecord(value)
      || typeof value.revision !== 'string'
      || typeof value.deviceId !== 'string'
      || typeof value.state !== 'string'
      || typeof value.updatedAt !== 'string') return undefined
    if (!['connecting', 'ready', 'reconnecting', 'error'].includes(value.state)) return undefined
    return value as unknown as DaemonState
  } catch {
    return undefined
  }
}

function userUnitPath(daemonDir: string): string {
  const unit = join(dirname(configDir()), 'systemd', 'user', DAEMON_SERVICE)
  // Older installations always wrote the unit under HOME, even with a custom config.
  const legacy = join(homedir(), '.config', 'systemd', 'user', DAEMON_SERVICE)
  if (legacy !== unit && existsSync(join(daemonDir, 'device.json'))
    && !lstatSync(unit, { throwIfNoEntry: false }) && existsSync(legacy)) return legacy
  return unit
}

export function daemonPaths(system = process.geteuid?.() === 0): DaemonPaths {
  // A system service must not depend on the invoking sudo user's HOME or XDG_CONFIG_HOME.
  const daemonDir = system ? SYSTEM_DAEMON_DIR : join(configDir(), 'daemon')
  return {
    config: join(daemonDir, 'device.json'),
    state: join(daemonDir, 'state.json'),
    unit: system ? SYSTEM_DAEMON_UNIT : userUnitPath(daemonDir),
  }
}

/** systemd ExecStart 参数引用：不经 shell，并阻止 $/%% 被二次展开。 */
export function systemdQuote(value: string): string {
  if (/[\0\n\r]/.test(value)) throw new CliError('daemon executable path contains a control character')
  return `"${value
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('$', () => '$$')
    .replaceAll('%', () => '%%')}"`
}

export function daemonExecArgv(argv = process.argv, execPath = process.execPath): string[] {
  // 官方 Bun 形态是 build:binary 生成的独立可执行文件；service 直接重启该文件。
  const entry = argv[1]
  if (process.versions.bun && entry?.startsWith('/$bunfs/')) return [execPath]
  if (!entry) throw new CliError('cannot determine the tb CLI entrypoint for systemd')
  return [execPath, isAbsolute(entry) ? entry : resolve(entry)]
}

export function renderSystemdUnit(execArgv: string[], configPath: string, system = false): string {
  const command = [...execArgv, 'daemon', '_run', '--config', configPath]
    .map(systemdQuote)
    .join(' ')
  return `[Unit]
Description=Tool Bridge device connector
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
${system ? 'User=root\nUMask=0077\n' : ''}WorkingDirectory=%h
ExecStart=${command}
Restart=always
RestartSec=5s
KillSignal=SIGTERM
KillMode=control-group
TimeoutStopSec=15s
SendSIGKILL=yes

[Install]
WantedBy=${system ? 'multi-user.target' : 'default.target'}
`
}

export const defaultProcessRunner: ProcessRunner = async (executable, args, opts = {}) =>
  await new Promise<ProcessResult>((resolvePromise, rejectPromise) => {
    const child = spawn(executable, args, {
      stdio: opts.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    if (!opts.inherit) {
      child.stdout?.on('data', chunk => stdout.push(Buffer.from(chunk)))
      child.stderr?.on('data', chunk => stderr.push(Buffer.from(chunk)))
    }
    child.once('error', rejectPromise)
    child.once('close', code => resolvePromise({
      exitCode: code ?? -1,
      stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8'),
    }))
  })

export async function waitForDaemonReady(
  paths: DaemonPaths,
  revision: string,
  timeoutMs = 15_000,
  intervalMs = 250,
): Promise<DaemonState> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const state = parseState(paths.state)
    if (state?.revision === revision) {
      if (state.state === 'ready') return state
      if (state.state === 'error') {
        throw new CliError(`daemon connection failed: ${state.error ?? 'unknown error'}`)
      }
    }
    await new Promise<void>(resolvePromise => setTimeout(resolvePromise, intervalMs))
  }
  throw new CliError(
    `daemon service started but did not become ready within ${Math.round(timeoutMs / 1000)}s; run \`tb daemon logs\``,
  )
}

function resolveDeps(overrides: Partial<DaemonDeps>, installing = false): DaemonDeps {
  const platform = overrides.platform ?? process.platform
  if (platform !== 'linux') throw new CliError('tb daemon currently supports Linux with systemd only')
  const getUid = overrides.getUid ?? (() => process.geteuid?.())
  const uid = getUid()
  if (uid === undefined) throw new CliError('cannot determine the effective Linux user')
  const system = uid === 0
  if (installing && system && !overrides.system) {
    throw new CliError('root must explicitly opt in with `tb daemon install --system`')
  }
  if (!system && overrides.system) throw new CliError('--system requires root')
  if (!system && process.env.SUDO_USER) throw new CliError('run tb daemon as the target user without sudo')
  return {
    system, platform, getUid,
    paths: overrides.paths ?? daemonPaths(system),
    username: overrides.username ?? userInfo().username,
    interactive: overrides.interactive ?? Boolean(process.stdin.isTTY && process.stderr.isTTY),
    execArgv: overrides.execArgv ?? daemonExecArgv(),
    runner: overrides.runner ?? defaultProcessRunner,
    waitForReady: overrides.waitForReady ?? waitForDaemonReady,
  }
}

function scoped(deps: DaemonDeps, ...args: string[]): string[] {
  return [deps.system ? '--system' : '--user', ...args]
}

function commandError(executable: string, args: string[], result: ProcessResult): CliError {
  const detail = result.stderr.trim() || result.stdout.trim()
  const suffix = detail ? `: ${detail}` : ''
  return new CliError(`${executable} ${args.join(' ')} failed (exit ${result.exitCode})${suffix}`)
}

async function requiredRun(
  runner: ProcessRunner,
  executable: string,
  args: string[],
  opts?: { inherit?: boolean },
): Promise<ProcessResult> {
  let result: ProcessResult
  try {
    result = await runner(executable, args, opts)
  } catch (error) {
    throw new CliError(`cannot run ${executable}: ${(error as Error).message}`)
  }
  if (result.exitCode !== 0) throw commandError(executable, args, result)
  return result
}

function systemctl(deps: DaemonDeps, ...args: string[]) {
  return requiredRun(deps.runner, 'systemctl', scoped(deps, ...args))
}

function writeDaemonConfig(paths: DaemonPaths, config: DaemonConfig): void {
  atomicWrite(paths.config, `${JSON.stringify(config, null, 2)}\n`, 0o600)
}

function writeDaemonState(path: string, state: DaemonState): void {
  atomicWrite(path, `${JSON.stringify(state, null, 2)}\n`, 0o600)
}

function readDaemonConfig(path: string): DaemonConfig {
  const value = parseJsonFile(path)
  assertDaemonConfig(value)
  return value
}

type DaemonTarget = Pick<DaemonInstallInput, 'baseUrl' | 'deviceId'>

function assertPrivateFile(path: string, unit = false): boolean {
  const st = lstatSync(path, { throwIfNoEntry: false })
  if (!st) return false
  if (!st.isFile() || st.nlink !== 1 || st.uid !== process.geteuid?.() || (st.mode & (unit ? 0o022 : 0o077))) {
    throw new CliError(`unsafe daemon file or permissions: ${path}`, 'permission_denied')
  }
  return true
}

function assertTrustedPath(path: string) {
  for (let current = path; current !== '/'; current = dirname(current)) {
    const st = lstatSync(current)
    if (st.isSymbolicLink() || (st.uid !== 0 && st.uid !== process.geteuid?.())
      || ((st.mode & 0o022) && !(st.isDirectory() && st.uid === 0 && (st.mode & 0o1000)))) {
      throw new CliError(`untrusted system daemon path: ${current}`, 'permission_denied')
    }
  }
}

function checkDirectories(deps: DaemonDeps, writable = false) {
  const privateDir = dirname(deps.paths.config)
  for (const dir of [privateDir, dirname(deps.paths.unit)]) {
    if (!isAbsolute(dir)) throw new CliError('daemon paths must be absolute')
    let parent = dir
    while (!lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent)
    const st = lstatSync(parent)
    if (!st.isDirectory() || (parent === privateDir && (st.uid !== process.geteuid?.() || (st.mode & 0o077)))) {
      throw new CliError(`unsafe daemon directory: ${parent}`, 'permission_denied')
    }
    if (deps.system) assertTrustedPath(parent)
    if (writable) accessSync(parent, constants.W_OK | constants.X_OK)
  }
}

function ownedConfig(deps: DaemonDeps, target?: DaemonTarget): DaemonConfig | undefined {
  const { paths, system } = deps
  checkDirectories(deps)
  const unit = assertPrivateFile(paths.unit, true)
  const config = assertPrivateFile(paths.config)
  const state = assertPrivateFile(paths.state)
  if (!unit && !config && !state) return
  if (!unit || !config) throw new CliError('incomplete or conflicting daemon installation, inspect the unit and private config before retrying', 'conflict')
  const current = readDaemonConfig(paths.config)
  const text = readFileSync(paths.unit, 'utf8')
  // Before execArgv was recorded, user units already used this template.
  const template = renderSystemdUnit([], paths.config)
  const prefix = template.slice(0, template.indexOf('ExecStart=') + 'ExecStart='.length)
  const suffix = ' ' + template.slice(prefix.length)
  const owned = current.execArgv
    ? text === renderSystemdUnit(current.execArgv, paths.config, system)
    : !system && text.startsWith(prefix) && text.endsWith(suffix)
      && /^"\/[^\r\n]+"$/.test(text.slice(prefix.length, -suffix.length))
  if (!owned) throw new CliError(`refusing to manage a different or modified service: ${paths.unit}`, 'conflict')
  if (target && (current.deviceId !== target.deviceId || new URL(current.baseUrl).href !== new URL(target.baseUrl).href)) {
    throw new CliError('daemon already serves a different device or gateway. Check `tb daemon status` and uninstall it before switching.', 'conflict')
  }
  return current
}

// A vendor unit, alias, mask or drop-in can exist without a local unit file.
async function checkManager(deps: DaemonDeps, installed: boolean) {
  const args = scoped(deps, 'show', '--all',
    '--property=Id,LoadState,FragmentPath,DropInPaths,ActiveState,UnitFileState,NeedDaemonReload', DAEMON_SERVICE)
  const result = await deps.runner('systemctl', args).catch((error) => {
    throw new CliError(`cannot run systemctl: ${(error as Error).message}`)
  })
  const properties = new Map(result.stdout.trim().split('\n').map((line) => {
    const i = line.indexOf('=')
    return [line.slice(0, i), line.slice(i + 1)]
  }))
  const load = properties.get('LoadState')
  const fragment = properties.get('FragmentPath')
  if (result.exitCode !== 0 && !(result.exitCode === 4 && load === 'not-found')) {
    const error = commandError('systemctl', args, result)
    if (deps.system) throw error
    throw new CliError(`${error.message}. Run as the target user in a login session with a working systemctl --user bus.`)
  }
  const active = properties.get('ActiveState')
  const enabled = properties.get('UnitFileState')
  const expected = installed
    ? load === 'loaded' && fragment === deps.paths.unit
    : load === 'not-found' && !fragment && !enabled && active === 'inactive'
  if (!expected || properties.get('Id') !== DAEMON_SERVICE || properties.get('DropInPaths')
    || properties.get('NeedDaemonReload') === 'yes') {
    throw new CliError(`conflicting systemd unit or override for ${DAEMON_SERVICE}. Inspect it before retrying.`, 'conflict')
  }
  return { active, enabled }
}

function checkExposure(deps: DaemonDeps, expose: DeviceExpose) {
  if (expose.runAs && expose.runAs !== (deps.system ? 'root' : 'user')) {
    throw new CliError('The runtime user differs from the approved pairing.', 'permission_denied')
  }
  for (const root of expose.fs?.roots ?? []) assertSafeExposureRoot(root, deps.paths)
}

function binaryPath(paths: DaemonPaths, revision: string) {
  return join(dirname(paths.config), `tb-${revision}`)
}

function removeBinary(paths: DaemonPaths, config?: DaemonConfig) {
  if (!config || !/^[a-f0-9-]{36}$/.test(config.revision)) return
  const file = binaryPath(paths, config.revision)
  if (config.execArgv?.length === 1 && config.execArgv[0] === file) rmSync(file, { force: true })
}

function binarySource(deps: DaemonDeps) {
  // On Linux pin the actual running image, even if the installer path was replaced.
  return process.platform === 'linux' && process.versions.bun ? '/proc/self/exe' : deps.execArgv[0]!
}

function installArgv(deps: DaemonDeps, revision: string): string[] {
  if (deps.execArgv.length === 1) {
    accessSync(binarySource(deps), constants.R_OK | constants.X_OK)
    return [binaryPath(deps.paths, revision)]
  }
  if (!deps.system) return deps.execArgv
  return deps.execArgv.map((arg, index) => {
    const path = realpathSync(arg)
    if (/^\/(tmp|var\/tmp|run)\//.test(path)) throw new CliError('use a persistent CLI installation for the system daemon')
    assertTrustedPath(path)
    accessSync(path, index === 0 ? constants.X_OK : constants.R_OK)
    return path
  })
}

async function checkInstall(deps: DaemonDeps, target: DaemonTarget) {
  const current = ownedConfig(deps, target)
  checkDirectories(deps, true)
  const { active, enabled } = await checkManager(deps, !!current)
  const stable = ['active', 'inactive', 'failed'].includes(active ?? '')
  const restorable = ['enabled', 'disabled', 'enabled-runtime'].includes(enabled ?? '')
  if (current && (!stable || !restorable)) {
    throw new CliError('cannot safely snapshot systemd service state. Check its status and retry.', 'conflict')
  }
  let linger = true
  if (!deps.system) {
    // The user manager may have started before the shell set XDG_CONFIG_HOME.
    if (!current) {
      const search = await systemctl(deps, 'show', '--property=UnitPath', '--value')
      const directories = ` ${search.stdout.trim()} `
      if (!directories.includes(` ${dirname(deps.paths.unit)} `)) {
        throw new CliError('systemctl --user does not search the daemon unit directory. Check XDG_CONFIG_HOME in the login session.', 'conflict')
      }
    }
    const result = await requiredRun(deps.runner, 'loginctl', ['show-user', deps.username, '--property=Linger', '--value'])
    const value = result.stdout.trim()
    if (value !== 'yes' && value !== 'no') throw new CliError('cannot determine loginctl linger state')
    linger = value === 'yes'
  }
  return { current, linger, active, enabled }
}

export async function preflightJoinedDaemon(
  target: DaemonTarget,
  overrides: Partial<DaemonDeps> = {},
): Promise<void> {
  const deps = resolveDeps(overrides)
  renderSystemdUnit(installArgv(deps, crypto.randomUUID()), deps.paths.config, deps.system)
  if (lockfile.checkSync(deps.paths.config, { realpath: false })) {
    throw new CliError('daemon is being updated. Wait for it to finish and retry.', 'conflict')
  }
  await checkInstall(deps, target)
}

async function withDaemonLock<T>(deps: DaemonDeps, action: () => Promise<T>): Promise<T> {
  checkDirectories(deps, true)
  mkdirSync(dirname(deps.paths.config), { recursive: true, mode: 0o700 })
  const release = lockfile.lockSync(deps.paths.config, { realpath: false })
  try {
    return await action()
  } finally {
    release()
  }
}

function snapshotInstall(paths: DaemonPaths) {
  const read = (path: string) => existsSync(path)
    ? { content: readFileSync(path, 'utf8'), mode: lstatSync(path).mode & 0o777 }
    : undefined
  return {
    config: read(paths.config),
    state: read(paths.state),
    unit: read(paths.unit),
  }
}

interface InstallProgress {
  copied?: boolean
  enableAttempted?: boolean
  files?: ReturnType<typeof snapshotInstall>
  lingerChanged?: boolean
  restartAttempted?: boolean
  unitWritten?: string
}

function assertPublishedUnit(paths: DaemonPaths, unit: string) {
  if (!assertPrivateFile(paths.unit, true) || readFileSync(paths.unit, 'utf8') !== unit) {
    throw new CliError('daemon unit changed during installation, refusing to overwrite it', 'conflict')
  }
}

async function setLinger(deps: DaemonDeps, action: 'enable-linger' | 'disable-linger') {
  try {
    await requiredRun(deps.runner, 'loginctl', [action, deps.username])
  } catch (error) {
    if (!deps.interactive) {
      throw new CliError(`${(error as Error).message}; run sudo loginctl ${action} ${deps.username}`)
    }
    await requiredRun(deps.runner, 'sudo', ['loginctl', action, deps.username], { inherit: true })
  }
}

async function rollbackInstall(
  deps: DaemonDeps,
  previous: Awaited<ReturnType<typeof checkInstall>>,
  progress: InstallProgress,
  config: DaemonConfig,
): Promise<string[]> {
  const failures: string[] = []
  const attempt = async (action: () => unknown) => {
    try {
      await action()
    } catch (error) {
      failures.push((error as Error).message)
    }
  }
  // Stop Restart=always before putting the old credentials and state back.
  // A failed restart/enable may already have started the process/created links.
  const { paths } = deps
  if (progress.restartAttempted || progress.enableAttempted) {
    // Registration may take seconds. Don't stop or disable a replacement unit by name.
    await attempt(async () => {
      await checkManager(deps, true)
      if (progress.unitWritten) assertPublishedUnit(paths, progress.unitWritten)
    })
    if (!failures.length) {
      if (progress.restartAttempted) await attempt(() => systemctl(deps, 'stop', DAEMON_SERVICE))
      if (progress.enableAttempted) await attempt(() => systemctl(deps, 'disable', DAEMON_SERVICE))
    }
  }
  const restore = (path: string, file: { content: string, mode: number } | undefined) => {
    if (!file) rmSync(path, { force: true })
    else atomicWrite(path, file.content, file.mode)
  }
  if (progress.files) {
    const { config: original, state, unit } = progress.files
    await attempt(() => restore(paths.config, original))
    await attempt(() => restore(paths.state, state))
    const published = progress.unitWritten
    if (published) {
      await attempt(() => {
        assertPublishedUnit(paths, published)
        restore(paths.unit, unit)
      })
      await attempt(() => systemctl(deps, 'daemon-reload'))
    }
    if (progress.restartAttempted && previous.active === 'active' && !failures.length) {
      await attempt(async () => {
        await checkManager(deps, true)
        await systemctl(deps, 'restart', DAEMON_SERVICE)
      })
    }
  }
  if (progress.copied) await attempt(() => removeBinary(paths, config))
  if (progress.lingerChanged) await attempt(() => setLinger(deps, 'disable-linger'))
  return failures
}

async function probe(
  runner: ProcessRunner,
  args: string[],
): Promise<boolean> {
  try {
    const result = await runner('systemctl', args)
    if (result.exitCode === 0) return true
    if (result.stderr.trim()) throw commandError('systemctl', args, result)
    return false
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError(`cannot run systemctl: ${(error as Error).message}`)
  }
}

export async function daemonStatus(overrides: Partial<DaemonDeps> = {}): Promise<DaemonStatus> {
  const deps = resolveDeps(overrides)
  const config = ownedConfig(deps)
  if (!config) return { installed: false, enabled: false, active: false, connection: 'unknown' }
  const enabled = await probe(deps.runner, scoped(deps, 'is-enabled', '--quiet', DAEMON_SERVICE))
  const active = await probe(deps.runner, scoped(deps, 'is-active', '--quiet', DAEMON_SERVICE))
  const state = parseState(deps.paths.state)
  return {
    installed: true,
    enabled,
    active,
    connection: active && state?.revision === config.revision ? state.state : 'unknown',
    deviceId: config.deviceId,
    mountPath: state?.revision === config.revision ? state.mountPath : config.mountPath,
  }
}

async function startDaemon(deps: DaemonDeps, config: DaemonConfig) {
  await systemctl(deps, 'restart', DAEMON_SERVICE)
  await systemctl(deps, 'is-active', '--quiet', DAEMON_SERVICE)
  const ready = await deps.waitForReady(deps.paths, config.revision)
  const status = await daemonStatus(deps)
  if (!status.active) throw new CliError('daemon stopped during startup. Check `tb daemon logs`.')
  return { ...status, connection: ready.state, mountPath: ready.mountPath ?? status.mountPath }
}

async function install(input: DaemonInstallInput, deps: DaemonDeps): Promise<DaemonStatus> {
  checkExposure(deps, input.expose)
  const revision = crypto.randomUUID()
  const execArgv = installArgv(deps, revision)
  const unit = renderSystemdUnit(execArgv, deps.paths.config, deps.system)
  const config: DaemonConfig = {
    version: 1,
    revision,
    execArgv,
    baseUrl: input.baseUrl,
    sk: input.sk,
    deviceId: input.deviceId,
    expose: input.expose,
    ...(input.projects ? { projects: true } : {}),
    ...(input.shellSessionPath === undefined ? {} : { shellSessionPath: input.shellSessionPath }),
    ...(input.commandProfiles !== undefined ? { commandProfiles: input.commandProfiles } : {}),
    ...(input.mountPath !== undefined ? { mountPath: input.mountPath } : {}),
  }
  return withDaemonLock(deps, async () => {
    const { paths } = deps
    const previous = await checkInstall(deps, input)
    const { current } = previous
    const progress: InstallProgress = {}
    let status: DaemonStatus
    try {
      if (!previous.linger) {
        await setLinger(deps, 'enable-linger')
        progress.lingerChanged = true
        const manager = await checkManager(deps, !!current)
        if (current && (manager.active !== previous.active || manager.enabled !== previous.enabled)) {
          throw new CliError('service state changed during linger authorization. Check its status and retry.', 'conflict')
        }
      }
      mkdirSync(dirname(paths.unit), { recursive: true, mode: 0o755 })
      // The manager or an interactive linger prompt can take time. Recheck under lock.
      if (ownedConfig(deps, input)?.revision !== current?.revision) {
        throw new CliError('daemon changed during installation. Check its status and retry.', 'conflict')
      }
      // Keep the previous image until the new process has registered with the gateway.
      if (execArgv.length === 1) {
        copyFileSync(binarySource(deps), execArgv[0]!, constants.COPYFILE_EXCL)
        progress.copied = true
        chmodSync(execArgv[0]!, 0o700)
      }
      progress.files = snapshotInstall(paths)
      writeDaemonConfig(paths, config)
      rmSync(paths.state, { force: true })
      writeUnit(paths.unit, unit, !!current)
      progress.unitWritten = unit
      await systemctl(deps, 'daemon-reload')
      await checkManager(deps, true)
      assertPublishedUnit(paths, unit)
      // A runtime-only link is separate from the persistent link created here.
      if (previous.enabled !== 'enabled') {
        progress.enableAttempted = true
        await systemctl(deps, 'enable', DAEMON_SERVICE)
        // enable reloads the manager and may have picked up a new override.
        await checkManager(deps, true)
        assertPublishedUnit(paths, unit)
      }
      progress.restartAttempted = true
      status = await startDaemon(deps, config)
      if (!status.enabled) throw new CliError('systemd did not enable the daemon')
    } catch (error) {
      const message = (error as Error).message
      const failures = await rollbackInstall(deps, previous, progress, config)
      if (failures.length) {
        throw new CliError(`${message}. Rollback incomplete: ${failures.join('; ')}. Check \`tb daemon status\` and \`tb daemon logs\` before retrying.`)
      }
      if (!progress.files) throw error
      throw new CliError(`${message}. ${current ? 'Previous daemon configuration restored.' : 'Daemon installation rolled back.'} Retry with \`tb daemon install${deps.system ? ' --system' : ''}\` using the same device and permissions.`)
    }
    removeBinary(paths, current)
    return status
  })
}

/** The join command has separately obtained explicit consent to persist the approved identity. */
export async function installJoinedDaemon(
  input: DaemonInstallInput,
  overrides: Partial<DaemonDeps> = {},
): Promise<DaemonStatus> {
  return install(input, resolveDeps(overrides))
}

export async function installDaemon(
  input: DaemonInstallInput,
  overrides: Partial<DaemonDeps> = {},
): Promise<DaemonStatus> {
  return install(input, resolveDeps(overrides, true))
}

export async function restartDaemon(overrides: Partial<DaemonDeps> = {}): Promise<DaemonStatus> {
  const deps = resolveDeps(overrides)
  return withDaemonLock(deps, async () => {
    const config = ownedConfig(deps)
    if (!config) throw new CliError('daemon is not installed. Run `tb daemon install` first.')
    await checkManager(deps, true)
    rmSync(deps.paths.state, { force: true })
    return startDaemon(deps, config)
  })
}

export async function uninstallDaemon(
  overrides: Partial<DaemonDeps> = {},
): Promise<{ removed: boolean }> {
  const deps = resolveDeps(overrides)
  if (!ownedConfig(deps)) return { removed: false }
  return withDaemonLock(deps, async () => {
    const config = ownedConfig(deps)
    if (!config) return { removed: false }
    await checkManager(deps, true)
    await systemctl(deps, 'disable', '--now', DAEMON_SERVICE)
    rmSync(deps.paths.unit, { force: true })
    rmSync(deps.paths.config, { force: true })
    rmSync(deps.paths.state, { force: true })
    removeBinary(deps.paths, config)
    await systemctl(deps, 'daemon-reload')
    return { removed: true }
  })
}

export async function daemonLogs(
  opts: { follow?: boolean, lines: number },
  overrides: Partial<DaemonDeps> = {},
): Promise<void> {
  const deps = resolveDeps(overrides)
  const args = scoped(deps, '--unit', DAEMON_SERVICE, '--lines', String(opts.lines))
  args.push(opts.follow ? '--follow' : '--no-pager')
  await requiredRun(deps.runner, 'journalctl', args, { inherit: true })
}

export async function runDaemon(configPath: string, overrides: Partial<DaemonDeps> = {}): Promise<void> {
  if (!isAbsolute(configPath)) throw new CliError('daemon config path must be absolute')
  const deps = resolveDeps(overrides)
  if (deps.system && configPath !== deps.paths.config) throw new CliError('unexpected system daemon config path')
  // Existing user units can point at a custom XDG_CONFIG_HOME outside the manager's environment.
  if (!deps.system) deps.paths = { ...deps.paths, config: configPath, state: join(dirname(configPath), 'state.json') }
  const config = ownedConfig(deps)
  if (!config) throw new CliError('daemon is not installed')
  checkExposure(deps, config.expose)
  const statePath = deps.paths.state
  const redact = (message: string) => message.replaceAll(config.sk, '[redacted]')
  const update = (state: DaemonConnectionState, extra: Partial<DaemonState> = {}) => {
    writeDaemonState(statePath, {
      revision: config.revision,
      deviceId: config.deviceId,
      state,
      updatedAt: new Date().toISOString(),
      ...extra,
    })
  }
  update('connecting', { mountPath: config.mountPath })
  try {
    await runDeviceConnection({
      baseUrl: config.baseUrl,
      sk: config.sk,
      deviceId: config.deviceId,
      expose: config.expose,
      ...(config.projects ? { projects: true } : {}),
      ...(config.shellSessionPath === undefined ? {} : { shellSessionPath: config.shellSessionPath }),
      ...(config.commandProfiles !== undefined ? { commandProfiles: config.commandProfiles } : {}),
      ...(config.mountPath !== undefined ? { mountPath: config.mountPath } : {}),
      onMailboxError: error => process.stderr.write(`device mailbox: ${redact(error.message)}\n`),
      onReady: mountPath => update('ready', { mountPath }),
      onStateChange: (state) => {
        if (state === 'reconnecting') update('reconnecting', { mountPath: config.mountPath })
      },
    })
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : String(error))
    update('error', { error: message })
    throw new CliError(message)
  }
}
