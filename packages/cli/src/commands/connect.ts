import type { DeviceExpose } from '@tool-bridge/core'
import {
  createStructuredCommandRuntime,
  parseStructuredCommandProfile,
  type StructuredCommandProfile,
} from '@tool-bridge/core/node'
import { samePairingAccess } from '@tool-bridge/core/protocol'
import { pairingOrigin } from '@tool-bridge/sdk/client'
import { Command, type OptionValues } from 'commander'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  checkedPairingAccess, deviceGateway, devicePairing, effectivePairingUser,
  implicitKeyGateway, pairingExpired, pairingRoot,
} from '../pairingCredentials'
import { assertDeviceSessionPaths, deviceSessionBindings, sessionExposeNodes } from '../deviceSessions'
import { assertSafeExposureRoot, currentProfile, readConfig } from '../config'
import { projectNameSchema, projectOrigin } from '../project/address'
import { collect, parsePositiveInt, withGlobalOpts } from '../args'
import { pairDevice, type PairingRequest } from '../devicePairing'
import { asArray, printJson, printLine } from '../output'
import { runDeviceConnection } from '../deviceRuntime'
import { resolveDeviceId } from '../deviceId'
import { CliError } from '../http'

export interface ConnectArgs {
  allow?: string | string[]
  baseUrl?: string
  commandProfile?: string | string[]
  deviceId?: string
  fs?: string | string[]
  fsReadonly?: boolean
  json?: boolean
  pair?: boolean
  path?: string
  projects?: boolean
  /** `--no-shell` → false;缺省(undefined)= 暴露 shell。 */
  shell?: boolean
  shellSessionPath?: string
  sk?: string
  timeout?: string
  ttl?: string
  url?: string
}

export interface PreparedConnect {
  baseUrl: string
  commandProfiles?: StructuredCommandProfile[]
  deviceId: string
  expose: DeviceExpose
  mountPath?: string
  pairingExpiresAt?: string
  projects?: boolean
  shellSessionPath?: string
  sk: string
}

/** 长驻设备连接仍展示全局参数，但明确标出其中不适用或互斥的参数。 */
export function withDeviceConnectionGlobalOpts<
  Args extends unknown[],
  Opts extends OptionValues,
  GlobalOpts extends OptionValues,
>(command: Command<Args, Opts, GlobalOpts>) {
  const configured = withGlobalOpts(command)
  const baseUrl = configured.options.find(option => option.long === '--base-url')
  const timeout = configured.options.find(option => option.long === '--timeout')
  if (baseUrl) baseUrl.description = 'Gateway base URL (mutually exclusive with positional [url])'
  if (timeout) timeout.description = 'Not supported for this long-running command; rejected if passed'
  return configured
}

