import { type BigIntStats, constants, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join, posix, resolve } from 'node:path'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { isTBError, TBError } from '@tool-bridge/core'
import writeFileAtomic from 'write-file-atomic'
import { createHash } from 'node:crypto'
import { isUtf8 } from 'node:buffer'
import ignore from 'ignore'
import { z } from 'zod/v4'
import type { GrepOptions, ListOptions, LiveListOptions, ProjectEdit } from './contract'
import type { ProjectGrant } from './grants'
import { FIRST_SEARCH_BATCH, searchText } from './fileSearch'
import { isWorkspaceFile } from '../workspace/store'
import { isAgentSessionFile } from '../agentSession'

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
  stat: BigIntStats
}

interface Directory extends Entry {
  rules: { matcher: ignore.Ignore, prefix: string }[]
}

interface PolicyScope {
  checkpoint?: () => void
  inspect?: (bytes: number) => void
  policies: Map<Entry, string>
}

interface ReviewBudget extends Required<PolicyScope> {
  visits: number
}

interface WalkBudget extends PolicyScope {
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

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.ino === b.ino && a.dev === b.dev
}

async function statIfPresent(path: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(path, { bigint: true })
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

// Detect copied login, pairing and daemon credentials even when renamed.
// A damaged sibling record must not make the remaining credentials readable.
const login = z.object({ baseUrl: z.string(), sk: z.string().min(1) })
const daemon = login.extend({ deviceId: z.string(), revision: z.string(), expose: z.object({}) })
const pairing = z.object({ origin: z.string(), deviceId: z.string(), keyId: z.string(), secret: z.string().min(1) })

function isCredentialFile(text: string): boolean {
  if (!text.startsWith('{')) return false
  try {
    const record = JSON.parse(text)
    if (daemon.safeParse(record).success) return true
    const { profiles, devices } = record
    return (profiles !== null && typeof profiles === 'object' && Object.values(profiles).some(p => login.safeParse(p).success))
      || (Array.isArray(devices) && devices.some(d => pairing.safeParse(d).success))
  } catch {
    return false
  }
}

// Read from a checked descriptor with a hard bound even if the file grows during the read.
async function textOf(file: Entry): Promise<string | undefined> {
  if (!file.stat.isFile() || file.stat.nlink !== 1n || file.stat.size > MAX_BYTES) return undefined
  const fd = await open(file.absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const current = await fd.stat({ bigint: true })
    if (!sameFile(file.stat, current) || current.nlink !== 1n || current.size !== file.stat.size || current.ctimeNs !== file.stat.ctimeNs) conflict()
    if (await realpath(file.absolute) !== file.absolute) conflict()
    const bytes = Buffer.alloc(Number(current.size) + 1)
    let n = 0
    while (n < bytes.length) {
      const { bytesRead } = await fd.read(bytes, n, bytes.length - n)
      if (!bytesRead) break
      n += bytesRead
    }
    if (n !== Number(current.size) || (await fd.stat({ bigint: true })).ctimeNs !== current.ctimeNs) conflict()
    const content = bytes.subarray(0, n)
    if (content.includes(0) || !isUtf8(content)) return undefined
    const text = content.toString()
    const candidate = text.trimStart()
    return isAgentSessionFile(candidate) || isWorkspaceFile(candidate) || isCredentialFile(candidate) ? undefined : text
  } finally {
    await fd.close()
  }
}

async function readPolicies(entry: Entry, budget?: PolicyScope) {
  const local: string[] = []
  for (const name of ['.gitignore', '.ignore', '.rgignore', '.tbignore']) {
    const absolute = join(entry.absolute, name)
    const stat = await statIfPresent(absolute)
    if (!stat) continue
    if (stat.size > 64 * 1024) throw new TBError('permission_denied', 'Project ignore rules exceed 64 KiB')
    budget?.inspect?.(Number(stat.size))
    const text = await textOf({ path: name, absolute, stat })
    if (text === undefined) {
      throw new TBError('permission_denied', 'Cannot safely apply project ignore rules')
    }
    local.push(text)
  }
  return local
}

async function directory(entry: Entry, parent: Directory | undefined, budget: PolicyScope): Promise<Directory> {
  if (!entry.stat.isDirectory()) throw TBError.notFound()
  const rules = [...(parent?.rules ?? [])]
  const local = await readPolicies(entry, budget)
  budget.policies.set(entry, versionOf(JSON.stringify(local)))
  for (const text of local) rules.push({ prefix: entry.path ? entry.path + '/' : '', matcher: ignore().add(text) })
  return { ...entry, rules }
}

// An ignore rule can appear while children are being scanned or rg is
// running. Revisit nested policies first and the shared root last.
async function verifyPolicies(budget: PolicyScope) {
  let checked = 0
  for (const [entry, digest] of [...budget.policies].reverse()) {
    if (++checked % 64 === 0) budget.checkpoint?.()
    const current = await statIfPresent(entry.absolute)
    if (!current?.isDirectory() || !sameFile(entry.stat, current) || await realpath(entry.absolute) !== entry.absolute
      || versionOf(JSON.stringify(await readPolicies(entry))) !== digest) {
      throw new TBError('conflict', 'Project directory or ignore rules changed. Retry the operation.')
    }
  }
}

// Direct reads and edits walk the same checked ancestors as browsing and search.
async function child(dir: Directory, name: string): Promise<Entry | undefined> {
  if (invalidName(name) || excludedName(name)) return undefined
  const path = dir.path ? dir.path + '/' + name : name
  if (path.length > 4096 || path.split('/').length > MAX_DEPTH) return undefined
  const absolute = join(dir.absolute, name)
  const stat = await statIfPresent(absolute)
  if (!stat || !(stat.isDirectory() || (stat.isFile() && stat.nlink === 1n))) return undefined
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

interface ReviewFile {
  bytes: number
  text?: string
  version: string
}

type ReviewLoad = { action: 'summary' | 'list' } | { action: 'read', path: string } | { action: 'grep', glob?: string, path: string }
type Evidence = { stamp: string, version: string }
type ReviewIndex = { binding: string, files: Map<string, Evidence>, revision: string }

// Reuse only a content digest, never bytes or an access decision. Always
// enumerate current paths, apply today's ignore rules and inspect each inode.
// Coarse timestamps (and Windows creation-time ctime) cannot prove freshness.
function stampOf(s: BigIntStats) {
  if (process.platform === 'win32' || s.ctimeNs % 1_000_000n === 0n
    || s.ctimeNs >= BigInt(Date.now() - 10) * 1_000_000n) return
  return [s.dev, s.ino, s.birthtimeNs, s.mode, s.size, s.ctimeNs, s.mtimeNs].join(':')
}

function textRequired(load?: ReviewLoad) {
  if (!load) return () => true
  if (!('path' in load)) return () => false
  const path = partsOf(load.path).join('/')
  if (load.action === 'read') return (key: string) => key === path
  const include = fileFilter(load.glob, path)
  return (key: string) => key === path || ((!path || key.startsWith(path + '/')) && include(key))
}

// Bound descriptors and concurrent reads even in a flat directory. Finish a
// batch before descending into subdirectories or releasing the admission slot.
async function scanReview(
  root: Directory, budget: ReviewBudget, previous: ReviewIndex | undefined, load?: ReviewLoad,
) {
  const entries = new Map<string, ReviewFile | null>([['', null]])
  const files = new Map<string, Evidence>()
  const needsText = textRequired(load)
  const dirs: { entry: Entry, parent?: Directory }[] = [{ entry: root }]
  while (dirs.length) {
    const { entry, parent } = dirs.pop()!
    const dir = parent ? await directory(entry, parent, budget) : root
    const handle = await opendir(dir.absolute)
    const batch: string[] = []
    async function inspect(name: string) {
      const entry = await child(dir, name)
      if (!entry) return
      const { path, stat } = entry
      if (stat.isDirectory()) {
        entries.set(path, null)
        return entry
      }
      if (stat.size > MAX_BYTES) return
      const bytes = Number(stat.size)
      budget.inspect(bytes)
      const need = needsText(path)
      const stamp = stampOf(stat)
      const prior = previous?.files.get(path)
      if (!need && prior && prior.stamp === stamp) {
        entries.set(path, { version: prior.version, bytes })
        files.set(path, prior)
        return
      }
      const text = await textOf(entry)
      if (text === undefined) return
      const version = versionOf(text)
      entries.set(path, { version, bytes, ...(need && { text }) })
      if (stamp) files.set(path, { stamp, version })
    }
    async function drain() {
      const results = await Promise.allSettled(batch.map(inspect))
      batch.length = 0
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason
        if (result.value) dirs.push({ entry: result.value, parent: dir })
      }
    }
    for await (const item of handle) {
      if (++budget.visits > MAX_VISITS || dir.path.split('/').length >= MAX_DEPTH) {
        invalid('Project review exceeds 8192 entries or 32 levels. Share a smaller directory.')
      }
      if (budget.visits % 64 === 0) budget.checkpoint()
      batch.push(item.name)
      if (batch.length === 24) await drain()
    }
    if (batch.length) await drain()
  }
  return { entries, files }
}

class ReviewView {
  readonly summary
  private readonly paths

  // A null payload is a browsable directory. The empty string is a valid text file.
  constructor(private readonly entries: ReadonlyMap<string, ReviewFile | null>, grant: ProjectGrant) {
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
        bytes += content.bytes
      }
      hash.update(JSON.stringify([path, content?.version ?? null]))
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
    if (content.text === undefined) conflict()
    return { revision: this.summary.revision, content: content.text, version: content.version }
  }

  list(input: string, { limit = 500, offset }: ListOptions = {}) {
    const { path, content } = this.get(input)
    if (content !== null) invalid('Expected a directory')
    const entries: { kind: 'directory' | 'file', name: string }[] = []
    for (const [key, text] of this.entries) {
      if (!key || posix.dirname(key) !== (path || '.')) continue
      entries.push({ name: posix.basename(key), kind: text === null ? 'directory' : 'file' })
    }
    // Stable across readdir order and devices with different default locales.
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    const start = offset ?? 0
    const end = start + limit
    const truncated = end < entries.length
    return {
      revision: this.summary.revision, entries: entries.slice(start, end), truncated,
      ...(truncated && offset !== undefined && { nextOffset: end }),
    }
  }

  async grep(pattern: string, input: string, options: GrepOptions) {
    const { path, content } = this.get(input)
    const include = fileFilter(options.glob, content === null ? path : undefined)
    const { entries, paths } = this
    // The verified view has its own size budget. Do not hide later matches
    // behind the smaller, unversioned grep budget.
    async function* texts() {
      for (const key of paths) {
        const file = entries.get(key)
        if (!file || (path && key !== path && !key.startsWith(path + '/')) || !include(key)) continue
        if (file.text === undefined) conflict()
        yield { path: key, text: file.text }
      }
    }
    const result = await searchText(texts(), pattern, options)
    return { revision: this.summary.revision, ...result }
  }
}

