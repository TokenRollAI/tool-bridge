import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import writeFileAtomic from 'write-file-atomic'
import { createHash } from 'node:crypto'
import lockfile from 'proper-lockfile'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { clearHistory, readHistory } from '../src/activity/historyStore'
import { activityReport, recordActivity } from '../src/activity/store'
import { configDir } from '../src/config'

const observation = { session: 'private-thread', state: 'running' } as const
const details = { source: 'codex', project: 'api', kind: 'PreToolUse' } as const
const label = 'private/team'
const empty = { events: [], truncated: false }
const maxBytes = 2 * 1024 * 1024
let home: string
let directory: string
let history: string
let snapshot: string

function digest(...parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function save(session: string = observation.session) {
  return recordActivity(label, { ...observation, session }, false, details)
}

function stored() {
  return JSON.parse(readFileSync(history, 'utf8'))
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb-activity-history-'))
  vi.stubEnv('XDG_CONFIG_HOME', home)
  directory = join(configDir(), 'activity')
  history = join(directory, `history-${digest(label)}.json`)
  snapshot = join(directory, 'sessions.json')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('local hook history', () => {
  it('leaves missing storage alone and preserves legacy snapshots and hashes without opt-in', async () => {
    expect(readHistory(label)).toEqual(empty)
    expect(await clearHistory(label)).toBe(0)
    expect(existsSync(configDir())).toBe(false)
    await recordActivity(label, observation)
    expect(readdirSync(directory)).toEqual(['sessions.json'])
    expect(readHistory(label)).toEqual(empty)
    const legacy = activityReport(label, Infinity).items[0]
    expect(legacy?.session).toBe(digest(label, observation.session))
    await save()
    const raw = readFileSync(history, 'utf8')
    await recordActivity(label, { ...observation, state: 'ended' })
    expect(readFileSync(history, 'utf8')).toBe(raw)
    expect(activityReport(label, Infinity).items).toContainEqual(expect.objectContaining({ session: legacy?.session, state: 'ended' }))
    expect(raw).not.toContain(label)
    expect(raw).not.toContain(observation.session)
    if (process.platform !== 'win32') {
      expect(statSync(history).mode & 0o777).toBe(0o600)
      expect(statSync(directory).mode & 0o777).toBe(0o700)
    }
  })

  it('scopes session hashes, shares receipt time and preserves newest-first order on ties', async () => {
    vi.stubEnv('HC_TERMINAL_ID', 't45')
    vi.setSystemTime(new Date('2026-01-02T03:04:05.000Z'))
    await save()
    await recordActivity(label, observation, false, { ...details, source: 'claude' })
    await recordActivity(label, observation, false, { ...details, project: undefined })
    await recordActivity(label, { ...observation, state: 'idle' }, true, { ...details, kind: 'Stop', excerpt: 'done' })
    await recordActivity('other', observation, false, details)
    const { events, truncated } = readHistory(label)
    expect(truncated).toBe(false)
    const id = digest(label, 'codex', 'api', observation.session)
    expect(events.map(event => event.session)).toEqual([
      id, digest(label, 'codex', '', observation.session), digest(label, 'claude', 'api', observation.session), id,
    ])
    expect(events[0]).toMatchObject({ state: 'idle', terminal: 't45', excerpt: 'done', kind: 'Stop' })
    expect(events[3]).not.toHaveProperty('terminal')
    expect(readHistory('other').events[0]?.session).not.toBe(id)
    const rows = activityReport(label, Infinity).items
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({ session: id, terminal: 't45', state: 'idle', updatedAt: events[0]?.updatedAt })
    expect(readFileSync(snapshot, 'utf8')).not.toContain('done')
  })

  it('filters on read without mutation and prunes on write, preserving the exact 30-day boundary', async () => {
    const start = Date.now()
    vi.setSystemTime(start)
    await save()
    const raw = readFileSync(history, 'utf8')
    const boundary = start + 30 * 86400000
    vi.setSystemTime(boundary)
    expect(readHistory(label).events).toHaveLength(1)
    vi.setSystemTime(boundary + 1)
    expect(readHistory(label)).toEqual({ events: [], truncated: true })
    expect(readFileSync(history, 'utf8')).toBe(raw)
    await save('replacement')
    expect(stored()).toMatchObject({ events: [{ session: digest(label, 'codex', 'api', 'replacement') }], truncated: true })
    await save()
    expect(readHistory(label).truncated).toBe(true)
  })

  it('overflows at 4097 even for the same session and keeps the newest 4096', async () => {
    await save()
    const data = stored()
    data.events = Array(4095).fill(data.events[0])
    data.events[4094] = { ...data.events[0], tool: 'Oldest' }
    writeFileSync(history, JSON.stringify(data))
    await save()
    expect(readHistory(label).truncated).toBe(false)
    await save('newest')
    const { events, truncated } = readHistory(label)
    expect(events).toHaveLength(4096)
    expect(events[0]?.session).toBe(digest(label, 'codex', 'api', 'newest'))
    expect(events.at(-1)?.tool).toBeUndefined()
    expect(truncated).toBe(true)
  })

  it('counts UTF-8 bytes, escapes and the envelope at the file size limit', async () => {
    const excerpt = '界"'.repeat(160)
    await recordActivity(label, observation, false, { ...details, excerpt })
    const data = stored()
    const size = Buffer.byteLength(JSON.stringify(data.events[0])) + 1
    const count = Math.floor((maxBytes - statSync(history).size) / size) + 1
    data.events = Array(count).fill(data.events[0])
    writeFileSync(history, JSON.stringify(data))
    expect(readHistory(label).truncated).toBe(false)
    await recordActivity(label, observation, false, { ...details, excerpt, kind: 'Stop' })
    expect(statSync(history).size).toBeLessThanOrEqual(maxBytes)
    expect(statSync(history).size + size).toBeGreaterThan(maxBytes)
    const { events, truncated } = readHistory(label)
    expect(events[0]?.kind).toBe('Stop')
    expect(events).toHaveLength(count)
    expect(truncated).toBe(true)
  })

  it('actually drops the oldest event even when changing false to true would save the one excess byte', async () => {
    await save()
    const data = stored()
    const nextBytes = Buffer.byteLength(JSON.stringify(data.events[0])) + 1
    const count = 4095
    const event = { ...data.events[0], excerpt: 'a' }
    data.events = Array(count).fill(event)
    const padding = maxBytes + 1 - nextBytes - Buffer.byteLength(JSON.stringify(data))
    data.events = data.events.map((row: typeof event, i: number) => ({
      ...row, excerpt: row.excerpt + ' '.repeat(Math.floor(padding / count) + Number(i < padding % count)),
    }))
    writeFileSync(history, JSON.stringify(data))
    expect(statSync(history).size + nextBytes).toBe(maxBytes + 1)
    await save()
    const result = readHistory(label)
    expect(result.truncated).toBe(true)
    expect(result.events).toHaveLength(count)
    expect(result.events[0]?.excerpt).toBeUndefined()
  })

  it('clears just the requested label, including expired events, leaving both snapshots unchanged', async () => {
    await save()
    await recordActivity('other', observation, false, details)
    const before = readFileSync(snapshot, 'utf8')
    const other = readHistory('other')
    vi.setSystemTime(Date.now() + 31 * 86400000)
    expect(await clearHistory(label)).toBe(1)
    expect(await clearHistory(label)).toBe(0)
    vi.useRealTimers()
    expect(readHistory(label)).toEqual(empty)
    expect(existsSync(history)).toBe(false)
    expect(readHistory('other')).toEqual(other)
    expect(readFileSync(snapshot, 'utf8')).toBe(before)
  })

  it('serializes writers and clear on the existing snapshot lock', async () => {
    await save()
    const release = await lockfile.lock(snapshot, { realpath: false })
    const clearing = clearHistory(label)
    try {
      await new Promise(resolve => setTimeout(resolve, 35))
      expect(existsSync(history)).toBe(true)
    } finally {
      await release()
    }
    expect(await clearing).toBe(1)
    await Promise.all([recordActivity(label, observation), ...Array.from({ length: 8 }, (_, i) => save(String(i)))])
    const ids = new Set(readHistory(label).events.map(event => event.session))
    expect(ids.size).toBe(8)
    const rows = activityReport(label, Infinity).items
    expect(rows).toHaveLength(10)
    expect([...ids].every(id => rows.some(row => row.session === id))).toBe(true)
  })

  it.each(['symlink', 'hardlink', 'directory', 'lock link', 'permissions', 'unreadable', 'oversized', 'invalid UTF-8', 'invalid JSON', 'invalid event', 'wrong workspace'])(
    'refuses unsafe or damaged history on read, write and clear (%s)', async (kind) => {
      if (process.platform === 'win32' && ['permissions', 'unreadable'].includes(kind)) return
      await save()
      const before = readFileSync(snapshot, 'utf8')
      const target = join(home, 'target')
      if (kind === 'symlink' || kind === 'hardlink') {
        renameSync(history, target)
        if (kind === 'symlink') symlinkSync(target, history)
        else linkSync(target, history)
      }
      if (kind === 'directory') {
        renameSync(directory, target)
        symlinkSync(target, directory, 'dir')
      }
      if (kind === 'lock link') {
        mkdirSync(target)
        symlinkSync(target, snapshot + '.lock', 'dir')
      }
      if (kind === 'permissions') chmodSync(history, 0o644)
      if (kind === 'unreadable') chmodSync(history, 0o200)
      if (kind === 'oversized') writeFileSync(history, Buffer.alloc(maxBytes + 1))
      if (kind === 'invalid UTF-8') {
        const data = stored()
        data.events[0].excerpt = 'X'
        const raw = Buffer.from(JSON.stringify(data))
        raw[raw.indexOf('X')] = 255
        writeFileSync(history, raw)
      }
      if (kind === 'invalid JSON') writeFileSync(history, 'private-value')
      if (kind === 'invalid event') writeFileSync(history, JSON.stringify({ ...stored(), events: [{ prompt: 'private-value' }] }))
      if (kind === 'wrong workspace') writeFileSync(history, JSON.stringify({ ...stored(), workspace: digest('other') }))
      const raw = kind === 'unreadable' ? undefined : readFileSync(history)
      const error = { code: 'unavailable', message: expect.not.stringContaining('private-value') }
      if (kind !== 'lock link') expect(() => readHistory(label)).toThrow('Cannot use local activity storage')
      await expect(save('different')).rejects.toMatchObject(error)
      await expect(clearHistory(label)).rejects.toMatchObject(error)
      expect(readFileSync(snapshot, 'utf8')).toBe(before)
      if (raw) expect(readFileSync(history).equals(raw)).toBe(true)
    },
  )

  it.skipIf(process.platform === 'win32').each(['file', 'directory'])('does not replace or unlink history with a read-only %s', async (kind) => {
    await save()
    if (kind === 'file') chmodSync(history, 0o400)
    else chmodSync(directory, 0o500)
    try {
      const before = readHistory(label)
      await expect(save('different')).rejects.toMatchObject({ code: 'unavailable' })
      await expect(clearHistory(label)).rejects.toMatchObject({ code: 'unavailable' })
      expect(readHistory(label)).toEqual(before)
    } finally {
      chmodSync(directory, 0o700)
    }
  })

  it('rejects damaged snapshots and invalid details before changing either file', async () => {
    await save()
    const before = readFileSync(history, 'utf8')
    await expect(recordActivity(label, observation, false, { ...details, file: '/private/path' })).rejects.toMatchObject({ code: 'unavailable' })
    writeFileSync(snapshot, '{}')
    await expect(save()).rejects.toMatchObject({ code: 'unavailable' })
    expect(readFileSync(history, 'utf8')).toBe(before)
    expect(readFileSync(snapshot, 'utf8')).toBe('{}')
  })

  it.each([true, false])('rolls back a failed history write (existing snapshot: %s)', async (existing) => {
    if (existing) await save()
    const before = existing ? readFileSync(snapshot, 'utf8') : undefined
    const original = writeFileAtomic.sync
    vi.spyOn(writeFileAtomic, 'sync').mockImplementation((path, data, options) => {
      if (path === history) throw new Error('disk full')
      return original(path, data, options)
    })
    await expect(save('different')).rejects.toMatchObject({ code: 'unavailable' })
    if (existing) expect(readFileSync(snapshot, 'utf8')).toBe(before)
    else expect(existsSync(snapshot)).toBe(false)
    expect(readHistory(label).events).toHaveLength(existing ? 1 : 0)
  })
})
