import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { Readable } from 'node:stream'
import { Command } from 'commander'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HistoryEvent } from '../src/activity/historyTypes'
import { history, historyOptionsSchema, sessionOptionsSchema, sessions } from '../src/activity/query'
import { addActivityQueries } from '../src/commands/activityQueries'
import * as store from '../src/activity/historyStore'
import { runMain } from '../src/main'

const now = Date.parse('2026-08-20T12:00:00.000Z')
const hour = 3600000
const a = 'a'.repeat(64)
const b = 'b'.repeat(64)
const c = 'c'.repeat(64)
const ago = (hours: number) => new Date(now - hours * hour).toISOString()
function event(session: string, hours: number, details: Partial<HistoryEvent> = {}): HistoryEvent {
  return { session, updatedAt: ago(hours), state: 'running', kind: 'PreToolUse', source: 'codex', project: 'api', ...details }
}

function fixture(events: HistoryEvent[], truncated = false) {
  vi.spyOn(store, 'readHistory').mockReturnValue({ events, truncated })
}

let output: string
let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb-queries-'))
  vi.stubEnv('XDG_CONFIG_HOME', home)
  vi.setSystemTime(now)
  output = ''
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output += String(chunk)
    return true
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  rmSync(home, { force: true, recursive: true })
})

async function cli(command: string, ...opts: string[]) {
  const group = new Command('activity')
  addActivityQueries(group)
  output = ''
  await group.parseAsync([command, 'team', ...opts], { from: 'user' })
  return output
}

