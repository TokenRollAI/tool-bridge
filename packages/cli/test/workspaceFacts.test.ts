import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readPulls, resolveRepo } from '../src/journal/github'
import { workspaceFacts } from '../src/workspace/facts'
import { recordActivity } from '../src/activity/store'
import * as activityStore from '../src/activity/store'
import { factsCommand } from '../src/commands/facts'
import { resetFetch, setFetch } from '../src/http'
import { readJournal } from '../src/journal/store'
import { readLocal } from '../src/journal/local'
import { createRoot } from '../src/root'
import { runMain } from '../src/main'

vi.mock('../src/journal/github', async original => ({
  ...await original<typeof import('../src/journal/github')>(), resolveRepo: vi.fn(), readPulls: vi.fn(),
}))
vi.mock('../src/journal/local', () => ({ readLocal: vi.fn() }))
vi.mock('../src/journal/store', async original => ({
  ...await original<typeof import('../src/journal/store')>(), readJournal: vi.fn(),
}))

const fetcher = vi.fn<typeof fetch>()
const target = { baseUrl: 'https://gateway.test', sk: 'tbk_synthetic' }
const repo = 'example/release'
const now = new Date().toISOString()
const claimantId = randomUUID()
const task = {
  id: randomUUID(), createdAt: now, updatedAt: now, expiresAt: now, requestId: randomUUID(),
  recipientId: randomUUID(), senderId: randomUUID(), state: 'completed', claimantId,
  to: 'session://reviewer/' + claimantId, instruction: 'private assignment', report: 'private report',
}
let dir: string
let root: string

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'tb-facts-')))
  root = join(dir, 'checkout')
  mkdirSync(root)
  writeFileSync(join(root, '.tbconfig'), 'version: 1\nworkspace: team\n')
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.stubEnv('XDG_CONFIG_HOME', join(dir, 'config'))
  vi.stubEnv('HOME', dir)
  vi.stubEnv('TB_BASE_URL', target.baseUrl)
  vi.stubEnv('TB_SK', target.sk)
  vi.mocked(resolveRepo).mockResolvedValue({ repo, root })
  setFetch(fetcher)
})

