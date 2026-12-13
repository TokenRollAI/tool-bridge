import { constants, lstatSync, realpathSync, type Stats } from 'node:fs'
import { basename, dirname, join, posix, resolve } from 'node:path'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { isTBError, TBError } from '@tool-bridge/core'
import writeFileAtomic from 'write-file-atomic'
import { createHash } from 'node:crypto'
import { isUtf8 } from 'node:buffer'
import ignore from 'ignore'
import type { GrepOptions, ProjectEdit } from './contract'
import type { ProjectGrant } from './grants'
import { isAgentSessionFile } from '../agentSession'
import { searchText } from './fileSearch'

const MAX_BYTES = 256 * 1024
const MAX_DEPTH = 32
const MAX_VISITS = 8192
const MAX_SEARCH_BYTES = 8 * 1024 * 1024
const MAX_REVIEW_BYTES = 32 * 1024 * 1024
const MAX_REVIEWS = 4
let activeReviews = 0
const excluded = new Set([
  'node_modules', 'bower_components', 'vendor', 'pods', 'venv', '__pycache__',
  'dist', 'build', 'coverage', 'out', 'target', 'obj', 'generated', 'tmp', 'deps',
  'authorized_keys', 'known_hosts', 'netrc', 'htpasswd',
])
const privateName = /(?:^|[-_.])(?:secrets?|credentials?|passwords?|tokens?|(?:api|private)[-_]?keys?|service[-_]?account|id_(?:rsa|dsa|ecdsa|ed25519)|kubeconfig|env)(?:$|[-_.])/i
const excludedSuffix = /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|tfstate|sqlite3?|db|bak|orig|swp|map|class|o|pyc|\d{1,10})$|~$/i

interface Entry {
  absolute: string
  path: string
  stat: Stats
}

interface Directory extends Entry {
  rules: { matcher: ignore.Ignore, prefix: string }[]
}

interface WalkBudget {
  checkpoint?: () => void
  inspect?: (bytes: number) => void
  truncated: boolean
  visits: number
}

function invalid(message: string): never {
  throw new TBError('invalid_argument', message)
}

function conflict(): never {
  throw new TBError('conflict', 'Project file changed. Read the file again before editing.')
}

// Never forward filesystem exceptions (including the device's absolute path) to callers.
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (isTBError(error)) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') throw TBError.notFound()
    if (code === 'EACCES' || code === 'EPERM') throw new TBError('permission_denied', 'Project file access denied')
    throw new TBError('unavailable', 'Project file operation failed')
  }
}

function invalidName(name: string): boolean {
  return /[\\:]|[. ]$/.test(name) || Array.from(name).some(char => char.charCodeAt(0) < 32)
}

function partsOf(path: string): string[] {
  if (typeof path !== 'string' || path.length > 4096 || path.startsWith('/')) invalid('Expected a relative project path')
  const parts = path.split('/').filter(part => part !== '' && part !== '.')
  if (parts.length > MAX_DEPTH || parts.some(part => part === '..' || invalidName(part))) invalid('Invalid project path')
  return parts
}

function excludedName(name: string): boolean {
  return name.startsWith('.') || excluded.has(name.toLowerCase()) || privateName.test(name) || excludedSuffix.test(name)
}

function sameFile(a: Stats, b: Stats): boolean {
  return a.ino === b.ino && a.dev === b.dev
}