describe('activity history queries', () => {
  it('keeps consecutive state evidence across the cutoff and counts only matching events', () => {
    fixture([
      event(a, 1, { state: 'waiting', kind: 'Notification' }),
      event(b, 2, { kind: 'PostToolUse', tool: 'Bash' }),
      event(b, 24, { kind: 'PostToolUseFailure' }),
      event(b, 25, { kind: 'PostToolUseFailure' }),
      event(a, 26, { state: 'waiting', kind: 'PermissionRequest' }),
      event(a, 27),
      event(a, 28, { state: 'waiting', kind: 'PermissionRequest' }),
      event(c, 90, { state: 'idle', kind: 'Stop', project: 'web', source: 'claude' }),
    ])
    const report = sessions('team', { since: '24h' })
    expect(report.items).toMatchObject([
      { session: a, state: 'waiting', stateSince: ago(26), eventCount: 1, ageMs: hour },
      { session: b, state: 'running', stateSince: ago(25), ageMs: 2 * hour, eventCount: 2, toolFailures: 1 },
    ])
    expect(report.counts).toEqual({ sessions: 2, events: 3, toolFailures: 1, byState: { running: 1, waiting: 1, idle: 0, ended: 0 } })
    expect(history('team', { since: '24h' }).counts).toEqual(report.counts)
    expect(sessions('team').counts.events).toBe(8)
    expect(sessions('team', { olderThan: '3d' }).items).toMatchObject([{ session: c, state: 'idle' }])
    expect(sessions('team', { olderThan: '2h', source: 'codex' }).items).toEqual([])
    expect(sessions('team', { project: 'web', source: 'claude' }).items).toMatchObject([{ session: c }])
    expect(history('team', { source: 'claude', project: 'api' }).items).toEqual([])
  })

  it('preserves receipt order on ties and never revives an old wait through a kind filter', async () => {
    fixture([
      event(a, 1, { state: 'ended', kind: 'SessionEnd' }),
      event(a, 1, { state: 'waiting', kind: 'PermissionRequest' }),
      event(a, 3, { state: 'waiting', kind: 'PermissionRequest' }),
    ])
    expect(sessions('team', { state: 'waiting' }).items).toEqual([])
    expect(sessions('team').items).toMatchObject([{ state: 'ended', stateSince: ago(1) }])
    expect(history('team').items.map(row => row.kind)).toEqual(['SessionEnd', 'PermissionRequest', 'PermissionRequest'])
    const filtered = JSON.parse(await cli('history', '--kind', 'PermissionRequest', '--json'))
    expect(filtered.counts).toMatchObject({ events: 2, byState: { ended: 1, waiting: 0 } })
    expect(filtered.items).toMatchObject([{ state: 'waiting' }, { state: 'waiting' }])
  })

  it('shows wait onset separately from the last receipt and drops it after the session ends', async () => {
    const events = [
      event(a, 1, { state: 'waiting', kind: 'Notification' }),
      event(a, 5, { state: 'waiting', kind: 'PermissionRequest' }),
    ]
    fixture(events)
    const waiting = await cli('sessions', '--since', '2h')
    expect(waiting).toContain('WAIT SINCE')
    expect(waiting).toContain(ago(1))
    expect(waiting).toContain(ago(5))
    events.unshift(event(a, 0, { state: 'ended', kind: 'SessionEnd' }))
    const ended = await cli('sessions')
    expect(ended).toContain('SessionEnd')
    expect(ended).not.toContain('WAIT SINCE')
    expect(ended).not.toContain(ago(5))
  })

  it('rejects ambiguous prefixes across projects, windows, event types and pages', () => {
    const prefix = a.slice(0, 12)
    fixture([
      event(a, 1, { excerpt: 'private text', kind: 'UserPromptSubmit' }),
      event(prefix + b.slice(12), 48, { project: 'web' }),
    ])
    expect(() => history('team', {
      session: prefix, context: true, project: 'api', since: '24h', kind: 'UserPromptSubmit', limit: 1,
    })).toThrow(/ambiguous/i)
    expect(history('team', { session: a, context: true }).items).toMatchObject([{ session: a, excerpt: 'private text' }])
    expect(history('team', { session: a.slice(0, 13) }).items[0]).not.toHaveProperty('excerpt')
  })

  it('reports retention and live pagination separately, with totals across all pages', async () => {
    fixture([event(a, 0), event(b, 1), event(a, 2), event(c, 3)], true)
    const first = sessions('team', { limit: 2 })
    expect(first).toMatchObject({
      items: [{ session: a }, { session: b }], counts: { sessions: 3, events: 4 }, nextOffset: 2, hasMore: true,
      coverage: { truncated: true, oldestAt: ago(3), newestAt: ago(0) },
    })
    const last = sessions('team', { limit: 2, offset: first.nextOffset })
    expect(last).toMatchObject({ items: [{ session: c }], counts: first.counts, hasMore: false })
    expect(last).not.toHaveProperty('nextOffset')
    expect(history('team', { limit: 2, offset: 2 }).items.map(row => row.session)).toEqual([a, c])
    expect(await cli('history', '--limit', '1', '--offset', '1')).toContain('--offset 2')
    expect(await cli('sessions', '--limit', '2')).toContain('Earlier history')
    expect(await cli('sessions', '--offset', '3')).toContain('No matches at this offset')
  })

  it('uses strict schemas and rejects incompatible options and non-decimal numbers before reading', async () => {
    const read = vi.spyOn(store, 'readHistory')
    for (const bad of ['0s', '-1h', '1.5h', '2d ', '1y', '99999999999999999h']) {
      expect(sessionOptionsSchema.safeParse({ olderThan: bad }).success).toBe(false)
      expect(historyOptionsSchema.safeParse({ since: bad }).success).toBe(false)
    }
    expect(sessionOptionsSchema.safeParse({ context: true }).success).toBe(false)
    expect(historyOptionsSchema.safeParse({ state: 'idle' }).success).toBe(false)
    expect(historyOptionsSchema.safeParse({ limit: '2' }).success).toBe(false)
    for (const [command, ...opts] of [
      ['sessions', '--since', '2d', '--older-than', '1h'], ['sessions', '--state', 'blocked'],
      ['sessions', '--counts-only', '--limit', '1'], ['sessions', '--source', 'other'],
      ['history', '--counts-only', '--offset', '0'], ['history', '--session', 'b'.repeat(11)],
      ['history', '--session', 'z'.repeat(12)], ['history', '--context'],
      ['history', '--session', a, '--context', '--counts-only'], ['history', '--kind', 'unknown'],
      ['history', '--project', '../private'], ['sessions', '--offset', '-1'], ['history', '--limit', '201'],
      ['history', '--limit', '0'], ['sessions', '--limit', '1e2'], ['history', '--offset', '0x10'],
    ]) {
      await expect(cli(command!, ...opts)).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    expect(read).not.toHaveBeenCalled()
  })

  it('runs real stdin and global option positions, showing private cues only for an explicit session', async () => {
    async function run(...args: string[]) {
      output = ''
      expect(await runMain(args, { from: 'user' })).toEqual({ ok: true })
      return output
    }
    for (const hook of [
      { hook_event_name: 'UserPromptSubmit', prompt: 'private example' },
      { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/tmp/notes.txt' } },
    ]) {
      const stdin = Readable.from([JSON.stringify({ session_id: 'raw-id', ...hook })])
      vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as typeof process.stdin)
      await run('activity', 'record', 'team', '--history', '--project', 'api', '--source', 'codex', '--context')
    }
    const list = await run('--json', 'activity', 'sessions', 'team', '--source', 'codex', '--project', 'api')
    const [{ session }] = JSON.parse(list).items
    expect(session).toMatch(/^[a-f0-9]{64}$/)
    const events = await run('activity', '--json', 'history', 'team', '--session', session)
    expect(list + events).not.toMatch(/private example|notes\.txt|raw-id/)
    const id = session.slice(0, 12)
    const text = await run('activity', 'history', 'team', '--session', id, '--context')
    expect(text).toContain('private example')
    expect(text).toContain('notes.txt')
    const prompts = await run('activity', 'history', 'team', '--kind', 'UserPromptSubmit', '--session', id, '--context', '--json')
    expect(JSON.parse(prompts).items).toMatchObject([{ excerpt: 'private example' }])
    for (const command of ['sessions', 'history']) {
      const counts = await run('activity', command, 'team', '--counts-only', '--json')
      expect(JSON.parse(counts)).toMatchObject({ items: [], counts: { sessions: 1, events: 2 } })
      expect(counts).not.toMatch(/private example|notes\.txt|raw-id|codex|api|Read|oldestAt|newestAt/)
      expect(counts).not.toContain(id)
    }
  })
})