function pathsConflict(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

export function readCommandProfiles(files: readonly string[]): StructuredCommandProfile[] {
  const profiles = files.map((file) => {
    const path = resolve(file)
    let value: unknown
    try {
      value = JSON.parse(readFileSync(path, 'utf8'))
    } catch (error) {
      throw new CliError(`cannot read command profile "${path}": ${(error as Error).message}`)
    }
    try {
      return parseStructuredCommandProfile(value)
    } catch (error) {
      throw new CliError(`invalid command profile "${path}": ${(error as Error).message}`)
    }
  })
  for (let index = 0; index < profiles.length; index++) {
    const profile = profiles[index]!
    for (const reserved of ['shell', 'fs']) {
      if (pathsConflict(profile.path, reserved)) {
        throw new CliError(`command profile path '${profile.path}' conflicts with reserved '${reserved}'`)
      }
    }
    for (let other = 0; other < index; other++) {
      if (pathsConflict(profile.path, profiles[other]!.path)) {
        throw new CliError(
          `command profile path '${profile.path}' conflicts with '${profiles[other]!.path}'`,
        )
      }
    }
  }
  return profiles
}

export function buildExpose(
  args: ConnectArgs,
  commandProfiles: readonly StructuredCommandProfile[] = [],
): DeviceExpose {
  const expose: DeviceExpose = {}
  if (args.shell !== false) {
    expose.shell = { allow: asArray(args.allow) }
  }
  const roots = asArray(args.fs)
  if (roots.length > 0) {
    for (const root of roots) assertSafeExposureRoot(root)
    expose.fs = { roots, readOnly: Boolean(args.fsReadonly) }
  }
  if (commandProfiles.length > 0) {
    expose.nodes = commandProfiles.map((profile) => {
      const runtime = createStructuredCommandRuntime(profile)
      return {
        path: runtime.path,
        kind: 'tool',
        description: runtime.description,
        cmds: runtime.cmds,
      }
    })
  }
  const bindings = deviceSessionBindings(commandProfiles, args.shellSessionPath, expose.shell)
  assertDeviceSessionPaths(commandProfiles, bindings)
  if (bindings.length > 0) expose.nodes = [...(expose.nodes ?? []), ...sessionExposeNodes(bindings)]
  if (expose.shell === undefined && expose.fs === undefined && expose.nodes === undefined) {
    throw new CliError(
      'nothing to expose: omit --no-shell, pass --fs, or pass --command-profile',
    )
  }
  return expose
}

// Only explicitly requested capabilities enter the approval. In particular,
// FS-only pairing must not implicitly register an empty Shell node.
function requestedPairingAccess(args: ConnectArgs) {
  const allow = asArray(args.allow)
  const roots = asArray(args.fs)
  if (args.path !== undefined || args.shellSessionPath !== undefined || asArray(args.commandProfile).length) {
    throw new CliError('Device pairing cannot include custom paths, command profiles or shell sessions.', 'invalid_argument')
  }
  if (!allow.length && !roots.length) return
  return checkedPairingAccess({
    runAs: effectivePairingUser(),
    ...(allow.length && { shell: { allow } }),
    ...(roots.length && { fs: { roots: roots.map(pairingRoot), readOnly: Boolean(args.fsReadonly) } }),
  })
}

/** 前台 connect 与 daemon install 共用的参数/目标解析，避免安全语义漂移。 */
export function resolveConnection(args: ConnectArgs, system = false): PreparedConnect | PairingRequest {
  if (args.timeout !== undefined) {
    throw new CliError('--timeout does not apply to the long-running connect command')
  }
  if (args.url && args.baseUrl) {
    throw new CliError('URL positional argument and --base-url are mutually exclusive')
  }
  if (args.shell === false && asArray(args.allow).length > 0) {
    throw new CliError('--allow cannot be used with --no-shell')
  }
  if (args.fsReadonly && asArray(args.fs).length === 0) {
    throw new CliError('--fs-readonly requires at least one --fs')
  }
  const ttlSeconds = parsePositiveInt(args.ttl, '--ttl')
  if (ttlSeconds !== undefined && (ttlSeconds < 60 || ttlSeconds > 86_400)) {
    throw new CliError('--ttl must be 60–86400 seconds', 'invalid_argument')
  }
  const requestPair = args.pair || ttlSeconds !== undefined
  if (requestPair && args.sk !== undefined) throw new CliError('--sk cannot be combined with --pair or --ttl')
  const deviceId = resolveDeviceId(args.deviceId)
  const baseUrl = deviceGateway(deviceId, args.url ?? args.baseUrl)
  const legacyExposure = args.path !== undefined || args.shellSessionPath !== undefined || args.fsReadonly
    || asArray(args.allow).length || asArray(args.fs).length || asArray(args.commandProfile).length
  if (args.projects && legacyExposure) {
    throw new CliError('--projects cannot be mixed with --path, --allow, --fs or command profiles')
  }
  // Explicit automation remains supported. An implicit key is scoped to its configured gateway.
  const profile = currentProfile(readConfig())
  const matches = (source: string) => URL.parse(source)?.href === URL.parse(baseUrl)?.href
  const keyGateway = implicitKeyGateway(profile?.baseUrl)
  const profileKey = !system && (args.projects || legacyExposure) && profile && matches(profile.baseUrl) ? profile.sk : undefined
  const address = pairingOrigin(baseUrl)
  const saved = address ? devicePairing(address, deviceId) : undefined
  const useSaved = saved && (!args.sk || args.sk === saved.secret)
  if (saved && args.projects && args.sk !== undefined && args.sk !== saved.secret) {
    throw new CliError('--projects requires the saved pairing. Omit --sk or select another --device-id.', 'permission_denied')
  }
  if (!requestPair && !useSaved && !args.sk && process.env.TB_SK && keyGateway && !matches(keyGateway)) {
    throw new CliError('TB_SK belongs to a different gateway. Use --pair or provide a matching gateway and key.', 'permission_denied')
  }
  const sk = args.sk ?? process.env.TB_SK ?? profileKey
  if (requestPair || useSaved || !sk) {
    if (legacyExposure && !requestPair && !useSaved) {
      throw new CliError('Use --pair to request shell or files, or supply a dedicated device key.', 'permission_denied')
    }
    const origin = projectOrigin(baseUrl)
    const access = requestedPairingAccess(args)
    if (!requestPair && useSaved) {
      if (pairingExpired(saved)) throw new CliError('Device pairing expired. Run tb connect --pair to request a new one.', 'permission_denied')
      if ((args.projects && saved.access) || (access && !samePairingAccess(access, saved.access))) {
        throw new CliError('These permissions differ from the saved pairing. Use the approved options or request a new pairing under another --device-id.', 'permission_denied')
      }
      return {
        baseUrl: origin, deviceId, sk: saved.secret, expose: access ?? {},
        ...(saved.expiresAt ? { pairingExpiresAt: saved.expiresAt } : {}),
        ...(args.projects ? { projects: true } : {}),
      }
    }
    if (args.projects) {
      throw new CliError('Pair without --projects first. Then run tb share on this device and reconnect with --projects.', 'invalid_argument')
    }
    if (!projectNameSchema.safeParse(deviceId).success) throw new CliError('Choose a --device-id of 1–63 letters, digits, dots, dashes or underscores starting with a letter or digit.')
    return { baseUrl: origin, deviceId, ttlSeconds, previous: saved, access }
  }
  if (args.projects) {
    return { projects: true, deviceId, baseUrl: projectOrigin(baseUrl), sk, expose: {} }
  }
  const commandProfiles = readCommandProfiles(asArray(args.commandProfile))
  const expose = buildExpose(args, commandProfiles)
  return {
    baseUrl,
    sk,
    ...(args.shellSessionPath === undefined ? {} : { shellSessionPath: args.shellSessionPath }),
    deviceId,
    expose,
    ...(commandProfiles.length > 0 ? { commandProfiles } : {}),
    ...(args.path ? { mountPath: String(args.path) } : {}),
  }
}

/** A daemon installs only after approval. Never poll for credentials in systemd. */
export function prepareConnect(args: ConnectArgs, system = false): PreparedConnect {
  const resolved = resolveConnection(args, system)
  if (!('sk' in resolved)) throw new CliError('Pair this device with tb connect first or provide a dedicated device key.')
  return resolved
}

export async function runForegroundDevice(prepared: PreparedConnect, asJson: boolean) {
  await runDeviceConnection({
    ...prepared,
    onReady: (mountPath) => {
      if (asJson) printJson({ event: 'ready', deviceId: prepared.deviceId, mountPath })
      else printLine(`connected ${prepared.deviceId} -> ${mountPath}`)
    },
    onMailboxError: (error) => {
      if (asJson) printJson({ event: 'mailbox_error', error: error.message })
      else process.stderr.write(`device mailbox: ${error.message}\n`)
    },
    onStateChange: (state) => {
      if (asJson) printJson({ event: 'state', state })
      else if (state !== 'ready') printLine(`device state: ${state}`)
    },
  })
}

export async function runConnect(args: ConnectArgs): Promise<void> {
  const asJson = Boolean(args.json)
  const resolved = resolveConnection(args)
  let prepared: PreparedConnect
  if ('sk' in resolved) {
    prepared = resolved
  } else {
    const { secret, expiresAt, access } = await pairDevice(resolved, asJson)
    prepared = {
      baseUrl: resolved.baseUrl,
      deviceId: resolved.deviceId,
      sk: secret,
      expose: access ?? {},
      ...(expiresAt ? { pairingExpiresAt: expiresAt } : {}),
    }
  }
  await runForegroundDevice(prepared, asJson)
}

/** `tb connect [url]` —— 设备反向注册长驻进程。 */
export function connectCommand() {
  return withDeviceConnectionGlobalOpts(new Command('connect'))
    .description(
      'Connect a device. Pairing shares no files or shell unless explicitly requested and approved.',
    )
    .argument('[url]', 'Gateway base URL (mutually exclusive with --base-url)')
    .option('--pair', 'Request approval for this device and any explicit --allow or --fs options. Ignore environment and profile keys.')
    .option('--ttl <seconds>', 'Request a temporary pairing for 60–86400 seconds (default: until revoked)')
    .option('--projects', 'Serve approved projects only (tb share). No general shell or fs.')
    .option('--device-id <id>', 'Override stable local device id')
    .option('--path <path>', 'Mount path (default: device/<device-id>)')
    .option(
      '--allow <cmd>',
      'Allowed shell command (repeatable, or "*"); mutually exclusive with --no-shell',
      collect,
      [],
    )
    .option('--fs <root>', 'Expose local filesystem root (repeatable)', collect, [])
    .option('--fs-readonly', 'Expose fs as read-only; requires at least one --fs', false)
    .option(
      '--command-profile <file>',
      'Expose a strict structured-command JSON profile (repeatable; direct argv, no implicit shell)',
      collect,
      [],
    )
    .option('--shell-session-path <path>', 'Opt in to Linux shell process sessions at this relative device path')
    .option('--no-shell', 'Do not expose shell; mutually exclusive with --allow')
    .addHelpText(
      'after',
      `
Examples:
  tb connect https://bridge.example --pair      # approve on another device
  tb connect https://bridge.example --ttl 7200  # two-hour pairing
  tb connect https://bridge.example --pair --allow git --fs /srv/app --fs-readonly
  tb connect https://bridge.example --pair --allow '*'  # any command as the current user, including root
  tb connect --projects                         # grants from tb share
  tb connect --allow git --allow npm            # shell restricted to git/npm
  tb connect --no-shell --fs ~/projects --fs-readonly
  tb connect --no-shell --command-profile ./device-ops.json
  tb connect --path device/build-01 --allow '*'   # full shell (trusted machines only)`,
    )
    .action(async (url, opts) => {
      await runConnect({ ...opts, url })
    })
}
