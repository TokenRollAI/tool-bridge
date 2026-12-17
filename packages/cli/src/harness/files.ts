import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, unlinkSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import { createHash } from 'node:crypto'
import lockfile from 'proper-lockfile'
import { privateStorage } from '../workspace/files'
import { CliError } from '../cliError'
import { configDir } from '../config'

export interface FileState {
  identity?: string
  mode?: number
  path: string
  text?: string
}
export interface Change {
  after?: string
  before: FileState
}

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function receiptRoot() {
  return join(configDir(), 'harness')
}

function unsafe(): never {
  throw new CliError('Check harness file paths, ownership, permissions, encoding and links.', 'permission_denied')
}

export function fits(path: string, text: string) {
  return Buffer.byteLength(text) <= (dirname(path) === receiptRoot() ? 128 * 1024 : 8 * 1024 * 1024)
}

function stat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })
}

function parents(file: string) {
  if (!isAbsolute(file) || resolve(file) !== file || /[\p{C}\p{Zl}\p{Zp}]/u.test(file)) unsafe()
  for (let path = dirname(file); path !== dirname(path); path = dirname(path)) {
    // On macOS the system temporary paths begin with /var or /tmp.
    if (process.platform === 'darwin' && (path === '/var' || path === '/tmp')) break
    const current = stat(path)
    if (!current) continue
    if (!current.isDirectory()) unsafe()
    if (path === receiptRoot() || path === configDir()) privateStorage(current, true)
  }
}

export function readFile(path: string): FileState {
  parents(path)
  const info = stat(path)
  if (!info) return { path }
  if (!info.isFile() || info.nlink !== 1 || info.size > 8 * 1024 * 1024) unsafe()
  if (process.platform !== 'win32' && (info.uid !== process.getuid?.() || (info.mode & 0o022))) unsafe()
  if (dirname(path) === receiptRoot()) privateStorage(info, false)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const current = fstatSync(fd)
    if (current.dev !== info.dev || current.ino !== info.ino || current.nlink !== 1 || current.size !== info.size) unsafe()
    const buffer = Buffer.alloc(current.size + 1)
    if (readSync(fd, buffer) !== current.size) unsafe()
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, current.size))
    return { path, text, mode: current.mode & 0o777, identity: [current.dev, current.ino].join(':') }
  } finally {
    closeSync(fd)
  }
}

function replace(before: FileState, text?: string) {
  const path = before.path
  if (text !== undefined && !fits(path, text)) unsafe()
  parents(path)
  if (text !== undefined) mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  if (digest(readFile(path)) !== digest(before)) throw new CliError('File changed. Review the plan again.', 'conflict')
  if (before.mode !== undefined && !(before.mode & 0o200)) unsafe()
  if (text === undefined) unlinkSync(path)
  else writeFileAtomic.sync(path, text, { mode: before.mode ?? 0o600 })
}

// Each replace is atomic. A failed batch only restores files that still
// contain our own output. Never restore an old copy over an external edit.
export function applyChanges(changes: Change[]) {
  const written: Change[] = []
  try {
    for (const change of changes) {
      replace(change.before, change.after)
      written.push(change)
    }
  } catch (cause) {
    let incomplete = false
    for (const { before, after } of written.reverse()) {
      try {
        const current = readFile(before.path)
        if (current.text !== after) incomplete = true
        else replace(current, before.text)
      } catch {
        incomplete = true
      }
    }
    if (incomplete) throw new CliError('Some files changed during recovery. Review harness doctor before proceeding.', 'conflict')
    throw cause
  }
}

export async function withInstallLock<T>(run: () => T) {
  const root = receiptRoot()
  const path = join(root, 'changes.lock')
  parents(path)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  parents(path)
  if (stat(path)?.isSymbolicLink()) unsafe()
  const release = await lockfile.lock(root, { lockfilePath: path, realpath: false })
  try {
    return run()
  } finally {
    await release()
  }
}

export function safeFailure(cause: unknown): never {
  if (cause instanceof CliError) throw cause
  if ((cause as NodeJS.ErrnoException)?.code === 'ELOCKED') {
    throw new CliError('Another harness change is in progress. Review again when it finishes.', 'conflict')
  }
  throw new CliError('Cannot process local harness settings. Check configuration and file permissions.', 'unavailable')
}
