import { chmod, link, mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { type ProjectGrant, saveProjectGrant } from '../src/project/grants'
import { ProjectFiles } from '../src/project/files'

// Insert policy changes after discovery and count actual file opens without
// depending on timing or the machine's directory enumeration order.
const onResolve = vi.hoisted(() => vi.fn<(path: string) => Promise<void>>())
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs, open: vi.fn(fs.open),
    async realpath(path: string) {
      await onResolve(path)
      return fs.realpath(path)
    },
  }
})

const withRg = it.skipIf(spawnSync('rg', ['--version']).status !== 0)
let temp: string
let root: string
let files: ProjectFiles

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'tb-project-'))
  root = join(temp, 'checkout')
  await mkdir(root)
  files = new ProjectFiles(root)
})

afterEach(async () => {
  onResolve.mockReset()
  vi.mocked(open).mockClear()
  vi.unstubAllEnvs()
  await rm(temp, { recursive: true, force: true })
})

async function put(path: string, content = 'needle') {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, content)
  return file
}

function hash(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

const change = [{ oldText: 'needle', newText: 'modified' }]

describe('device project file visibility', () => {
  it('uses the same nested ignore rules and hard exclusions for names, reads and edits', async () => {
    await put('.gitignore', '*.local\n!allowed.local\nignored/\n!credentials.json\n')
    await put('src/.gitignore', '/internal.ts\n!keep.local\n')
    await put('.ignore', 'local.ts\n')
    await put('.rgignore', 'skip.ts\n')
    await put('.tbignore', 'draft.ts\n')
    await put('src/price test.CJS')
    await put('src/keep.local')
    await put('allowed.local')
    const blocked = [
      '.git/config', '.env', 'dist/main.js', 'node_modules/pkg/x.js', 'build/bundle.js',
      'api.pem', 'credentials.json', 'private-key.txt', 'src/.hidden/a', 'ignored/a.txt',
      'src/drop.local', 'src/internal.ts', 'local.ts', 'skip.ts', 'draft.ts',
    ]
    for (const path of blocked) await put(path)
    expect(await files.list('.')).toEqual({
      entries: [{ name: 'allowed.local', kind: 'file' }, { name: 'src', kind: 'directory' }],
      truncated: false,
    })
    expect((await files.list('./src/')).entries.map(e => e.name)).toEqual(['keep.local', 'price test.CJS'])
    for (const path of blocked) {
      await expect(files.read(path)).rejects.toMatchObject({ code: 'not_found' })
      await expect(files.edit(path, hash('needle'), change)).rejects.toMatchObject({ code: 'not_found' })
      await expect(files.grep('needle', path)).rejects.toMatchObject({ code: 'not_found' })
    }
    await expect(files.list('ignored')).rejects.toMatchObject({ code: 'not_found' })
    await put('.tbignore', 'src/\n')
    await expect(files.read('src/price test.CJS')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('rejects absolute paths, traversal, links and a replacement checkout without disclosing root', async () => {
    const outside = await put('../unshared/doc.txt')
    await symlink(dirname(outside), join(root, 'alias'))
    await symlink(outside, join(root, 'soft'))
    await link(outside, join(root, 'hard'))
    await symlink(await put('.env'), join(root, 'here'))
    expect((await files.list()).entries).toEqual([])
    for (const path of [outside, '../unshared/doc.txt', 'src/../soft', 'C:\\name', 'a\0b']) {
      await expect(files.read(path)).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    for (const path of ['alias/doc.txt', 'soft', 'hard', 'here', 'missing']) {
      await expect(files.read(path)).rejects.toMatchObject({ code: 'not_found', message: expect.not.stringContaining(temp) })
      await expect(files.edit(path, hash('needle'), change)).rejects.toMatchObject({ code: 'not_found' })
    }
    expect(await readFile(outside, 'utf8')).toBe('needle')
    await rename(root, join(temp, 'old'))
    await put('new.txt')
    await expect(files.read('new.txt')).rejects.toMatchObject({ code: 'conflict' })
  })

  it('rejects binary, malformed UTF-8 and large text, and bounds directory output', async () => {
    await put('big.txt', '字'.repeat(100_000))
    await put('binary', 'a\0b')
    await writeFile(join(root, 'bad'), Buffer.from([0xff]))
    for (const path of ['big.txt', 'binary', 'bad']) {
      await expect(files.read(path)).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    for (let n = 0; n < 501; n++) await put('folder/file-' + n)
    const page = await files.list('folder')
    expect(page.entries).toHaveLength(500)
    expect(page.truncated).toBe(true)
    const first = await files.list('folder', { offset: 0 })
    expect(first.entries).toEqual(page.entries)
    expect(first.nextOffset).toBe(500)
    expect(first.listingVersion).toMatch(/^[a-f0-9]{64}$/)
    const next = { offset: first.nextOffset, listingVersion: first.listingVersion }
    const last = await files.list('folder', next)
    expect(last).not.toHaveProperty('nextOffset')
    expect(last.truncated).toBe(false)
    expect([...first.entries, ...last.entries].map(e => e.name)).toEqual((await readdir(join(root, 'folder'))).sort())
    await expect(files.list('folder', { offset: 500 })).rejects.toMatchObject({ code: 'invalid_argument' })
    await put('folder/.tbignore', 'file-0')
    await expect(files.list('folder', next)).rejects.toMatchObject({ code: 'conflict' })
  })

  withRg('discards live results when root or nested ignore rules change before returning', async () => {
    await put('src/entry.ts')
    const actions = [
      () => files.read('src/entry.ts'),
      () => files.list('src'),
      () => files.grep('needle'),
    ]
    for (const action of actions) {
      for (const name of ['.tbignore', 'src/.gitignore', 'src/.rgignore']) {
        const rules = join(root, name)
        if (name.includes('/')) await writeFile(rules, 'other.ts')
        onResolve.mockImplementation(async (path) => {
          if (!path.endsWith('entry.ts')) return
          onResolve.mockReset()
          if (name.endsWith('.rgignore')) await rm(rules)
          else await writeFile(rules, 'entry.ts')
        })
        await expect(action()).rejects.toMatchObject({ code: 'conflict' })
        await rm(rules, { force: true })
      }
    }
  })
})

describe('project review view', () => {
  let grant: ProjectGrant
  beforeEach(async () => {
    vi.stubEnv('XDG_CONFIG_HOME', join(temp, 'config'))
    grant = await saveProjectGrant('https://gateway.example', 'mac', {
      name: 'bridge', keyId: randomUUID(), root, editable: false, commands: [],
    }, async () => {})
  })
  const summary = () => files.review(grant, undefined, () => {}, view => view.summary)

  withRg('withholds copied logins, pairings and daemon configs from live and verified reads by shape', async () => {
    const fake = 'tbk_' + 'fixture'.padEnd(22, 'x')
    await put('config.json', JSON.stringify({ profiles: { app: { baseUrl: grant.origin, label: 'public' } } }))
    await put('devices.json', JSON.stringify({ devices: [{ deviceId: 'mac', origin: grant.origin }] }))
    const before = await summary()
    await put('backup.txt', '\ufeff' + JSON.stringify({
      profiles: { missing: {}, hidden: { baseUrl: grant.origin, sk: fake } }, current: 'missing',
    }))
    await put('copy', JSON.stringify({
      version: 1, devices: [{ origin: grant.origin, deviceId: 'mac', keyId: randomUUID(), secret: fake }],
    }))
    await put('notes.txt', '\ufeff  ' + JSON.stringify({
      version: 1, baseUrl: grant.origin, deviceId: 'mac', revision: randomUUID(), expose: {}, sk: fake,
    }))
    for (const name of ['backup.txt', 'copy', 'notes.txt']) {
      await expect(files.read(name)).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    expect((await files.read('config.json')).content).toContain('public')
    expect((await files.read('devices.json')).content).toContain('mac')
    expect((await files.grep('fixture')).matches).toEqual([])
    expect(await summary()).toEqual(before)
    await files.review(grant, before.revision, () => {}, async (view) => {
      expect(view.list('.').entries.map(e => e.name)).toEqual(['config.json', 'devices.json'])
      expect(() => view.read('backup.txt')).toThrow(expect.objectContaining({ code: 'not_found' }))
      expect(() => view.read('copy')).toThrow(expect.objectContaining({ code: 'not_found' }))
      expect(() => view.read('notes.txt')).toThrow(expect.objectContaining({ code: 'not_found' }))
      expect((await view.grep('fixture', '.', {})).matches).toEqual([])
    })
  })

  it('identifies only visible UTF-8 contents, names and directories', async () => {
    await put('src/价 格.ts', '字')
    await put('empty', '')
    await put('.gitignore', 'internal/\n')
    await put('src/.tbignore', '*.private\n')
    const before = await summary()
    expect(before).toEqual({ revision: expect.stringMatching(/^tb-project-v1:[0-9a-f]{64}$/), files: 2, bytes: 3 })
    await put('credentials.json')
    await put('ordinary.json', JSON.stringify({
      kind: 'tool-bridge.agent-session.v1', origin: grant.origin, identity: hash('fixture'), session: {},
    }))
    await put('internal/draft')
    await put('src/draft.private')
    await put('.git/HEAD')
    await put('binary', 'abc\0')
    await put('big', 'X'.repeat(262145))
    await symlink(await put('../private'), join(root, 'link'))
    await link(join(temp, 'private'), join(root, 'alias'))
    expect(await summary()).toEqual(before)
    await files.review(grant, before.revision, () => {}, (view) => {
      expect(view.list('.').entries.map(item => item.name)).toEqual(['empty', 'src'])
      expect(view.read('empty').content).toBe('')
      for (const hidden of ['credentials.json', 'ordinary.json', 'src/draft.private', 'binary', 'link', 'alias', '.git/HEAD', 'big']) {
        expect(() => view.read(hidden)).toThrow(expect.objectContaining({ code: 'not_found' }))
      }
      expect(() => view.read('../private')).toThrow(expect.objectContaining({ code: 'invalid_argument' }))
    })
    await mkdir(join(root, 'dir'))
    expect((await summary()).revision).not.toBe(before.revision)
    await rm(join(root, 'dir'), { recursive: true })
    expect(await summary()).toEqual(before)
    await rename(join(root, 'empty'), join(root, 'renamed'))
    expect((await summary()).revision).not.toBe(before.revision)
    await rename(join(root, 'renamed'), join(root, 'empty'))
    await put('src/.tbignore', '*.private\n*.ts\n')
    expect((await summary()).files).toBe(1)
  })

  withRg('reads, lists and searches the verified bytes even if live paths change after capture', async () => {
    const file = await put('src/main.ts', 'OLD\nneedle')
    await put('src-alt/main.ts', 'needle')
    await put('src/demo.js', 'needle')
    const { revision } = await summary()
    await files.review(grant, revision, () => {}, async (view) => {
      await writeFile(file, 'NEW\nchange')
      await put('src/extra.ts', 'new')
      expect(view.read('src/main.ts')).toEqual({ content: 'OLD\nneedle', version: hash('OLD\nneedle'), revision })
      expect(view.list('src').entries.map(e => e.name)).toEqual(['demo.js', 'main.ts'])
      expect(await view.grep('needle', 'src', { glob: '*.ts' })).toEqual({
        revision, matches: [{ path: 'src/main.ts', line: 2, text: 'needle' }], truncated: false,
      })
    })
    await expect(files.review(grant, revision, () => {}, view => view.read('src/main.ts'))).rejects.toMatchObject({ code: 'conflict' })
  })

  it('does not silently hash a partial directory walk or an over-budget scan', async () => {
    await put('x/'.repeat(32) + 'overflow')
    await expect(summary()).rejects.toMatchObject({ code: 'invalid_argument', message: expect.stringContaining('32 levels') })
    await rm(join(root, 'x'), { recursive: true })
    const data = Buffer.alloc(256 * 1024)
    for (let i = 0; i < 129; i++) await writeFile(join(root, 'file-' + i), data)
    await expect(summary()).rejects.toMatchObject({ code: 'invalid_argument', message: expect.stringContaining('32 MiB') })
  })

  it('detects same-size changes despite resetting mtime and rechecks visibility on every read', async () => {
    const path = 'src/entry.ts'
    const live = await put(path)
    const other = await put('elsewhere.ts', 'abcde')
    const original = await stat(other)
    const { revision } = await summary()
    const read = () => files.review(grant, revision, () => {}, view => view.read(path), { action: 'read', path })
    expect((await read()).content).toBe('needle')
    await writeFile(other, 'ABCDE')
    await utimes(other, original.atime, original.mtime)
    await expect(read()).rejects.toMatchObject({ code: 'conflict' })
    await writeFile(other, 'abcde')
    expect((await read()).content).toBe('needle')
    await put('src/.tbignore', 'entry.ts\n')
    await expect(read()).rejects.toMatchObject({ code: 'conflict' })
    await rm(join(root, 'src/.tbignore'))
    await rename(live, join(temp, 'previous'))
    await symlink(join(temp, 'previous'), live)
    await expect(read()).rejects.toMatchObject({ code: 'conflict' })
  })

  it('withholds a response if ignore rules are added or rewritten during a scan', async () => {
    const path = 'src/entry.ts'
    await put(path)
    const { revision } = await summary()
    for (const name of ['.tbignore', 'src/.gitignore']) {
      const rules = join(root, name)
      if (name.includes('/')) await writeFile(rules, 'other.ts')
      await expect(files.review(grant, revision, () => {}, async (view) => {
        const result = view.read(path)
        await writeFile(rules, 'entry.ts')
        return result
      }, { action: 'read', path })).rejects.toMatchObject({ code: 'conflict' })
      await rm(rules)
    }
  })

  it('lists a stable sequence and rechecks the revision across page boundaries', async () => {
    for (let i = 500; i >= 0; i--) await put('f' + String(i).padStart(3, '0'))
    const { revision } = await summary()
    const page = (offset?: number) => files.review(grant, revision, () => {}, view => view.list('.', { offset }), { action: 'list' })
    const first = await page(0)
    expect(first.nextOffset).toBe(500)
    expect(first.entries.at(-1)?.name).toBe('f499')
    expect(await page(first.nextOffset)).toEqual({ revision, truncated: false, entries: [{ kind: 'file', name: 'f500' }] })
    expect(await page()).not.toHaveProperty('nextOffset')
    await put('f000', 'update')
    await expect(page(first.nextOffset)).rejects.toMatchObject({ code: 'conflict' })
  })

  withRg('searches beyond 8 MiB and continues at the last emitted match across batches', async () => {
    const text = 'x'.repeat(256 * 1024 - 1) + '\n'
    for (let i = 0; i < 33; i++) await put('src/a' + i + '.md', text)
    await put('src/z.md', ('fee ' + '字'.repeat(410) + '\n').repeat(205))
    await put('src/z.txt', 'fee')
    const { revision } = await summary()
    const grep = (offset: number, glob = '*.md', pattern = 'fee') =>
      files.review(grant, revision, () => {}, view => view.grep(pattern, 'src', { glob, limit: 200, offset }),
        { action: 'grep', path: 'src', glob })
    const first = await grep(0)
    expect(first.matches.length).toBeLessThan(200)
    expect(first.nextOffset).toBe(first.matches.length)
    expect(first.matches[0]?.path).toBe('src/z.md')
    const rest = await grep(first.nextOffset!)
    expect(rest.nextOffset).toBeUndefined()
    expect(rest.truncated).toBe(true)
    expect([...first.matches, ...rest.matches].map(m => m.line)).toEqual(Array.from({ length: 205 }, (_, i) => i + 1))
    expect((await grep(0, '*.txt')).matches).toHaveLength(1)
    await expect(grep(0, '*.missing', '[')).rejects.toMatchObject({ code: 'invalid_argument' })
  })

  it('bounds concurrent projections and releases capacity even on failure', async () => {
    const results = await Promise.allSettled(Array.from({ length: 5 }, summary))
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(4)
    expect(results[4]).toMatchObject({ status: 'rejected', reason: { code: 'rate_limited', retryable: true } })
    const { revision } = await summary()
    await put('changed')
    const stale = () => files.review(grant, revision, () => {}, view => view.summary)
    for (let i = 0; i < 4; i++) await expect(stale()).rejects.toMatchObject({ code: 'conflict' })
    await expect(summary()).resolves.toMatchObject({ files: 1 })
  })
})

describe('project text updates', () => {
  it('applies exact edits to original content, preserving BOM, CRLF and file permissions', async () => {
    const before = '\ufeff开始\r\none\r\ntwo\r\n'
    const path = '目录/price test.ts'
    const real = await put(path, before)
    await chmod(real, 0o750)
    expect(await files.read(path)).toEqual({ content: before, version: hash(before) })
    const { version } = await files.edit(path, hash(before), [
      { oldText: 'two', newText: 'one' },
      { oldText: 'one', newText: 'two' },
    ])
    const after = '\ufeff开始\r\ntwo\r\none\r\n'
    expect(await readFile(real, 'utf8')).toBe(after)
    expect(version).toBe(hash(after))
    expect((await stat(real)).mode & 0o777).toBe(0o750)
    expect(await readdir(dirname(real))).toEqual(['price test.ts'])
  })

  it('refuses stale, missing, duplicated and overlapping edits before committing any change', async () => {
    const text = 'aaa and abcde'
    const path = await put('note', text)
    for (const patterns of [['aa'], ['and', 'missing'], ['abc', 'cde'], ['abc', 'abc']]) {
      const edits = patterns.map(oldText => ({ oldText, newText: 'x' }))
      await expect(files.edit('note', hash(text), edits)).rejects.toMatchObject({ code: 'conflict' })
    }
    await expect(files.edit('note', hash('bbb and abcde'), change)).rejects.toMatchObject({ code: 'conflict' })
    await expect(files.edit('note', hash(text), [{ oldText: '', newText: 'x' }])).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(await readFile(path, 'utf8')).toBe(text)
  })

  it('serializes competing writes across handles on the same device', async () => {
    await put('note')
    const result = await Promise.allSettled([
      files.edit('note', hash('needle'), change),
      new ProjectFiles(root).edit('./note', hash('needle'), [{ oldText: 'needle', newText: 'other' }]),
    ])
    expect(result.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(result.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'conflict' } })
    const { content, version } = await files.read('note')
    expect(version).toBe(hash(content))
  })

  it('detects same-size local changes even if the edit still matches', async () => {
    const path = await put('source', 'needle + 1')
    const { version } = await files.read('source')
    await writeFile(path, 'needle + 2')
    await expect(files.edit('source', version, change)).rejects.toMatchObject({ code: 'conflict' })
    expect(await readFile(path, 'utf8')).toBe('needle + 2')
  })
})

describe('ripgrep project text search', () => {
  withRg('stops after a small first batch, then continues in stable order across batches', async () => {
    const names = Array.from({ length: 90 }, (_, i) => 'a' + i + '.ts')
    for (const name of names) await put(name)
    const first = await files.grep('needle', '.', { offset: 0, limit: 1 })
    expect(first.nextOffset).toBe(1)
    expect(vi.mocked(open).mock.calls.length).toBeLessThanOrEqual(16)
    const more = await files.grep('needle', '.', { offset: first.nextOffset, limit: 79 })
    expect(more.nextOffset).toBe(80)
    const end = await files.grep('needle', '.', { offset: more.nextOffset })
    expect(end.nextOffset).toBeUndefined()
    expect(end.truncated).toBe(false)
    expect([...first.matches, ...more.matches, ...end.matches].map(m => m.path)).toEqual(names.sort())
    expect(await files.grep('needle', '.', { offset: 90 })).toEqual({ matches: [], truncated: false })
  })

  withRg('restricts rg snapshots to visible files and returns original paths and line numbers', async () => {
    await put('src/price test.ts', 'first\r\nn + 1: Needle\r\n')
    await put('src/more/other.ts', 'a\nb\nNEEDLE')
    await put('src/readme.md', 'needle')
    await put('src/.gitignore', 'skip.ts')
    await put('src/skip.ts')
    await put('src/node_modules/n.ts')
    await put('src/credentials.ts')
    await symlink(await put('../outside.ts'), join(root, 'src/link.ts'))
    const result = await files.grep('needle', 'src', { ignoreCase: true, glob: '**/*.ts' })
    expect(result.truncated).toBe(false)
    expect(result.matches).toHaveLength(2)
    expect(result.matches).toContainEqual({ path: 'src/price test.ts', line: 2, text: 'n + 1: Needle' })
    expect(result.matches).toContainEqual({ path: 'src/more/other.ts', line: 3, text: 'NEEDLE' })
    expect((await files.grep('n + 1', '.', { literal: true })).matches).toHaveLength(1)
    expect((await files.grep('^NEE.*E$', 'src/more/other.ts')).matches).toHaveLength(1)
    expect((await files.grep('absent')).matches).toEqual([])
  })

  withRg('bounds matches and long lines and treats patterns as data', async () => {
    await put('test', 'xy\nxy\nxy\n' + 'a'.repeat(4000) + '--help')
    const page = await files.grep('xy', '.', { limit: 2 })
    expect(page.truncated).toBe(true)
    expect(page.matches).toHaveLength(2)
    const snippet = await files.grep('--help', '.', { literal: true })
    expect(snippet.truncated).toBe(true)
    expect(snippet.matches[0]?.text).toContain('--help')
    expect(snippet.matches[0]?.text.length).toBeLessThanOrEqual(1024)
    await expect(files.grep('[')).rejects.toMatchObject({ code: 'invalid_argument' })
  })

  withRg('counts inspected bytes before discarding binary files and clips UTF-8 only at code point boundaries', async () => {
    const file = await put('wide', '字'.repeat(1900) + 'abc' + '字'.repeat(500))
    const result = await files.grep('abc')
    expect(result.truncated).toBe(true)
    expect(result.matches[0]?.text).toContain('abc')
    expect(result.matches[0]?.text).not.toContain('\ufffd')
    await writeFile(file, 'visible')
    const bytes = Buffer.alloc(256 * 1024)
    for (let n = 0; n < 33; n++) await writeFile(join(root, 'blob-' + n), bytes)
    expect(await files.grep('absent')).toEqual({ matches: [], truncated: true })
  })

  it('reports missing rg separately from zero results', async () => {
    vi.stubEnv('PATH', temp)
    await expect(files.grep('foo')).rejects.toMatchObject({ code: 'unavailable', message: expect.not.stringContaining(temp) })
  })
})
