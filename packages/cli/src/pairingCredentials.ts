import type { PairingAccess } from '@tool-bridge/sdk/client'
import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { pairingAccessSchema } from '@tool-bridge/core/protocol'
import writeFileAtomic from 'write-file-atomic'
import lockfile from 'proper-lockfile'
import { z } from 'zod/v4'
import { projectNameSchema, projectOrigin } from './project/address'
import { configDir, currentProfile, readConfig } from './config'
import { CliError, requireTarget } from './http'
import { resolveTarget } from './args'

// Separate from login profiles. A device key may never become the active personal key.
const credential = z.strictObject({
  origin: z.string().refine(value => projectOrigin(value) === value),
  deviceId: projectNameSchema,
  keyId: z.uuid(),
  secret: z.string().regex(/^[A-Za-z0-9_-]+$/),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
  access: pairingAccessSchema.optional(),
})
export type DevicePairing = z.infer<typeof credential>
const storage = z.strictObject({ version: z.literal(1), devices: z.array(credential) })
  .refine(({ devices }) => new Set(devices.map(d => d.origin + '/' + d.deviceId)).size === devices.length)

export function effectivePairingUser(): PairingAccess['runAs'] {
  const uid = process.geteuid?.()
  if (uid === undefined) {
    throw new CliError('Pairing with shell or files requires a detectable effective user ID.', 'permission_denied')
  }
  return uid === 0 ? 'root' : 'user'
}

export function pairingRoot(path: string): string {
  try {
    if (isAbsolute(path)) {
      const root = realpathSync(path)
      if (lstatSync(root).isDirectory()) return root
    }
  } catch {
    // Avoid echoing private paths from native filesystem errors.
  }
  throw new CliError('Each --fs must be an absolute path to an existing directory.', 'invalid_argument')
}

// A new device may have no config directory yet. Resolve the existing parent
// before checking for overlap, including when XDG_CONFIG_HOME names a symlink.
function realConfigDir() {
  const config = configDir()
  if (!isAbsolute(config)) throw new CliError('Use an absolute XDG_CONFIG_HOME.', 'invalid_argument')
  let parent = config
  for (;;) {
    try {
      return join(realpathSync(parent), relative(parent, config))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === dirname(parent)) {
        throw new CliError('Cannot verify the Tool Bridge configuration directory.', 'unavailable')
      }
      parent = dirname(parent)
    }
  }
}

export function checkedPairingAccess(input: unknown): PairingAccess {
  const result = pairingAccessSchema.safeParse(input)
  if (!result.success) throw new CliError('Use distinct command names or a single "*", and distinct absolute directories other than /.', 'invalid_argument')
  const access = result.data
  if (access.runAs !== effectivePairingUser()) {
    throw new CliError('The runtime user differs from the approved pairing.', 'permission_denied')
  }
  if (access.fs) {
    const config = realConfigDir()
    for (const root of access.fs.roots) {
      if (root !== pairingRoot(root) || root === config || root.startsWith(config + sep) || config.startsWith(root + sep)) {
        throw new CliError('A paired directory must keep its real path and cannot overlap Tool Bridge configuration.', 'permission_denied')
      }
    }
  }
  return access
}

function storeFile() {
  return join(configDir(), 'pairings', 'devices.json')
}

function assertPrivate(path: string, directory: boolean) {
  const st = lstatSync(path)
  if ((directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1)
    || (process.platform !== 'win32' && (st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0))) {
    throw new CliError('Device credentials must be private to this user', 'unavailable')
  }
}

function load(): DevicePairing[] {
  const file = storeFile()
  try {
    assertPrivate(dirname(file), true)
    assertPrivate(file, false)
    return storage.parse(JSON.parse(readFileSync(file, 'utf8'))).devices
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    if (error instanceof CliError) throw error
    throw new CliError('Cannot read device credentials', 'unavailable')
  }
}

export function devicePairing(origin: string, deviceId: string): DevicePairing | undefined {
  return load().find(d => d.deviceId === deviceId && d.origin === origin)
}

export function deviceGateway(deviceId: string, supplied?: string): string {
  const configured = supplied ?? process.env.TB_BASE_URL
  if (configured) return configured
  const matches = load().filter(d => d.deviceId === deviceId)
  if (matches.length > 1) throw new CliError('Multiple paired gateways for this device. Select one with --base-url.')
  const origin = matches[0]?.origin ?? currentProfile(readConfig())?.baseUrl
  if (!origin) throw new CliError('Missing gateway. Pass a URL, set TB_BASE_URL or run tb login.')
  return origin
}

/** TB_SK without TB_BASE_URL is bound to the active login, if one exists. */
export function implicitKeyGateway(profileUrl: string | undefined): string | undefined {
  return process.env.TB_SK ? process.env.TB_BASE_URL || profileUrl : profileUrl
}

/** Administrators and recipients use personal keys, never saved device registrations. */
function accountTarget(opts: Parameters<typeof resolveTarget>[0], normalize: (url: string) => string) {
  const target = resolveTarget(opts)
  const baseUrl = normalize(requireTarget(target).baseUrl)
  const source = implicitKeyGateway(currentProfile(readConfig())?.baseUrl)
  if (!target.sk || (!opts.sk && source && normalize(source) !== baseUrl)) {
    throw new CliError('Log in to the target gateway first, or provide a matching gateway and key.', 'permission_denied')
  }
  return { ...target, baseUrl }
}

export function deviceApiTarget(opts: Parameters<typeof resolveTarget>[0]) {
  return accountTarget(opts, projectOrigin)
}

/** Ordinary authenticated discovery can use a gateway under a proxy prefix. */
export function resourceApiTarget(opts: Parameters<typeof resolveTarget>[0]) {
  return accountTarget(opts, url => url.replace(/\/+$/, ''))
}

export function pairingExpired(pair: DevicePairing): boolean {
  return !!pair.expiresAt && Date.parse(pair.expiresAt) <= Date.now()
}

/** Re-check under a short lock. Concurrent approval must not silently replace another key. */
export function storePairing(next: DevicePairing, previousKeyId?: string) {
  const file = storeFile()
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    assertPrivate(dirname(file), true)
    const release = lockfile.lockSync(file, { realpath: false })
    try {
      const devices = load()
      const index = devices.findIndex(d => d.origin === next.origin && d.deviceId === next.deviceId)
      const current = devices[index]
      if (current?.keyId !== previousKeyId || (current && !current.expiresAt && next.expiresAt)) {
        throw new CliError('Device pairing changed. Review the issued key before reconnecting.', 'conflict')
      }
      if (index >= 0) devices.splice(index, 1)
      devices.push(credential.parse(next))
      writeFileAtomic.sync(file, JSON.stringify({ version: 1, devices }), { mode: 0o600 })
    } finally {
      release()
    }
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError('Cannot save device credentials. Ask the administrator to review issued key ' + next.keyId, 'unavailable')
  }
}
