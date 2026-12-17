import {
  linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { readLocal } from '../src/journal/local'

let home: string
let codex: string
let agy: string
const root = '/tmp/Test 仓库 #1%'
const url = pathToFileURL(root).href
const threads = `CREATE TABLE threads(
  id TEXT, cwd TEXT COLLATE NOCASE, git_origin_url TEXT, git_branch TEXT, updated_at INTEGER, title TEXT
)`
const summaries = `CREATE TABLE conversation_summaries(
  conversation_id TEXT, workspace_uris TEXT, last_modified_time TEXT, title TEXT
)`
const failure = { code: 'unavailable', message: 'Cannot read local session metadata. Check index compatibility and permissions.' }

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb local #%-'))
  codex = join(home, '.codex', 'state_5.sqlite')
  agy = join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db')
  mkdirSync(dirname(codex), { recursive: true })
  mkdirSync(dirname(agy), { recursive: true })
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(home, { recursive: true, force: true })
})

function fixture(path: string, sql: string, populate?: (db: DatabaseSync) => void) {
  const db = new DatabaseSync(path)
  try {
    db.exec(sql)
    populate?.(db)
  } finally {
    db.close()
  }
}

function files(path: string) {
  return readdirSync(dirname(path)).sort().map((name) => {
    // SQLite may advance a shared WAL reader mark. No sidecar may be created.
    if (name.endsWith('-shm')) return name
    const file = join(dirname(path), name)
    return [name, statSync(file, { bigint: true }).mtimeNs, readFileSync(file)]
  })
}

