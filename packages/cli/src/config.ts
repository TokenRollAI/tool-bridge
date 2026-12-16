import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { CliError } from './cliError'

/**
 * CLI 本地凭据配置(`tb login`/`use` 维护;纯本地,无服务端接口)。
 *
 * 落盘位置:`$XDG_CONFIG_HOME/tool-bridge/config.json`(缺省 `~/.config/tool-bridge/config.json`)。
 * 目录 0700、文件 0600(凭据不出网关之外,亦不宽权落盘)。
 *
 * 采用 XDG 路径 + 多 profile 结构(而非单文件 credentials)。
 */
export interface Profile {
  baseUrl: string
  sk: string
}

export interface DeviceConfig {
  id?: string
}

export interface CliConfig {
  current?: string
  /** 本机稳定设备身份(tb connect 缺省 deviceId)。 */
  device?: DeviceConfig
  profiles: Record<string, Profile>
}

/** 配置目录:尊重 `XDG_CONFIG_HOME`(便于测试注入临时目录)。 */
export function configDir(): string {
  const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config')
  return join(base, 'tool-bridge')
}

export const DAEMON_SERVICE = 'tool-bridge-device.service'
export const SYSTEM_DAEMON_DIR = '/var/lib/tool-bridge/daemon'
export const SYSTEM_DAEMON_UNIT = join('/etc/systemd/system', DAEMON_SERVICE)
const systemPaths = new Set(process.platform === 'win32'
  ? []
  : [
      SYSTEM_DAEMON_DIR, join(SYSTEM_DAEMON_DIR, 'device.json'), SYSTEM_DAEMON_UNIT,
    ])

interface DaemonFiles {
  config: string
  unit: string
}

function contains(root: string, path: string) {
  const part = relative(root, path)
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep)
}

function overlaps(a: string, b: string) {
  return contains(a, b) || contains(b, a)
}

// A fresh installation may not exist yet. Resolve aliases in the existing
// prefix before comparing paths, without creating or reading any credentials.
function physicalPath(path: string, system = false): string {
  let prefix = path
  for (;;) {
    try {
      return join(realpathSync(prefix), relative(prefix, path))
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      // A non-root caller may not traverse the root-owned 0700 directory.
      if (dirname(prefix) === prefix || (code !== 'ENOENT' && !(system && code === 'EACCES'))) {
        throw new CliError('Cannot verify the Tool Bridge configuration boundary.', 'unavailable')
      }
      prefix = dirname(prefix)
    }
  }
}

export function overlapsToolBridgeConfig(root: string, paths?: DaemonFiles): boolean {
  const config = configDir()
  if (!isAbsolute(config)) throw new CliError('Use an absolute XDG_CONFIG_HOME.', 'invalid_argument')
  const protectedPaths = new Set([config, ...systemPaths])
  if (paths) {
    protectedPaths.add(dirname(paths.config))
    protectedPaths.add(paths.config)
    protectedPaths.add(paths.unit)
  }
  const absolute = resolve(root)
  for (const path of protectedPaths) {
    if (overlaps(absolute, path)) return true
  }
  const real = physicalPath(absolute)
  for (const path of protectedPaths) {
    if (overlaps(real, path) || overlaps(real, physicalPath(path, systemPaths.has(path)))) return true
  }
  return false
}

export function assertSafeExposureRoot(root: string, paths?: DaemonFiles): void {
  if (overlapsToolBridgeConfig(root, paths)) {
    throw new CliError('cannot expose a directory that overlaps Tool Bridge configuration.', 'permission_denied')
  }
}

export function configPath(): string {
  return join(configDir(), 'config.json')
}

/** 读配置;文件缺失或损坏 → 视作空配置(不抛)。 */
export function readConfig(): CliConfig {
  const p = configPath()
  if (!existsSync(p)) return { profiles: {} }
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as Partial<CliConfig>
    if (parsed && typeof parsed === 'object') {
      return {
        current: parsed.current,
        profiles: parsed.profiles ?? {},
        device:
          parsed.device && typeof parsed.device === 'object'
            ? (parsed.device as DeviceConfig)
            : undefined,
      }
    }
  } catch {
    // 损坏配置按空处理,避免 CLI 因手改坏文件而完全不可用
  }
  return { profiles: {} }
}

/** 写配置:确保目录 0700、文件 0600(即使文件此前已存在也强制收紧权限)。 */
export function writeConfig(config: CliConfig): void {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 })
  const p = configPath()
  writeFileSync(p, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  chmodSync(p, 0o600)
}

/** 当前生效 profile(无 current 或不存在时返回 undefined)。 */
export function currentProfile(config: CliConfig): Profile | undefined {
  if (!config.current) return undefined
  return config.profiles[config.current]
}
