import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, type Stats,
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import { createHash } from 'node:crypto'
import lockfile from 'proper-lockfile'
import { z } from 'zod/v4'
import { activityState } from './input'
import { CliError } from '../cliError'
import { configDir } from '../config'

// One bounded snapshot across all labels, newest first. No per-event history.
const capacity = 512
const maxBytes = 128 * 1024
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const herdrId = z.string().regex(/^t[a-z0-9]{1,12}$/)
const snapshot = z.array(z.strictObject({
  workspace: digest,
  session: digest,
  terminal: herdrId.optional(),
  state: activityState,
  updatedAt: z.iso.datetime({ precision: 3 }),
})).max(capacity)

function hash(...parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function storageError() {
  return new CliError('Cannot use local activity storage. Check permissions, links and file contents.', 'unavailable')
}

function privateEntry(info: Stats, directory: boolean) {
  if (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1 || info.size > maxBytes) throw storageError()
  if (process.platform !== 'win32' && (info.uid !== process.getuid?.() || (info.mode & 0o077))) throw storageError()
}

function stat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })
}

function storage(create: boolean) {
  const config = configDir()
  if (!isAbsolute(config) || stat(dirname(config))?.isSymbolicLink()) throw storageError()
  const dir = join(config, 'activity')
  for (const path of [config, dir]) {
    if (create) mkdirSync(path, { recursive: true, mode: 0o700 })
    const info = stat(path)
    if (!info) return
    privateEntry(info, true)
  }
  return join(dir, 'sessions.json')
}

function read(file: string) {
  const info = stat(file)
  if (!info) return []
  privateEntry(info, false)
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const current = fstatSync(fd)
    privateEntry(current, false)
    const buffer = Buffer.alloc(current.size + 1)
    if (readSync(fd, buffer) !== current.size) throw storageError()
    return snapshot.parse(JSON.parse(buffer.toString('utf8', 0, current.size)))
  } finally {
    closeSync(fd)
  }
}

export async function recordActivity(label: string, event: { session: string, state: z.infer<typeof activityState> }, herdr = false) {
  try {
    const file = storage(true)
    if (!file || stat(file + '.lock')?.isSymbolicLink()) throw storageError()
    const release = await lockfile.lock(file, {
      realpath: false,
      retries: { retries: 10, minTimeout: 10, maxTimeout: 100, randomize: true },
    })
    try {
      if (storage(false) !== file) throw storageError()
      const workspace = hash(label)
      const session = hash(label, event.session)
      const rows = read(file).filter(row => row.session !== session || row.workspace !== workspace)
      // Only an opt-in local hint. Never dispatch to an address from the payload.
      const terminal = herdr ? herdrId.safeParse(process.env.HC_TERMINAL_ID).data : undefined
      rows.unshift({ workspace, session, terminal, state: event.state, updatedAt: new Date().toISOString() })
      writeFileAtomic.sync(file, JSON.stringify(rows.slice(0, capacity)), { mode: 0o600 })
    } finally {
      await release()
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOCKED') {
      throw new CliError('Local activity storage is busy. Try again.', 'conflict')
    }
    throw storageError()
  }
}

export function activityReport(label: string, staleAfter: number) {
  try {
    const workspace = hash(label)
    const file = storage(false)
    const rows = file ? read(file) : []
    const now = Date.now()
    return {
      items: rows.filter(row => row.workspace === workspace).map(({ session, terminal, state, updatedAt }) => ({
        session, ...(terminal && { terminal }), state, updatedAt, stale: state === 'running' && now - Date.parse(updatedAt) > staleAfter,
      })),
    }
  } catch {
    throw storageError()
  }
}