describe('readLocal', () => {
  it('matches only exact Codex roots and inclusive seconds, without creating WAL files', async () => {
    fixture(codex, 'PRAGMA journal_mode=WAL;' + threads, (db) => {
      const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)')
      insert.run('a', root, 'origin', 'branch', 11, 'title')
      insert.run('b', root, null, null, 10, null)
      for (const cwd of [root.toLowerCase(), root + '/sub', root + '/', root + '2']) {
        insert.run('other', cwd, null, null, 13, null)
      }
    })
    const before = files(codex)
    expect(before).toHaveLength(1)
    const item = { source: 'codex', id: 'a', origin: 'origin', branch: 'branch', updatedAt: 11000, title: 'title' }
    expect(await readLocal('codex', root, 10001, home)).toEqual({ items: [item], more: false })
    expect((await readLocal('codex', root, 10000, home)).items).toEqual([item, { source: 'codex', id: 'b', updatedAt: 10000 }])
    expect(files(codex)).toEqual(before)
  })

  it('reads committed but not uncommitted WAL rows and leaves database and WAL intact', async () => {
    const writer = new DatabaseSync(codex)
    try {
      writer.exec('PRAGMA journal_mode=WAL;' + threads)
      const insert = writer.prepare('INSERT INTO threads VALUES (?, ?, NULL, NULL, 9, NULL)')
      insert.run('visible', root)
      writer.exec('BEGIN')
      insert.run('hidden', root)
      const before = files(codex)
      expect(before).toHaveLength(3)
      expect(await readLocal('codex', root, 0, home)).toEqual({
        more: false, items: [{ source: 'codex', id: 'visible', updatedAt: 9000 }],
      })
      expect(files(codex)).toEqual(before)
      writer.exec('ROLLBACK')
    } finally {
      writer.close()
    }
  })

  it('requires a single exact agy file URL and preserves fractional UTC milliseconds', async () => {
    const since = Date.parse('2020-12-12T01:02:03.123Z')
    fixture(agy, summaries, (db) => {
      const insert = db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)')
      const stamp = '2020-12-12 01:02:03.123456+00:00'
      insert.run('hit', JSON.stringify([url]), stamp, 'title')
      insert.run('later', JSON.stringify([url]), '2020-12-12 01:02:04+00:00', null)
      insert.run('old', JSON.stringify([url]), '2020-12-12 01:02:03.122999+00:00', null)
      for (const value of [[], url, [url, url], [url + '/'], [root], [url.toLowerCase()], [url + '\0suffix'], { url }]) {
        insert.run('other', JSON.stringify(value), stamp, null)
      }
      insert.run('invalid', '{', stamp, null)
      insert.run('large', JSON.stringify([url, 'x'.repeat(100000)]), stamp, null)
    })
    const before = files(agy)
    expect(await readLocal('agy', root, since, home)).toEqual({
      items: [
        { source: 'agy', id: 'later', updatedAt: since + 877 },
        { source: 'agy', id: 'hit', updatedAt: since, title: 'title' },
      ],
      more: false,
    })
    expect(files(agy)).toEqual(before)
  })

  it('rejects impossible dates, future rows and evidence truncated at an embedded NUL', async () => {
    const max = Date.parse('2026-05-14T23:00:00Z')
    fixture(codex, threads, (db) => {
      const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)')
      insert.run('null', root, 'origin', 'topic', 11, 'text\0 https://github.com/owner/repo/pull/2')
      insert.run('future', root, 'origin', 'topic', max / 1000 + 1, null)
    })
    expect((await readLocal('codex', root, 0, home, max)).items).toEqual([{ source: 'codex', id: 'null', updatedAt: 11000 }])
    fixture(agy, summaries, (db) => {
      const insert = db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)')
      for (const date of ['2026-02-31', '2026-03-03', '2026-05-15']) {
        insert.run(date, JSON.stringify([url]), date + ' 01:02:03+00:00', 'example')
      }
    })
    expect((await readLocal('agy', root, 0, home, max)).items.map(item => item.id)).toEqual(['2026-03-03'])
  })

  it('limits after filtering, orders newest first and never returns partial strings', async () => {
    fixture(codex, threads, (db) => {
      db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1001)
        INSERT INTO threads SELECT i, ?, NULL, NULL, i, NULL FROM n`).run(root)
      db.prepare(`UPDATE threads SET title=?, git_branch=?, git_origin_url=? WHERE id='1001'`)
        .run('x'.repeat(1000000), 'y'.repeat(2000), 'z'.repeat(5000))
    })
    const page = await readLocal('codex', root, 0, home)
    expect(page.items).toHaveLength(1000)
    expect(page.items[0]).toEqual({ id: '1001', source: 'codex', updatedAt: 1001000 })
    expect(page.items.at(-1)?.id).toBe('2')
    expect(page.more).toBe(true)
    expect((await readLocal('codex', root, 2000, home)).more).toBe(false)
  })

  it('does not turn a rejected field into permission to match another field', async () => {
    fixture(codex, threads, (db) => {
      const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, 11, ?)')
      insert.run('a', root, 'x'.repeat(5000), 'branch', 'https://github.com/owner/repo/pull/1')
      insert.run('b', root, 'git@github.com:owner/repo.git', 'branch', 'x'.repeat(10000))
      insert.run('x'.repeat(10000), root, null, null, 'oversized id')
    })
    expect((await readLocal('codex', root, 0, home)).items).toEqual([
      { source: 'codex', id: 'a', updatedAt: 11000 },
      { source: 'codex', id: 'b', updatedAt: 11000 },
    ])
  })

  it('rejects missing, corrupt and incompatible indexes with one path-free diagnostic', async () => {
    await expect(readLocal('agy', root, 0, home)).rejects.toMatchObject(failure)
    expect(readdirSync(dirname(agy))).toEqual([])
    writeFileSync(agy, 'not a database')
    await expect(readLocal('agy', root, 0, home)).rejects.toMatchObject(failure)
    fixture(codex, 'CREATE TABLE threads(id TEXT)')
    await expect(readLocal('codex', root, 0, home)).rejects.toMatchObject(failure)
  })

  it.each([
    `CREATE VIEW threads AS SELECT 'id' id, 'dir' cwd, NULL git_origin_url, NULL git_branch, 2 updated_at, NULL title`,
    `CREATE TABLE threads(id, cwd, git_origin_url, git_branch, updated_at, title AS (cwd))`,
    `CREATE VIRTUAL TABLE threads USING fts5(id, cwd, git_origin_url, git_branch, updated_at, title)`,
  ])('refuses indirect schema reads (%#)', async (sql) => {
    fixture(codex, sql)
    const before = files(codex)
    await expect(readLocal('codex', root, 0, home)).rejects.toMatchObject(failure)
    expect(files(codex)).toEqual(before)
  })

  it.each(['', '-wal', '-shm', '-journal'])('rejects symlinks on the index and its sidecars (%s)', async (suffix) => {
    fixture(agy, summaries)
    if (suffix) fixture(codex, threads)
    symlinkSync(agy, codex + suffix)
    await expect(readLocal('codex', root, 0, home)).rejects.toMatchObject(failure)
  })

  it('refuses a linked parent, hard links, directories and foreign ownership', async () => {
    fixture(codex, threads)
    const dir = dirname(codex)
    renameSync(dir, dir + '.real')
    symlinkSync(dir + '.real', dir)
    await expect(readLocal('codex', root, 0, home)).rejects.toMatchObject(failure)
    rmSync(dir)
    renameSync(dir + '.real', dir)
    linkSync(codex, agy)
    await expect(readLocal('codex', root, 0, home)).rejects.toMatchObject(failure)
    rmSync(agy)
    mkdirSync(agy)
    await expect(readLocal('agy', root, 0, home)).rejects.toMatchObject(failure)
    vi.spyOn(process, 'getuid').mockReturnValue(statSync(home).uid + 1)
    await expect(readLocal('codex', root, 0, home)).rejects.toMatchObject(failure)
  })

  it('never falls back to a stale snapshot for a WAL without shared memory', async () => {
    fixture(codex, threads)
    writeFileSync(codex + '-wal', 'pending')
    const before = files(codex)
    await expect(readLocal('codex', root, 0, home)).rejects.toMatchObject(failure)
    expect(files(codex)).toEqual(before)
  })
})
