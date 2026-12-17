import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { workPreviewApproval } from '@tool-bridge/sdk/client'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LocalSignal, Pull, PullPage } from '../src/journal/types'
import { readPulls, resolveRepo } from '../src/journal/github'
import { collectSignals } from '../src/journal/discover'
import { readLocal } from '../src/journal/local'
import { runMain } from '../src/main'

vi.mock('../src/journal/github', async original => ({
  ...await original<typeof import('../src/journal/github')>(),
  resolveRepo: vi.fn(),
  readPulls: vi.fn(),
}))
vi.mock('../src/journal/local', () => ({ readLocal: vi.fn() }))
const repo = 'example/tools'
const origin = 'https://github.com/' + repo
const since = Date.parse('2026-01-01T13:00:00Z')
const pr: Pull = {
  number: 17, title: 'Release notes', url: origin + '/pull/17', state: 'OPEN', branch: 'work/private-topic',
  head: 'a'.repeat(40), updatedAt: since, createdAt: since - 5000, fork: false,
}
const second: Pull = { ...pr, number: 18, branch: 'docs', url: origin + '/pull/18' }
const row: LocalSignal = {
  id: 'local-session-id', source: 'codex', origin, branch: pr.branch,
  updatedAt: since - 10000, title: 'private notes',
}
const linked: LocalSignal = { id: 'conversation-id', source: 'agy', updatedAt: since, title: 'review ' + pr.url + '/files#diff-abc' }
const github = (): PullPage => ({ items: [pr, second], login: 'private-actor', defaultBranch: 'main', more: false })

describe('link evidence', () => {
  it('uses exact PR URLs and repository-scoped branches, never counts one session twice', () => {
    const input = [row, linked, { ...row, updatedAt: since + 1 }, { ...linked, id: row.id }]
    const result = collectSignals(repo, github(), [{ items: input, more: false }])
    expect(result.matches.get(17)?.map(m => m.basis)).toEqual(['branch', 'url', 'url'])
    expect(result.unmatched).toEqual({ codex: 0, agy: 0 })
  })

  it('does not guess from dates, shared names, multiple links, foreign origins or conflicting evidence', () => {
    const rows = [
      { branch: 'main' }, { branch: 'master' }, { branch: 'default' }, { origin: undefined },
      { branch: 'work/PRIVATE-topic' }, { origin: origin + '-other.git' }, { branch: 'fork' },
      { title: second.url + '/files' }, { title: pr.url + ' ' + second.url }, { title: second.url + '?comment=1' },
      { title: origin + '/pull/99' }, { title: 'https://other.example/?url=' + pr.url },
      { branch: 'done' }, { branch: 'reused' },
    ].map((data, index) => ({ ...row, id: String(index), ...data }))
    const pulls = github()
    pulls.defaultBranch = 'default'
    for (const branch of ['main', 'master', 'default', 'fork', 'done', 'reused', 'reused']) {
      pulls.items.push({ ...pr, branch, number: 23 + pulls.items.length, fork: branch === 'fork', closedAt: branch === 'done' ? since - 30000 : undefined })
    }
    const { matches, unmatched } = collectSignals(repo, pulls, [{ items: [...rows, row, { ...row, branch: second.branch }], more: false }])
    expect(matches.size).toBe(0)
    expect(unmatched.codex).toBe(rows.length + 1)
  })
})

let root: string
let dir: string
let journal: string
const initialExit = process.exitCode
const source = ['--github', repo, '--agy', '--codex']
const discover = ['work', 'discover', ...source]
const remember = ['work', 'remember', '17', ...source]
const leak = /private-actor|private-topic|local-session-id|conversation-id|private notes|sensitive-data|aaaaa{20}/
async function invoke(...args: string[]) {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  stdout.mockClear()
  await runMain([...args, '--json'], { from: 'user' })
  const text = stdout.mock.calls.map(([s]) => String(s)).join('')
  stdout.mockRestore()
  expect(text).not.toMatch(leak)
  expect(text).not.toContain(root)
  return JSON.parse(text)
}

