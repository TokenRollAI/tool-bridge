import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { isTBError, TBError } from '@tool-bridge/core'
import { createHash, randomUUID } from 'node:crypto'
import writeFileAtomic from 'write-file-atomic'
import lockfile from 'proper-lockfile'
import { z } from 'zod/v4'
import { devicePairing, pairingExpired } from '../pairingCredentials'
import { deviceNameSchema, projectOrigin } from './address'
import { projectResults } from './contract'
import { configDir } from '../config'

const grantSchema = projectResults.info.extend({
  origin: z.string(),
  keyId: z.uuid(),
  pairingKeyId: z.uuid().optional(),
  root: z.string().refine(isAbsolute),
  dev: z.string(),
  ino: z.string(),
  birthtimeNs: z.string(),
})
const storeSchema = z.strictObject({ version: z.literal(1), grants: z.array(grantSchema) })
  .refine(({ grants }) => new Set(grants.map(g => g.name + '/' + g.keyId)).size === grants.length)

export type ProjectGrant = z.infer<typeof grantSchema>
type Scope = Pick<ProjectGrant, 'origin' | 'deviceId'>
type GrantRequest = Pick<ProjectGrant, 'name' | 'root' | 'keyId' | 'editable' | 'commands' | 'expiresAt'>

function scopeFor(baseUrl: string, deviceId: string): Scope {
  if (!deviceNameSchema.safeParse(deviceId).success) throw new TBError('invalid_argument', 'Invalid project device id')
  return { origin: projectOrigin(baseUrl), deviceId }
}

function storePath({ origin, deviceId }: Scope): string {
  const id = createHash('sha256').update(JSON.stringify([origin, deviceId])).digest('hex')
  return join(configDir(), 'projects', id + '.json')
}

function assertPrivate(path: string, directory: boolean): void {
  const st = lstatSync(path)
  if (!(directory ? st.isDirectory() : st.isFile())
    || (process.platform !== 'win32' && (st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0))) {
    throw new TBError('unavailable', 'Project grant storage must be private to this user')
  }
}

function load(scope: Scope): ProjectGrant[] {
  const file = storePath(scope)
  try {
    assertPrivate(dirname(file), true)
    assertPrivate(file, false)
    const { grants } = storeSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
    if (grants.every(g => g.origin === scope.origin && g.deviceId === scope.deviceId)) return grants
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    if (isTBError(err)) throw err
  }
  throw new TBError('unavailable', 'Cannot read project grants')
}

// Never hold the lock while waiting for approval. Re-read all grants inside the lock.
function mutate(scope: Scope, change: (grants: ProjectGrant[]) => void): void {
  const file = storePath(scope)
  const dir = dirname(file)
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    assertPrivate(dir, true)
    const unlock = lockfile.lockSync(file, { realpath: false })
    try {
      const grants = load(scope)
      change(grants)
      writeFileAtomic.sync(file, JSON.stringify({ version: 1, grants }), { mode: 0o600 })
    } finally {
      unlock()
    }
  } catch (err) {
    if (isTBError(err)) throw err
    if ((err as NodeJS.ErrnoException).code === 'ELOCKED') {
      throw new TBError('conflict', 'Another process is updating shares. Retry after it finishes.')
    }
    throw new TBError('unavailable', 'Cannot update project grants. Check tb share list before retrying.')
  }
}

function contains(root: string, path: string): boolean {
  const suffix = relative(root, path)
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep)
}

// The share itself must never expose the local policy store or the CLI credentials.
// Called in the locked update after configDir exists and on every subsequent access.
function assertSeparateRoot(grant: ProjectGrant): void {
  const privateRoot = realpathSync(configDir())
  if (contains(grant.root, privateRoot) || contains(privateRoot, grant.root)) {
    throw new TBError('invalid_argument', 'The shared project cannot overlap the Tool Bridge config directory')
  }
}

function directory(id: string) {
  try {
    const root = realpathSync(id)
    const st = lstatSync(root, { bigint: true })
    if (st.isDirectory()) {
      return { root, dev: String(st.dev), ino: String(st.ino), birthtimeNs: String(st.birthtimeNs) }
    }
  } catch {
    // Native filesystem errors include device-local absolute paths.
  }
  throw new TBError('invalid_argument', 'Project root must be an accessible directory')
}

