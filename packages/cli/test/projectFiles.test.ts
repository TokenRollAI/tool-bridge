import { chmod, link, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { ProjectFiles } from '../src/project/files'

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
