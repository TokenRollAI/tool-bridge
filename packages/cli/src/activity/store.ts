import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, type Stats, unlinkSync,
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import { createHash } from 'node:crypto'
import lockfile from 'proper-lockfile'
import { z } from 'zod/v4'
import type { HistoryDetails } from './historyTypes'
import { activityState } from './input'
import { CliError } from '../cliError'
import { configDir } from '../config'

// One bounded, latest-only snapshot across all labels, newest first.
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

export function hash(...parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export function storageError() {
  return new CliError('Cannot use local activity storage. Check permissions, links and file contents.', 'unavailable')
}

function privateEntry(info: Stats, limit: number | 'directory', writing: boolean) {
  if (limit === 'directory' ? !info.isDirectory() : !info.isFile() || info.nlink !== 1 || info.size > limit) throw storageError()
  if (process.platform === 'win32') return
  const required = (limit === 'directory' ? 0o500 : 0o400) | (writing ? 0o200 : 0)
  if (info.uid !== process.getuid?.() || (info.mode & 0o077) || (info.mode & required) !== required) throw storageError()
}

function stat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })
}

export function storage(mode: 'read' | 'create' | 'write') {
  const config = configDir()
  if (!isAbsolute(config) || stat(dirname(config))?.isSymbolicLink()) throw storageError()
  const dir = join(config, 'activity')
  for (const path of [config, dir]) {
    let info = stat(path)
    if (!info && mode === 'create') {
      mkdirSync(path, { recursive: true, mode: 0o700 })
      info = stat(path)
    }
    if (!info) return
    privateEntry(info, 'directory', mode !== 'read')
  }
  return join(dir, 'sessions.json')
}

export function readPrivate(file: string, limit: number, writing = false) {
  const info = stat(file)
  if (!info) return
  privateEntry(info, limit, writing)
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const current = fstatSync(fd)
    privateEntry(current, limit, writing)
    const buffer = Buffer.alloc(current.size + 1)
    if (readSync(fd, buffer) !== current.size) throw storageError()
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, current.size))
  } finally {
    closeSync(fd)
  }
}

export function writePrivate(file: string, data: string, limit: number) {
  const info = stat(file)
  if (info) privateEntry(info, limit, true)
  if (Buffer.byteLength(data) > limit) throw storageError()
  writeFileAtomic.sync(file, data, { mode: 0o600 })
}

// History writes and clears participate in the same critical section as legacy hooks.
export async function withActivityLock<T>(mode: 'create' | 'write', change: (file: string) => T): Promise<T | undefined> {
  try {
    const file = storage(mode)
    if (!file && mode === 'write') return
    if (!file || stat(file + '.lock')?.isSymbolicLink()) throw storageError()
    const release = await lockfile.lock(file, {
      realpath: false,
      retries: { retries: 10, minTimeout: 10, maxTimeout: 100, randomize: true },
    })
    try {
      if (storage('write') !== file) throw storageError()
      return change(file)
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

function parseSnapshot(raw: string | undefined) {
  return raw === undefined ? [] : snapshot.parse(JSON.parse(raw))
}

export async function recordActivity(
  label: string, event: { session: string, state: z.infer<typeof activityState> }, herdr = false, details?: HistoryDetails,
) {
  const history = details === undefined ? undefined : await import('./historyStore')
  await withActivityLock('create', (file) => {
    const workspace = hash(label)
    const session = details === undefined ? hash(label, event.session) : hash(label, details.source, details.project ?? '', event.session)
    const previous = readPrivate(file, maxBytes, true)
    const rows = parseSnapshot(previous).filter(row => row.session !== session || row.workspace !== workspace)
    // Only an opt-in local hint. Never dispatch to an address from the payload.
    const terminal = herdr ? herdrId.safeParse(process.env.HC_TERMINAL_ID).data : undefined
    const row = { session, terminal, state: event.state, updatedAt: new Date().toISOString() }
    rows.unshift({ workspace, ...row })
    // Validate both files before replacing either. Restore the snapshot on a failed
    // second rename. A process crash between renames is not a two-file transaction.
    const saveHistory = history && details !== undefined && history.prepareHistory(file, workspace, details, row)
    writePrivate(file, JSON.stringify(rows.slice(0, capacity)), maxBytes)
    if (saveHistory) {
      try {
        saveHistory()
      } catch (error) {
        if (previous === undefined) unlinkSync(file)
        else writePrivate(file, previous, maxBytes)
        throw error
      }
    }
  })
}

export function activityReport(label: string, staleAfter: number) {
  try {
    const workspace = hash(label)
    const file = storage('read')
    const rows = file ? parseSnapshot(readPrivate(file, maxBytes)) : []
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