async function statIfPresent(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

function versionOf(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

function fileFilter(glob: string | undefined, base?: string) {
  if (glob !== undefined && (!glob || glob.length > 512 || /^[!#]/.test(glob) || /[\r\n]/.test(glob))) {
    invalid('Expected a single positive glob')
  }
  const include = glob ? ignore().add(glob) : undefined
  return (path: string) => !include || include.ignores(glob?.includes('/') && base !== undefined
    ? posix.relative(base, path)
    : basename(path))
}

// Read from a checked descriptor with a hard bound even if the file grows during the read.
async function textOf(file: Entry): Promise<string | undefined> {
  if (!file.stat.isFile() || file.stat.nlink !== 1 || file.stat.size > MAX_BYTES) return undefined
  const fd = await open(file.absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const current = await fd.stat()
    if (!sameFile(file.stat, current) || current.nlink !== 1 || current.size !== file.stat.size) conflict()
    if (await realpath(file.absolute) !== file.absolute) conflict()
    const bytes = Buffer.alloc(current.size + 1)
    let n = 0
    while (n < bytes.length) {
      const { bytesRead } = await fd.read(bytes, n, bytes.length - n)
      if (!bytesRead) break
      n += bytesRead
    }
    if (n !== current.size || (await fd.stat()).ctimeMs !== current.ctimeMs) conflict()
    const content = bytes.subarray(0, n)
    if (content.includes(0) || !isUtf8(content)) return undefined
    const text = content.toString()
    return isAgentSessionFile(text) ? undefined : text
  } finally {
    await fd.close()
  }
}

async function directory(entry: Entry, parent?: Directory, budget?: WalkBudget): Promise<Directory> {
  if (!entry.stat.isDirectory()) throw TBError.notFound()
  const rules = [...(parent?.rules ?? [])]
  for (const name of ['.gitignore', '.ignore', '.rgignore', '.tbignore']) {
    const absolute = join(entry.absolute, name)
    const stat = await statIfPresent(absolute)
    if (!stat) continue
    if (stat.size > 64 * 1024) throw new TBError('permission_denied', 'Project ignore rules exceed 64 KiB')
    budget?.inspect?.(stat.size)
    const text = await textOf({ path: name, absolute, stat })
    if (text === undefined) {
      throw new TBError('permission_denied', 'Cannot safely apply project ignore rules')
    }
    rules.push({ prefix: entry.path ? entry.path + '/' : '', matcher: ignore().add(text) })
  }
  return { ...entry, rules }
}

// Direct reads and edits walk the same checked ancestors as browsing and search.
async function child(dir: Directory, name: string): Promise<Entry | undefined> {
  if (invalidName(name) || excludedName(name)) return undefined
  const path = dir.path ? dir.path + '/' + name : name
  if (path.length > 4096 || path.split('/').length > MAX_DEPTH) return undefined
  const absolute = join(dir.absolute, name)
  const stat = await statIfPresent(absolute)
  if (!stat || !(stat.isDirectory() || (stat.isFile() && stat.nlink === 1))) return undefined
  const target = stat.isDirectory() ? path + '/' : path
  for (let i = dir.rules.length - 1; i >= 0; i--) {
    const { matcher, prefix } = dir.rules[i]!
    const result = matcher.test(target.slice(prefix.length))
    if (result.ignored) return undefined
    if (result.unignored) break
  }
  if (await realpath(absolute) !== absolute) return undefined
  return { path, absolute, stat }
}

function replaceExactly(content: string, edits: ProjectEdit[]): string {
  if (!Array.isArray(edits) || !edits.length || edits.length > 128) invalid('Expected 1–128 edits')
  let size = Buffer.byteLength(content)
  const patches = edits.map((edit) => {
    if (typeof edit?.oldText !== 'string' || !edit.oldText || typeof edit.newText !== 'string'
      || edit.newText.includes('\0') || edit.newText.length > MAX_BYTES) invalid('Invalid text edit')
    const { oldText, newText } = edit
    const start = content.indexOf(oldText)
    if (start < 0 || content.indexOf(oldText, start + 1) >= 0) {
      throw new TBError('conflict', 'Each edit must match exactly once in the original file')
    }
    size += Buffer.byteLength(newText) - Buffer.byteLength(oldText)
    return { start, end: start + oldText.length, newText }
  }).sort((a, b) => a.start - b.start)
  if (size > MAX_BYTES) invalid('Edited file exceeds 256 KiB')
  let output = ''
  let offset = 0
  for (const patch of patches) {
    if (patch.start < offset) throw new TBError('conflict', 'Overlapping edits')
    output += content.slice(offset, patch.start) + patch.newText
    offset = patch.end
  }
  output += content.slice(offset)
  if (Buffer.from(output).toString() !== output) invalid('Edit must preserve valid UTF-8')
  return output
}

class ReviewView {
  readonly summary
  private readonly paths

  // A null payload is a browsable directory. The empty string is a valid text file.
  constructor(private readonly entries: ReadonlyMap<string, string | null>, grant: ProjectGrant) {
    // Frame names and content hashes independently of platform sort order,
    // locale and directory enumeration. Binding IDs are per recipient.
    const { origin, deviceId, pairingKeyId, name, root, dev, ino, birthtimeNs } = grant
    const hash = createHash('sha256').update(JSON.stringify([
      'tb-project-v1', origin, deviceId, pairingKeyId, name, root, dev, ino, birthtimeNs,
    ]))
    let files = 0
    let bytes = 0
    this.paths = [...entries.keys()].sort()
    for (const path of this.paths) {
      const content = entries.get(path) ?? null
      if (content !== null) {
        files++
        bytes += Buffer.byteLength(content)
      }
      hash.update(JSON.stringify([path, content === null ? null : versionOf(content)]))
    }
    this.summary = { revision: 'tb-project-v1:' + hash.digest('hex'), files, bytes }
  }

  private get(input: string) {
    const path = partsOf(input).join('/')
    const content = this.entries.get(path)
    if (content === undefined) throw TBError.notFound()
    return { path, content }
  }

  read(input: string) {
    const { content } = this.get(input)
    if (content === null) invalid('Expected a file')
    return { revision: this.summary.revision, content, version: versionOf(content) }
  }

  list(input: string) {
    const { path, content } = this.get(input)
    if (content !== null) invalid('Expected a directory')
    const entries: { kind: 'directory' | 'file', name: string }[] = []
    for (const [key, text] of this.entries) {
      if (!key || posix.dirname(key) !== (path || '.')) continue
      entries.push({ name: posix.basename(key), kind: text === null ? 'directory' : 'file' })
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    return { revision: this.summary.revision, entries: entries.slice(0, 500), truncated: entries.length > 500 }
  }

  async grep(pattern: string, input: string, options: GrepOptions) {
    const { path, content } = this.get(input)
    const include = fileFilter(options.glob, content === null ? path : undefined)
    const { entries, paths } = this
    let remaining = MAX_SEARCH_BYTES
    async function* texts() {
      for (const key of paths) {
        const text = entries.get(key)
        if (!text || (path && key !== path && !key.startsWith(path + '/')) || !include(key)) continue
        remaining -= Buffer.byteLength(text)
        if (remaining < 0) return
        yield { path: key, text }
      }
    }
    const result = await searchText(texts(), pattern, options)
    return { revision: this.summary.revision, ...result, truncated: result.truncated || remaining < 0 }
  }
}

// write-file-atomic serializes writes only. Include the version check in the same
// per-file critical section across all project handles in this device process.
const pending = new Map<string, Promise<unknown>>()

export class ProjectFiles {
  private readonly root: Entry

  constructor(root: string) {
    try {
      const path = resolve(root)
      const stat = lstatSync(path)
      if (!stat.isDirectory()) throw TBError.notFound()
      this.root = { absolute: realpathSync.native(path), stat, path: '' }
    } catch {
      throw new TBError('invalid_argument', 'Expected an existing project directory')
    }
  }

  private async locate(path: string, budget?: WalkBudget): Promise<{ dir?: Directory, entry: Entry }> {
    const parts = partsOf(path)
    const { absolute, stat } = this.root
    if (!sameFile(stat, await lstat(absolute)) || await realpath(absolute) !== absolute) conflict()
    let entry = this.root
    let dir = await directory(entry, undefined, budget)
    for (const name of parts) {
      const next = await child(dir, name)
      if (!next) throw TBError.notFound()
      entry = next
      if (entry.stat.isDirectory()) dir = await directory(entry, dir, budget)
      else if (entry.path !== parts.join('/')) throw TBError.notFound()
    }
    return entry.stat.isDirectory() ? { entry, dir } : { entry }
  }

  private async* walk(dir: Directory, mode: 'list' | 'grep' | 'review', budget: WalkBudget): AsyncGenerator<Entry> {
    const handle = await opendir(dir.absolute)
    for await (const item of handle) {
      if (++budget.visits > MAX_VISITS || dir.path.split('/').length >= MAX_DEPTH) {
        if (mode === 'review') invalid('Project review exceeds 8192 entries or 32 levels. Share a smaller directory.')
        budget.truncated = true
        return
      }
      if (budget.visits % 64 === 0) budget.checkpoint?.()
      const entry = await child(dir, item.name)
      if (!entry) continue
      if (mode !== 'grep' || entry.stat.isFile()) yield entry
      if (mode !== 'list' && entry.stat.isDirectory()) {
        yield* this.walk(await directory(entry, dir, budget), mode, budget)
        if (budget.visits > MAX_VISITS) return
      }
    }
  }

  // The digest and the result must use exactly the same bytes. Keep one
  // per-request view on the device and never reopen a file after verification.
  async review<T>(
    grant: ProjectGrant, expected: string | undefined, authorize: () => void,
    use: (view: ReviewView) => T | Promise<T>,
  ): Promise<T> {
    if (activeReviews >= MAX_REVIEWS) throw new TBError('rate_limited', 'Too many concurrent project reviews', { retryable: true })
    activeReviews++
    try {
      return await guarded(async () => {
        let remaining = MAX_REVIEW_BYTES
        const budget = {
          visits: 0, truncated: false, checkpoint: authorize,
          inspect(size: number) {
            remaining -= size
            if (remaining < 0) invalid('Project review exceeds 32 MiB. Share a smaller directory.')
          },
        }
        const { dir } = await this.locate('.', budget)
        const entries = new Map<string, string | null>([['', null]])
        for await (const entry of this.walk(dir!, 'review', budget)) {
          if (entry.stat.isDirectory()) entries.set(entry.path, null)
          else if (entry.stat.size <= MAX_BYTES) {
            budget.inspect(entry.stat.size)
            const content = await textOf(entry)
            if (content !== undefined) entries.set(entry.path, content)
          }
        }
        authorize()
        const view = new ReviewView(entries, grant)
        if (expected !== undefined && expected !== view.summary.revision) {
          throw new TBError('conflict', 'Project revision changed. Ask for an updated review request.')
        }
        return use(view)
      })
    } finally {
      activeReviews--
    }
  }

  async list(path = '.') {
    return guarded(async () => {
      const { dir } = await this.locate(path)
      if (!dir) invalid('Expected a directory')
      const budget = { visits: 0, truncated: false }
      const entries: { kind: 'file' | 'directory', name: string }[] = []
      for await (const item of this.walk(dir, 'list', budget)) {
        if (entries.length === 500) {
          budget.truncated = true
          break
        }
        entries.push({ name: basename(item.path), kind: item.stat.isDirectory() ? 'directory' : 'file' })
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      return { entries, truncated: budget.truncated }
    })
  }

  private async snapshot(path: string) {
    const { entry } = await this.locate(path)
    const content = await textOf(entry)
    if (content === undefined) invalid('Expected a UTF-8 text file of at most 256 KiB')
    return { entry, content, version: versionOf(content) }
  }

  async read(path: string) {
    return guarded(async () => {
      const { content, version } = await this.snapshot(path)
      return { content, version }
    })
  }

  async edit(path: string, version: string, edits: ProjectEdit[], authorize?: () => void) {
    return guarded(async () => {
      const key = join(this.root.absolute, ...partsOf(path))
      const run = async () => {
        authorize?.()
        const { entry, content, version: current } = await this.snapshot(path)
        if (current !== version) conflict()
        const updated = replaceExactly(content, edits)
        await writeFileAtomic(entry.absolute, updated, {
          mode: entry.stat.mode & 0o777,
          tmpfileCreated: async (temp) => {
            if (dirname(temp) !== dirname(entry.absolute)) conflict()
            const fresh = await this.snapshot(path)
            if (!sameFile(fresh.entry.stat, entry.stat) || fresh.entry.stat.ctimeMs !== entry.stat.ctimeMs
              || fresh.version !== version) conflict()
            authorize?.()
          },
        })
        return { version: versionOf(updated) }
      }
      const task = (pending.get(key) ?? Promise.resolve()).then(run, run)
      pending.set(key, task)
      try {
        return await task
      } finally {
        if (pending.get(key) === task) pending.delete(key)
      }
    })
  }

  async grep(pattern: string, path = '.', options: GrepOptions = {}) {
    return guarded(async () => {
      const { entry, dir } = await this.locate(path)
      const budget = { visits: 0, truncated: false }
      const entries = dir ? this.walk(dir, 'grep', budget) : [entry]
      const include = fileFilter(options.glob, dir?.path)
      async function* texts() {
        let remaining = MAX_SEARCH_BYTES
        for await (const file of entries) {
          if (!include(file.path)) continue
          if (file.stat.size > MAX_BYTES) {
            budget.truncated = true
            continue
          }
          // Count all inspected bytes, including binary input we will discard.
          remaining -= file.stat.size
          if (remaining < 0) {
            budget.truncated = true
            break
          }
          const text = await textOf(file)
          if (text !== undefined) yield { path: file.path, text }
        }
      }
      const result = await searchText(texts(), pattern, options)
      return { matches: result.matches, truncated: result.truncated || budget.truncated }
    })
  }
}