afterEach(() => {
  resetFetch()
  vi.restoreAllMocks()
  vi.resetAllMocks()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

async function run(...args: string[]) {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  try {
    await createRoot().addCommand(factsCommand()).parseAsync(['--json', 'facts', ...args], { from: 'user' })
    const output = stdout.mock.calls.map(([s]) => String(s)).join('')
    expect(output).not.toMatch(/private|approval|priority|attention|recommend|command|terminal|session|tbk_|secret|instruction|claimant/i)
    expect(output).not.toContain(claimantId)
    expect(output).not.toContain(root)
    const result = JSON.parse(output)
    expect(result.version).toBe(1)
    return result.sources
  } finally {
    stdout.mockRestore()
  }
}

describe('workspace facts', () => {
  it('defaults to just the retained, same-label Hook snapshot, without creating storage or querying accounts', async () => {
    expect(await run()).toEqual([expect.objectContaining({ items: [], coverage: { complete: true, mode: 'snapshot', history: false } })])
    expect(readdirSync(dir)).toEqual(['checkout'])
    vi.stubEnv('HC_TERMINAL_ID', 'tabc')
    await recordActivity('team', { session: 'private-one', state: 'waiting' }, true)
    await recordActivity('team', { session: 'private-one', state: 'idle' }, true)
    await recordActivity('team', { session: 'private-two', state: 'running' })
    await recordActivity('other', { session: 'private-three', state: 'waiting' })
    const [activity] = await run()
    expect(activity).toMatchObject({
      source: 'activity', workspace: 'team', counts: { total: 2, waiting: 0, running: 1, idle: 1 },
      items: [{ state: 'running' }, { state: 'idle' }],
    })
    expect(Object.keys(activity.items[0])).toEqual(['state', 'updatedAt'])
    expect(JSON.stringify(await run('--counts-only'))).not.toMatch(/items|team|tabc/)
    expect(resolveRepo).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
    expect(readJournal).not.toHaveBeenCalled()
  })

  it('uses the registered workspace entry in text and JSON mode, respecting nested Git boundaries', async () => {
    const initial = process.exitCode
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const text = () => stdout.mock.calls.map(([value]) => String(value)).join('')
    try {
      const args = ['workspace', 'facts']
      expect(await runMain(args, { from: 'user' })).toEqual({ ok: true })
      expect(text()).toContain('activity')
      expect(text()).not.toMatch(/attention|recommend|stale|tb task|tb work/)
      stdout.mockClear()
      await runMain([...args, '--json'], { from: 'user' })
      expect(JSON.parse(text()).sources[0]).toMatchObject({ source: 'activity', workspace: 'team' })
      stdout.mockClear()
      const nested = join(root, 'nested')
      mkdirSync(join(nested, '.git'), { recursive: true })
      vi.mocked(process.cwd).mockReturnValue(nested)
      await runMain(['--json', ...args, '--tasks'], { from: 'user' })
      expect(JSON.parse(text())).toMatchObject({ ok: false, code: 'not_found' })
      expect(fetcher).not.toHaveBeenCalled()
    } finally {
      process.exitCode = initial
      stdout.mockRestore()
    }
  })

  it('requires explicit source selection, valid limits and the correct login before reading', async () => {
    for (const args of [
      ['--pages', '1'], ['--tasks', '--pages', '11'], ['--days', '1'], ['--codex'], ['--agy'],
      ['--after', 'start'], ['--github', repo, '--days', '91'], ['--topic', '../bad'], ['--github', 'x'],
    ]) await expect(run(...args)).rejects.toMatchObject({ code: 'invalid_argument' })
    await expect(run('--work', '--base-url', 'https://other.test')).rejects.toMatchObject({ code: 'permission_denied' })
    await expect(run('--tasks', '--base-url', 'http://remote.test')).rejects.toThrow()
    expect(resolveRepo).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
    expect(readLocal).not.toHaveBeenCalled()
  })

  it('retains both boxes, reports each page limit, and shows all work decisions separately', async () => {
    const item = { id: task.id, goal: 'Release', to: task.to, state: task.state, decision: 'accepted', decidedAt: now, updatedAt: now }
    const work = {
      observedAt: now, revision: 7, unavailable: 2,
      items: [item, { ...item, id: randomUUID(), decision: 'changes' },
        { ...item, id: randomUUID(), goal: '/private/project', state: 'claimed', decision: 'open', decidedAt: undefined, followAt: now }],
    }
    const other = { ...task, id: randomUUID() }
    fetcher.mockImplementation(async (url, init) => {
      if (String(url).endsWith('/~tasks/work')) return Response.json(work)
      const { box, cursor } = JSON.parse(String(init?.body))
      return Response.json(cursor ? { items: [other] } : { items: [task], cursor: box === 'inbox' ? 'older' : undefined })
    })
    const [, follow, tasks] = await run('--tasks', '--work')
    expect(tasks).toMatchObject({
      source: 'tasks', counts: { total: 1 }, items: [{ id: task.id, agent: 'reviewer', boxes: ['sent', 'inbox'] }],
      coverage: { complete: false, boxes: { sent: { complete: true }, inbox: { more: true } } },
    })
    expect(follow).toMatchObject({
      source: 'work', revision: 7, counts: { total: 3 }, unavailable: 2, coverage: { complete: false },
      items: [{ goal: 'Release', decision: 'accepted', decidedAt: now }, { goal: 'Release', decision: 'changes' },
        { goal: '[redacted]', decision: 'open', followAt: now }],
    })
    expect((await run('--tasks', '--pages', '2'))[1]).toMatchObject({ counts: { total: 2 }, coverage: { complete: true } })
    const counts = await run('--tasks', '--work', '--counts-only')
    expect(counts[1].counts.byDecision).toEqual({ accepted: 1, changes: 1, open: 1 })
    expect(counts[2].counts.byState).toEqual({ completed: 1 })
    expect(JSON.stringify(counts)).not.toMatch(/revision|reviewer|Release|items|https/)
  })

  it('does not discard the other box or misreport denied and cyclic reads as empty success', async () => {
    fetcher.mockImplementation(async (url, init) => {
      const { box } = JSON.parse(String(init?.body))
      if (box === 'sent') return Response.json({ items: [], cursor: 'private' })
      if (box === 'inbox') return Response.json({ items: [task] })
      return Response.json({ message: 'private error', code: 'permission_denied', retryable: false }, { status: 403 })
    })
    const [, work, tasks] = await run('--tasks', '--pages', '3', '--work')
    expect(work).toMatchObject({ error: 'permission_denied', coverage: { complete: false } })
    expect(work).not.toHaveProperty('items')
    expect(tasks).toMatchObject({
      items: [{ boxes: ['inbox'] }], coverage: { complete: false, boxes: { sent: { error: 'invalid_argument' } } },
    })
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it('retains already read pages on network interruption but discards them on loss of access', async () => {
    const hidden = { ...task, id: randomUUID() }
    fetcher.mockImplementation(async (_, init) => {
      const { box, cursor } = JSON.parse(String(init?.body))
      if (!cursor) return Response.json({ items: [box === 'sent' ? task : hidden], cursor: 'next' })
      if (box === 'sent') throw new TypeError('private transport error')
      return Response.json({ message: 'private error', code: 'permission_denied', retryable: false }, { status: 403 })
    })
    const [, tasks] = await run('--tasks', '--pages', '2')
    expect(tasks).toMatchObject({
      counts: { total: 1 }, items: [{ id: task.id, boxes: ['sent'] }],
      coverage: { complete: false, boxes: { sent: { error: 'unavailable' }, inbox: { error: 'permission_denied' } } },
    })
    expect(JSON.stringify(tasks)).not.toContain(hidden.id)
  })

  it('keeps distinct observations of a task whose lease changed between box reads', async () => {
    fetcher.mockImplementation(async (_, init) => Response.json({
      items: [{ ...task, report: undefined, state: JSON.parse(String(init?.body)).box === 'sent' ? 'claimed' : 'needs_review' }],
    }))
    expect((await workspaceFacts({ tasks: true }, target)).sources[1]).toMatchObject({
      counts: { total: 1, observations: 2 },
      items: [{ state: 'claimed', boxes: ['sent'] }, { state: 'needs_review', boxes: ['inbox'] }],
    })
  })
})

describe('bounded topic reads', () => {
  const path = 'feed/messages'
  const help = {
    htbp: '1', node: { path, kind: 'topic', description: 'private' },
    cmds: [{ method: 'POST', name: 'read', path: '/' + path + '/read', scope: 'read', effect: 'read' }],
  }
  const event = {
    id: randomUUID(), recordedAt: now, schemaVersion: 1, type: 'message.arrived', source: 'private',
    subject: 'private subject', data: { token: target.sk, content: 'private' }, cursor: 'private',
  }
  function feed(page: unknown) {
    fetcher.mockImplementation(async url => Response.json(String(url).endsWith('/~help') ? help : page))
  }

  it('distinguishes initial tail, resumed page, limit and explicit gap, without printing event bodies or consuming positions', async () => {
    feed({ events: [], nextCursor: 'tail', timedOut: false })
    const args = ['--topic', path]
    expect((await run(...args))[1].coverage).toMatchObject({ mode: 'cursor', start: 'tail', nextCursor: 'tail', complete: false })
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]?.body))).toEqual({ limit: 100, waitMs: 0 })
    feed({ events: [event, { ...event, id: randomUUID(), type: 'tbk_private' }], nextCursor: 'next', timedOut: false })
    const [, topic] = await run(...args, '--after', 'tail')
    expect(topic.coverage).toMatchObject({ start: 'after', complete: true, nextCursor: 'next' })
    expect(topic.items[0]).toEqual({ id: event.id, type: event.type, recordedAt: now, schemaVersion: 1 })
    expect(topic.items[1].type).toBe('[redacted]')
    expect(JSON.parse(String(fetcher.mock.calls[3]![1]?.body))).toMatchObject({ after: 'tail' })
    feed({ events: Array.from({ length: 100 }, () => ({ ...event, id: randomUUID() })), nextCursor: 'next', timedOut: false })
    expect((await run(...args, '--after', 'tail'))[1].coverage).toMatchObject({ limitReached: true, complete: false })
    const gap = { reason: 'generation', earliestCursor: 'floor' }
    feed({ events: [], nextCursor: 'floor', timedOut: false, gap })
    const [, lost] = await run(...args, '--after', 'tail')
    expect(lost.coverage).toMatchObject({ gap, complete: false })
    expect(lost.coverage).not.toHaveProperty('nextCursor')
    expect(JSON.stringify(await run(...args, '--after', 'tail', '--counts-only'))).not.toMatch(/floor|tail|items|messages/)
    expect(fetcher).toHaveBeenCalledTimes(10)
  })

  it('keeps invalid cursor responses and upstream errors private', async () => {
    for (const nextCursor of [claimantId, target.sk, 'b'.repeat(64), '/private/file', 'tail']) {
      feed({ events: [event], nextCursor, timedOut: false })
      const [, topic] = await run('--topic', '/Feed/Messages', '--after', 'tail')
      expect(topic).toMatchObject({ error: 'unavailable', coverage: { mode: 'cursor', complete: false } })
      expect(topic).not.toHaveProperty('items')
    }
  })

  it('refuses a non-topic before invoking its read command', async () => {
    fetcher.mockResolvedValueOnce(Response.json({ ...help, node: { ...help.node, kind: 'http' } }))
    expect((await run('--topic', path))[1]).toMatchObject({ error: 'conflict', coverage: { complete: false } })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

describe('checkout sources', () => {
  const origin = 'https://github.com/' + repo
  const pr = {
    number: 12, state: 'OPEN' as const, branch: 'private-feature', createdAt: 123, updatedAt: 456, fork: false,
    head: 'a'.repeat(40), title: 'private PR', url: origin + '/pull/12',
  }
  const pulls = { login: 'private', defaultBranch: 'main', items: [pr], more: false }

  it('separates PR metadata from per-index evidence, includes unmatched rows, and never reads the journal implicitly', async () => {
    vi.mocked(readPulls).mockResolvedValue(pulls)
    vi.mocked(readLocal).mockImplementation(async source => ({
      items: source === 'codex'
        ? [
            { source, id: 'private', branch: pr.branch, origin, updatedAt: 789, title: 'private' },
            { source, id: 'private', branch: pr.branch, origin, updatedAt: 123, title: 'private' },
            { source, id: 'other', origin: origin + '-elsewhere', branch: pr.branch, updatedAt: 124 },
          ]
        : [{ source, id: 'private', updatedAt: 458, title: 'private ' + pr.url + '/files' }],
      more: source === 'agy',
    }))
    const args = ['--github', repo]
    const [, github] = await run(...args)
    expect(github).toMatchObject({ days: 14, repo, items: [{ number: 12, state: 'OPEN', head: pr.head }], coverage: { complete: true } })
    expect(readLocal).not.toHaveBeenCalled()
    const [, , codex, agy] = await run(...args, '--days', '7', '--codex', '--agy')
    expect(codex).toMatchObject({
      source: 'codex', days: 7, counts: { total: 2 }, coverage: { complete: true },
      items: [{ basis: 'branch', number: 12, updatedAt: new Date(789).toISOString() }, { updatedAt: new Date(124).toISOString() }],
    })
    expect(codex.items[1]).not.toHaveProperty('basis')
    expect(agy).toMatchObject({ source: 'agy', items: [{ basis: 'url', number: 12 }], coverage: { complete: false } })
    expect(readLocal).toHaveBeenCalledWith('agy', root, Date.parse(agy.since), undefined, Date.parse(agy.until))
    expect(Date.parse(agy.until) - Date.parse(agy.since)).toBe(7 * 86_400_000)
    expect(JSON.stringify(await run(...args, '--codex', '--counts-only'))).not.toMatch(/example|items|head|branch/)
    expect(readJournal).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
    expect(readdirSync(dir)).toEqual(['checkout'])
  })

  it('reads a synthetic Git worktree and read-only SQLite index without creating journal or sidecar files', async () => {
    const git = await vi.importActual<typeof import('../src/journal/github')>('../src/journal/github')
    const local = await vi.importActual<typeof import('../src/journal/local')>('../src/journal/local')
    mkdirSync(join(root, '.git/objects'), { recursive: true })
    mkdirSync(join(root, '.git/refs'))
    writeFileSync(join(root, '.git/HEAD'), 'ref: refs/heads/main\n')
    writeFileSync(join(root, '.git/config'), '[remote "origin"]\n  url = ' + origin + '.git\n')
    const index = join(dir, '.codex')
    mkdirSync(index)
    const db = new DatabaseSync(join(index, 'state_5.sqlite'))
    try {
      db.exec('CREATE TABLE threads(id TEXT, cwd TEXT, git_origin_url TEXT, git_branch TEXT, updated_at INTEGER, title TEXT)')
      const insert = db.prepare('INSERT INTO threads VALUES (?,?,?,?,?,?)')
      const time = Math.floor(Date.now() / 1000)
      insert.run('private-one', root, origin, pr.branch, time, 'private')
      insert.run('private-two', root + '/nested', origin, pr.branch, time, pr.url)
      insert.run('private-three', root, origin, pr.branch, time - 20 * 86_400, pr.url)
    } finally {
      db.close()
    }
    vi.mocked(resolveRepo).mockImplementation(git.resolveRepo)
    vi.mocked(readPulls).mockResolvedValue(pulls)
    vi.mocked(readLocal).mockImplementation((source, path, since, _, until) => local.readLocal(source, path, since, dir, until))
    rmSync(join(root, '.tbconfig'))
    const activity = vi.spyOn(activityStore, 'activityReport')
    const [github, codex] = await run('--github', repo, '--codex')
    expect(github.coverage.complete).toBe(true)
    expect(codex).toMatchObject({ items: [{ basis: 'branch', number: 12 }], counts: { total: 1, matched: 1 } })
    expect(readJournal).not.toHaveBeenCalled()
    expect(readdirSync(index)).toEqual(['state_5.sqlite'])
    expect(readdirSync(dir).sort()).toEqual(['.codex', 'checkout'])
    expect((await run('--github', 'example/other', '--codex'))[0]).toMatchObject({ error: 'invalid_argument' })
    vi.mocked(readJournal).mockReturnValue({ entries: [], barrier: undefined })
    expect(await run('--journal')).toMatchObject([{ source: 'journal', counts: { total: 0 } }])
    expect(activity).not.toHaveBeenCalled()
    expect(readPulls).toHaveBeenCalledTimes(1)
    expect(readLocal).toHaveBeenCalledTimes(1)
  })

  it('allows missing labels only for explicit checkout reads and never bypasses a malformed manifest', async () => {
    const file = join(root, '.tbconfig')
    rmSync(file)
    for (const args of [[], ['--counts-only'], ['--work'], ['--topic', 'feed'], ['--journal', '--tasks']]) {
      await expect(run(...args)).rejects.toMatchObject({ code: 'not_found' })
    }
    writeFileSync(file, 'workspace: broken')
    await expect(run('--journal')).rejects.toMatchObject({ code: 'invalid_argument' })
    await expect(run('--github', repo)).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(resolveRepo).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('reads only explicitly confirmed journal labels offline and drops evidence hashes', async () => {
    const entry = { id: randomUUID(), number: 12, goal: 'Release', confirmedAt: now }
    vi.mocked(readJournal).mockReturnValue({ entries: [{ ...entry, evidence: 'private' }], barrier: 'private' })
    expect((await run('--journal'))[1]).toMatchObject({ scope: 'checkout', source: 'journal', items: [entry] })
    expect(JSON.stringify(await run('--journal', '--counts-only'))).not.toMatch(/example|Release|items/)
    expect(readLocal).not.toHaveBeenCalled()
    expect(readPulls).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('reports missing indexes, unavailable github, truncated PR samples and replaced directories independently', async () => {
    vi.mocked(readPulls).mockResolvedValue({ ...pulls, more: true })
    vi.mocked(readLocal).mockImplementation(async (source) => {
      if (source === 'agy') throw new Error('private')
      return { items: [], more: false }
    })
    const args = ['--github', repo, '--codex', '--agy']
    const [, github, codex, agy] = await run(...args)
    expect(github.coverage.complete).toBe(false)
    expect(codex).toMatchObject({ pullCoverage: 'partial', coverage: { complete: true }, items: [] })
    expect(agy).toMatchObject({ error: 'unavailable', coverage: { complete: false } })
    vi.mocked(readPulls).mockRejectedValueOnce(new Error('private'))
    expect((await run(...args))[2]).toMatchObject({ pullCoverage: 'unavailable', coverage: { complete: true } })
    const replacement = join(dir, 'replacement')
    mkdirSync(replacement)
    vi.mocked(resolveRepo).mockResolvedValueOnce({ root, repo }).mockResolvedValueOnce({ root: replacement, repo })
    const changed = await run(...args)
    expect(changed.slice(1).map((source: { error: string }) => source.error)).toEqual(['conflict', 'conflict', 'conflict'])
    expect(JSON.stringify(changed.slice(1))).not.toMatch(/items|example/)
  })
})