function sameDirectory(grant: ProjectGrant, current: ReturnType<typeof directory>): boolean {
  return grant.root === current.root && grant.dev === current.dev && grant.ino === current.ino
    && grant.birthtimeNs === current.birthtimeNs
}

export function projectGrantStatus(grant: ProjectGrant): 'active' | 'expired' | 'unavailable' {
  if (grant.expiresAt && Date.parse(grant.expiresAt) <= Date.now()) return 'expired'
  try {
    const pairing = devicePairing(grant.origin, grant.deviceId)
    if (pairing?.keyId !== grant.pairingKeyId) return 'unavailable'
    if (pairing && pairingExpired(pairing)) return 'expired'
    assertSeparateRoot(grant)
    if (sameDirectory(grant, directory(grant.root))) return 'active'
  } catch {
    // A missing or replaced root must not take other projects offline.
  }
  return 'unavailable'
}

export function listProjectGrants(baseUrl: string, deviceId: string, includeInactive = false): ProjectGrant[] {
  const grants = load(scopeFor(baseUrl, deviceId))
  return includeInactive ? grants : grants.filter(grant => projectGrantStatus(grant) === 'active')
}

export function requireProjectGrant(baseUrl: string, deviceId: string, name: string, keyId: string): ProjectGrant {
  const grant = load(scopeFor(baseUrl, deviceId)).find(g => g.name === name && g.keyId === keyId)
  if (!grant || projectGrantStatus(grant) !== 'active') {
    throw new TBError('permission_denied', 'No active project grant for this key')
  }
  return grant
}

function covers(previous: ProjectGrant, grant: ProjectGrant): boolean {
  return (!grant.editable || previous.editable)
    && grant.commands.every(command => previous.commands.includes(command))
    && (!previous.expiresAt || (!!grant.expiresAt && Date.parse(grant.expiresAt) <= Date.parse(previous.expiresAt)))
}

export async function saveProjectGrant(
  baseUrl: string, deviceId: string, request: GrantRequest,
  confirm: (grant: ProjectGrant) => Promise<void>,
): Promise<ProjectGrant> {
  const scope = scopeFor(baseUrl, deviceId)
  const pairing = devicePairing(scope.origin, deviceId)
  if (pairing && pairingExpired(pairing)) throw new TBError('permission_denied', 'Device pairing expired. Run tb connect --pair first.')
  const parsed = grantSchema.safeParse({
    ...request, ...scope, ...directory(request.root), binding: randomUUID(),
    ...(pairing ? { pairingKeyId: pairing.keyId } : {}),
  })
  if (!parsed.success) throw new TBError('invalid_argument', 'Invalid project share')
  const grant = parsed.data
  const lookup = (grants: ProjectGrant[]) => {
    const peers = grants.filter(g => g.name === grant.name)
    if (peers.some(g => !sameDirectory(g, grant))) {
      throw new TBError('conflict', 'Project name belongs to another directory. Choose a new name or revoke its shares first.')
    }
    return peers.find(g => g.keyId === grant.keyId)
  }
  const previous = lookup(load(scope))
  const sameIdentity = previous?.pairingKeyId === grant.pairingKeyId
  if (sameIdentity && previous && !previous.expiresAt && grant.expiresAt) {
    throw new TBError('conflict', 'A permanent share already exists. Revoke it first or use a different key ID for temporary access.')
  }
  if (!previous || !sameIdentity || !covers(previous, grant)) {
    await confirm(grant)
  } else if (covers(grant, previous) && projectGrantStatus(previous) === 'active') {
    return previous
  }
  mutate(scope, (grants) => {
    // A revoke, change of recipient scope or root replacement invalidates pending approval.
    const current = lookup(grants)
    assertSeparateRoot(grant)
    if (current?.binding !== previous?.binding || projectGrantStatus(grant) !== 'active'
      || !sameDirectory(grant, directory(request.root))) {
      throw new TBError('conflict', 'Project or grant changed during approval. Review the share again.')
    }
    if (current) grants.splice(grants.indexOf(current), 1)
    grants.push(grant)
  })
  return grant
}

export function revokeProjectGrant(baseUrl: string, deviceId: string, name: string, keyId: string): void {
  mutate(scopeFor(baseUrl, deviceId), (grants) => {
    const index = grants.findIndex(g => g.name === name && g.keyId === keyId)
    if (index < 0) throw TBError.notFound('No matching project grant')
    grants.splice(index, 1)
  })
}