describe('checkout journal via CLI', () => {
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'tb-journal-')))
    root = join(dir, 'repo')
    journal = join(dir, 'config/tool-bridge/journal')
    mkdirSync(root)
    writeFileSync(join(root, '.tbconfig'), 'version: 1\nworkspace: test\nresources: []\n')
    vi.stubEnv('XDG_CONFIG_HOME', join(dir, 'config'))
    vi.stubEnv('TB_SK', 'tbk_fake')
    vi.stubGlobal('fetch', vi.fn(() => {
      throw new Error('unexpected network call')
    }))
    vi.spyOn(process, 'cwd').mockReturnValue(root)
    vi.mocked(resolveRepo).mockResolvedValue({ root, repo })
    vi.mocked(readPulls).mockResolvedValue(github())
    vi.mocked(readLocal).mockImplementation(async name => ({ items: [name === 'agy' ? linked : row], more: false }))
  })

  afterEach(() => {
    expect(fetch).not.toHaveBeenCalled()
    process.exitCode = initialExit
    vi.restoreAllMocks()
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    rmSync(dir, { recursive: true, force: true })
  })

  it('runs only explicit sources and exports only a new file, with PR titles opt-in', async () => {
    const basic = await invoke('work', 'discover', '--github', repo)
    expect(readLocal).not.toHaveBeenCalled()
    expect(basic.items[0]).not.toHaveProperty('title')
    expect(basic.items[0].basis).toEqual([])
    const file = join(dir, 'preview.json')
    expect(await invoke(...discover, '--pr-titles', '--out', file)).toEqual({ written: true, partial: false, count: 2 })
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    const exported = readFileSync(file, 'utf8')
    expect(exported).not.toMatch(leak)
    expect(JSON.parse(exported).items[0]).toMatchObject({ title: pr.title, matches: { codex: 1, agy: 1 }, basis: ['branch', 'url'] })
    expect((await invoke(...discover, '--out', file)).ok).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe(exported)
    expect(existsSync(journal)).toBe(false)
  })

  it('keeps exported snapshots out of the checkout, including through a directory symlink', async () => {
    const link = join(dir, 'link')
    symlinkSync(root, link)
    for (const path of [root, link]) {
      expect((await invoke(...discover, '--out', join(path, 'work.json'))).ok).toBe(false)
      expect(existsSync(join(root, 'work.json'))).toBe(false)
    }
  })

  it('checks the final UTF-8 size before writing an otherwise valid dashboard file', async () => {
    const { items } = await invoke(...discover)
    await invoke(...remember, '--approve', items[0].approval)
    const file = join(journal, readdirSync(journal)[0]!)
    const record = JSON.parse(readFileSync(file, 'utf8'))
    const pulls = Array.from({ length: 100 }, (_, i) => ({ ...pr, number: 1000 + i, title: '本'.repeat(256) }))
    record.entries = pulls.map(({ number }) => ({ ...record.entries[0], goal: '🪐'.repeat(80), id: crypto.randomUUID(), number }))
    writeFileSync(file, JSON.stringify(record))
    vi.mocked(readPulls).mockResolvedValue({ ...github(), items: pulls })
    const path = join(dir, 'large.json')
    expect((await invoke(...discover, '--pr-titles', '--out', path)).code).toBe('invalid_argument')
    expect(existsSync(path)).toBe(false)
    expect(await invoke(...discover, '--out', path)).toMatchObject({ written: true, count: 100 })
  })

  it('rechecks the selected dashboard row including title, goal and displayed evidence', async () => {
    const data = await invoke(...discover, '--pr-titles')
    const item = data.items[0]
    for (const edit of [
      { title: 'another change' }, { matches: { codex: 5, agy: 1 } }, { state: 'MERGED' },
      { goal: 'unrelated', status: 'saved' }, { basis: ['url'] },
    ]) {
      const approval = await workPreviewApproval(data, { ...item, ...edit })
      expect((await invoke(...remember, '--approve', approval)).code).toBe('conflict')
    }
    expect(existsSync(journal)).toBe(false)
    const first = await workPreviewApproval(data, item)
    expect(first).toMatch(/^title-/)
    expect((await invoke(...remember, '--approve', first)).goal).toBe('PR-17')
    const next = await invoke(...discover)
    const another = await workPreviewApproval(next, next.items[0])
    expect(another).toMatch(/^view-/)
    expect((await invoke(...remember, '--approve', another)).goal).toBe('PR-17')
  })

  it('allows independent confirmations, coalesces by goal and keeps the material out of local storage', async () => {
    const { items } = await invoke(...discover)
    const name = '移动端交付'
    const saved = await invoke(...remember, '--approve', items[0].approval, '--goal', name)
    expect(saved).toMatchObject({ goal: name, number: 17 })
    expect(await invoke('work', 'remember', '18', ...source, '--approve', items[1].approval, '--goal', name)).toMatchObject({ number: 18 })
    expect((await invoke(...discover)).items[0].status).toBe('saved')
    const file = join(journal, readdirSync(journal)[0]!)
    const storage = readFileSync(file, 'utf8')
    expect(storage).not.toMatch(leak)
    expect(storage).not.toContain(pr.title)
    expect(storage).not.toContain(pr.url)
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    vi.clearAllMocks()
    expect((await invoke('work', 'journal')).goals[0].references).toHaveLength(2)
    expect(await invoke('work', 'journal', '--counts-only')).toEqual({ scope: 'checkout', counts: { goals: 1, references: 2 } })
    expect((await invoke('workspace', 'brief')).journal).toBeUndefined()
    const brief = await invoke('workspace', 'brief', '--journal', '--counts-only')
    expect(brief.journal).toEqual({ scope: 'checkout', counts: { goals: 1, references: 2 } })
    expect(readPulls).not.toHaveBeenCalled()
    expect(readLocal).not.toHaveBeenCalled()
    expect(await invoke('work', 'forget', saved.id)).toEqual({ forgotten: true })
    expect((await invoke(...remember, '--approve', items[0].approval)).code).toBe('conflict')
    expect((await invoke('work', 'journal')).counts.references).toBe(1)
  })

  it('rechecks the login, sources, PR head, checkout and record, and never silently moves a newer link', async () => {
    const { approval } = (await invoke(...discover)).items[0]
    vi.mocked(readPulls).mockResolvedValueOnce({ ...github(), login: 'other' })
    expect((await invoke(...remember, '--approve', approval)).code).toBe('conflict')
    expect((await invoke(...remember, '--days', '5', '--approve', approval)).code).toBe('conflict')
    vi.mocked(readLocal).mockResolvedValueOnce({ items: [], more: false })
    expect((await invoke(...remember, '--approve', approval)).code).toBe('conflict')
    const saved = await invoke(...remember, '--approve', approval, '--goal', 'first')
    expect((await invoke(...remember, '--approve', approval, '--goal', 'later')).code).toBe('conflict')
    vi.mocked(readPulls).mockResolvedValue({ ...github(), items: [{ ...pr, head: 'b'.repeat(40) }] })
    const item = (await invoke(...discover)).items[0]
    expect(item).toMatchObject({ goal: 'first', status: 'changed' })
    const next = await invoke(...remember, '--approve', item.approval)
    expect(next).toMatchObject({ goal: 'first' })
    expect((await invoke('work', 'forget', saved.id)).code).toBe('not_found')
    renameSync(root, root + '-old')
    mkdirSync(root)
    expect((await invoke(...remember, '--approve', item.approval)).code).toBe('conflict')
    expect((await invoke('work', 'journal')).counts.goals).toBe(0)
  })

  it('never produces an approval from incomplete data, and surfaces errors without local details', async () => {
    const { approval } = (await invoke(...discover)).items[0]
    vi.mocked(readPulls).mockResolvedValue({ ...github(), more: true })
    const partial = await invoke(...discover)
    expect(partial.partial).toBe(true)
    expect(partial.items[0]).not.toHaveProperty('approval')
    expect((await invoke(...remember, '--approve', approval)).code).toBe('conflict')
    vi.mocked(readPulls).mockResolvedValue(github())
    vi.mocked(readLocal).mockResolvedValueOnce({ items: [row], more: true })
    expect((await invoke(...discover)).items[0]).not.toHaveProperty('approval')
    vi.mocked(readLocal).mockRejectedValueOnce(new Error('sensitive-data'))
    expect((await invoke(...discover)).code).toBe('unavailable')
    for (const args of [['--days', '0'], ['--days', '91'], ['--days', '1e1']]) {
      expect((await invoke(...discover, ...args)).ok).toBe(false)
    }
    expect(existsSync(journal)).toBe(false)
  })

  it('refuses unsafe or corrupted journal files without replacing them', async () => {
    const { approval } = (await invoke(...discover)).items[0]
    await invoke(...remember, '--approve', approval)
    const file = join(journal, readdirSync(journal)[0]!)
    writeFileSync(file, 'sensitive-data')
    expect((await invoke('work', 'journal')).ok).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('sensitive-data')
    renameSync(file, file + '.bak')
    symlinkSync(file + '.bak', file)
    expect((await invoke('work', 'journal')).ok).toBe(false)
  })
})