// write-file-atomic serializes writes only. Include the version check in the same
// per-file critical section across all project handles in this device process.
const pending = new Map<string, Promise<unknown>>()

export class ProjectFiles {
  private readonly root: Entry
  private index?: ReviewIndex

  constructor(root: string) {
    try {
      const path = resolve(root)
      const stat = lstatSync(path, { bigint: true })
      if (!stat.isDirectory()) throw TBError.notFound()
      this.root = { absolute: realpathSync.native(path), stat, path: '' }
    } catch {
      throw new TBError('invalid_argument', 'Expected an existing project directory')
    }
  }

  private async locate(path: string, budget: PolicyScope): Promise<{ dir?: Directory, entry: Entry }> {
    const parts = partsOf(path)
    const { absolute, stat } = this.root
    if (!sameFile(stat, await lstat(absolute, { bigint: true })) || await realpath(absolute) !== absolute) conflict()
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

  // Directory iteration order depends on the filesystem. Page through one
  // deterministic order and only open a bounded batch of files at a time.
  private async* walk(dir: Directory, mode: 'list' | 'grep', budget: WalkBudget): AsyncGenerator<Entry[]> {
    const names: string[] = []
    const handle = await opendir(dir.absolute, { bufferSize: 128 })
    for await (const item of handle) {
      if (++budget.visits > MAX_VISITS || dir.path.split('/').length >= MAX_DEPTH) {
        budget.truncated = true
        break
      }
      names.push(item.name)
    }
    names.sort()
    const dirs: Entry[] = []
    for (let i = 0; i < names.length; i += FIRST_SEARCH_BATCH) {
      const batch = await Promise.all(names.slice(i, i + FIRST_SEARCH_BATCH).map(name => child(dir, name)))
      const visible: Entry[] = []
      for (const entry of batch) {
        if (!entry) continue
        if (mode === 'grep' && entry.stat.isDirectory()) dirs.push(entry)
        else visible.push(entry)
      }
      if (visible.length) yield visible
    }
    for (const entry of dirs) {
      if (budget.visits > MAX_VISITS) break
      yield* this.walk(await directory(entry, dir, budget), mode, budget)
    }
  }

  // The digest and the result must use exactly the same bytes. Keep one
  // per-request view on the device and never reopen a file after verification.
  async review<T>(
    grant: ProjectGrant, expected: string | undefined, authorize: () => void,
    use: (view: ReviewView) => T | Promise<T>, load?: ReviewLoad,
  ): Promise<T> {
    if (activeReviews >= MAX_REVIEWS) throw new TBError('rate_limited', 'Too many concurrent project reviews', { retryable: true })
    activeReviews++
    try {
      return await guarded(async () => {
        let remaining = MAX_REVIEW_BYTES
        const budget = {
          visits: 0, checkpoint: authorize, policies: new Map<Entry, string>(),
          inspect(size: number) {
            remaining -= size
            if (remaining < 0) invalid('Project review exceeds 32 MiB. Share a smaller directory.')
          },
        }
        const { dir } = await this.locate('.', budget)
        // Creation, claim, explicit checks and delivery have no expected
        // revision. They always rehash the full projection from disk.
        const previous = expected && this.index?.revision === expected && this.index.binding === grant.binding
          ? this.index
          : undefined
        const { entries, files } = await scanReview(dir!, budget, previous, load)
        authorize()
        const view = new ReviewView(entries, grant)
        if (expected !== undefined && expected !== view.summary.revision) {
          throw new TBError('conflict', 'Project revision changed. Ask for an updated review request.')
        }
        const result = await use(view)
        await verifyPolicies(budget)
        authorize()
        this.index = { binding: grant.binding, revision: view.summary.revision, files }
        return result
      })
    } finally {
      activeReviews--
    }
  }

  async list(path = '.', { offset, limit, listingVersion }: LiveListOptions = {}) {
    return guarded(async () => {
      const start = offset ?? 0
      const size = limit ?? 500
      if (!Number.isSafeInteger(start) || start < 0 || !Number.isInteger(size) || size < 1 || size > 500) {
        invalid('Expected a non-negative offset and a list limit between 1 and 500')
      }
      if (start > 0 && !listingVersion) invalid('Continuing a directory listing requires its listingVersion')
      const paged = offset !== undefined || limit !== undefined || listingVersion !== undefined
      const budget = { visits: 0, truncated: false, policies: new Map<Entry, string>() }
      const { dir } = await this.locate(path, budget)
      if (!dir) invalid('Expected a directory')
      const entries: { kind: 'file' | 'directory', name: string }[] = []
      for await (const batch of this.walk(dir, 'list', budget)) {
        for (const item of batch) {
          entries.push({ name: basename(item.path), kind: item.stat.isDirectory() ? 'directory' : 'file' })
        }
        if (!paged && entries.length > size) break
      }
      const version = paged ? versionOf(JSON.stringify([dir.path, entries, budget.truncated])) : undefined
      if (listingVersion !== undefined && listingVersion !== version) {
        throw new TBError('conflict', 'Directory listing changed. Restart at offset 0.')
      }
      await verifyPolicies(budget)
      const end = start + size
      return {
        entries: entries.slice(start, end),
        truncated: budget.truncated || end < entries.length,
        ...(paged && { listingVersion: version }),
        ...(paged && end < entries.length && { nextOffset: end }),
      }
    })
  }

  private async snapshot(path: string) {
    const budget = { policies: new Map<Entry, string>() }
    const { entry } = await this.locate(path, budget)
    const content = await textOf(entry)
    if (content === undefined) invalid('Expected a UTF-8 text file of at most 256 KiB')
    await verifyPolicies(budget)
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
          mode: Number(entry.stat.mode) & 0o777,
          tmpfileCreated: async (temp) => {
            if (dirname(temp) !== dirname(entry.absolute)) conflict()
            const fresh = await this.snapshot(path)
            if (!sameFile(fresh.entry.stat, entry.stat) || fresh.entry.stat.ctimeNs !== entry.stat.ctimeNs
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
      const budget = { visits: 0, truncated: false, policies: new Map<Entry, string>() }
      const { entry, dir } = await this.locate(path, budget)
      const entries = dir ? this.walk(dir, 'grep', budget) : [[entry]]
      const include = fileFilter(options.glob, dir?.path)
      async function* texts() {
        let remaining = MAX_SEARCH_BYTES
        for await (const batch of entries) {
          const files: Entry[] = []
          for (const file of batch) {
            if (!include(file.path)) continue
            if (file.stat.size > MAX_BYTES) {
              budget.truncated = true
              continue
            }
            // Count all inspected bytes, including binary input we will discard.
            remaining -= Number(file.stat.size)
            if (remaining < 0) {
              budget.truncated = true
              break
            }
            files.push(file)
          }
          const contents = await Promise.all(files.map(textOf))
          for (const [i, text] of contents.entries()) {
            if (text !== undefined) yield { path: files[i]!.path, text }
          }
          if (remaining < 0) return
        }
      }
      const result = await searchText(texts(), pattern, options)
      await verifyPolicies(budget)
      return { ...result, truncated: result.truncated || budget.truncated }
    })
  }
}
