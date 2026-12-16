import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyWorkspace, workspacePlan } from '../src/workspace/manifest'
import { loadWorkspace, saveWorkspace } from '../src/workspace/store'
import { recordActivity } from '../src/activity/store'
import { resetFetch, setFetch } from '../src/http'
import { runMain } from '../src/main'

const target = { sk: 'tbk_workspace_test_actor', baseUrl: 'https://test.example' }
const uri = 'tool://issues'
const hit = { uri, kind: 'tool', name: 'issues', path: 'dev/issues' } as const
const yaml = 'version: 1\nworkspace: team\nresources: [tool://issues]\n'
const exitCode = process.exitCode
let dir: string
let root: string
let child: string
let file: string
const discover = vi.fn<typeof fetch>()

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'tb-starter-')))
  root = join(dir, 'manager')
  child = join(root, 'nested')
  file = join(root, '.tbconfig')
  vi.stubEnv('XDG_CONFIG_HOME', join(dir, 'config'))
  vi.stubEnv('TB_BASE_URL', undefined)
  vi.stubEnv('TB_SK', undefined)
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  discover.mockReset().mockImplementation(async () => Response.json({ items: [hit], state: 'found', partial: false }))
  setFetch(discover)
})

afterEach(() => {
  process.exitCode = exitCode
  resetFetch()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

async function run(...args: string[]) {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  stdout.mockClear()
  await runMain(['workspace', ...args, '--json'], { from: 'user' })
  const text = stdout.mock.calls.map(([s]) => s).join('')
  expect(text).not.toContain(target.sk)
  return JSON.parse(text)
}

function declared() {
  mkdirSync(child, { recursive: true })
  writeFileSync(file, yaml)
  vi.mocked(process.cwd).mockReturnValue(child)
}

describe('portable workspace declaration', () => {
  it('loads tracked work only when requested, independently of the task lists, and summarizes one concern per goal', async () => {
    declared()
    vi.stubEnv('TB_BASE_URL', target.baseUrl)
    vi.stubEnv('TB_SK', target.sk)
    const now = new Date().toISOString()
    const item = { id: randomUUID(), goal: 'Release', to: 'agent://reviewer', state: 'completed', decision: 'open', updatedAt: now }
    const urgent = { ...item, id: randomUUID(), state: 'needs_review' }
    const active = { ...item, id: randomUUID(), goal: 'Planning', state: 'claimed' }
    const snapshot = { revision: 4, observedAt: now, unavailable: 1, items: [item, active, urgent] }
    const counts = { total: 2, attention: 1, active: 1, accepted: 0, closed: 0 }
    discover.mockImplementation(async url => Response.json(new URL(String(url)).pathname === '/~tasks/work' ? snapshot : { items: [] }))
    expect((await run('brief')).work).toBeUndefined()
    expect((await run('brief', '--work', '--pages', '2')).code).toBe('invalid_argument')
    expect(discover).not.toHaveBeenCalled()
    const brief = await run('brief', '--work')
    expect(brief.work).toMatchObject({
      scope: 'account', counts, unavailable: 1, attention: [{ goal: item.goal, id: urgent.id, reason: 'verify' }],
    })
    expect(brief.tasks).toBeUndefined()
    expect(discover).toHaveBeenCalledTimes(1)
    const combined = await run('brief', '--work', '--tasks', '--counts-only')
    expect(combined.work).toEqual({ scope: 'account', counts, observedAt: now, unavailable: 1 })
    expect(combined.tasks).toMatchObject({ scope: 'account', counts: { total: 0 } })
    expect(JSON.stringify(combined)).not.toMatch(/reviewer|Release|Planning|team|https|session|revision/)
    expect(discover).toHaveBeenCalledTimes(4)
    const stdout = vi.mocked(process.stdout.write)
    stdout.mockClear()
    await runMain(['workspace', 'brief', '--work'], { from: 'user' })
    const text = stdout.mock.calls.map(([s]) => s).join('')
    expect(text).toContain('Incomplete')
    expect(text).toContain('Release · verify')
    expect(text).toContain('tb task get ' + urgent.id)
    expect(text).not.toContain(item.id)
    discover.mockRejectedValueOnce(new Error('private failure'))
    expect(await run('brief', '--work', '--counts-only')).toMatchObject({ code: 'unavailable', error: expect.not.stringContaining('private') })
  })

  it('separates local observations from optional login-wide tasks and emits no private bodies', async () => {
    declared()
    vi.stubEnv('TB_BASE_URL', target.baseUrl)
    vi.stubEnv('TB_SK', target.sk)
    await recordActivity('team', { session: 'original-id', state: 'waiting' })
    await recordActivity('other', { session: 'separate-window', state: 'running' })
    const local = await run('brief')
    expect(local.local).toMatchObject({ atRoot: false, workspace: 'team', counts: { waiting: 1, running: 0, stale: 0 } })
    expect(JSON.stringify(local)).not.toContain('original-id')
    expect(local.tasks).toBeUndefined()
    expect((await run('brief', '--pages', '2')).code).toBe('invalid_argument')
    expect((await run('brief', '--tasks', '--pages', '11')).code).toBe('invalid_argument')
    expect(discover).not.toHaveBeenCalled()
    const now = new Date().toISOString()
    const item = {
      id: randomUUID(), requestId: randomUUID(), recipientId: randomUUID(), senderId: randomUUID(),
      state: 'pending', to: 'agent://reviewer', instruction: 'private task text',
      createdAt: now, updatedAt: now, expiresAt: now,
    }
    const prior = { ...item, id: randomUUID(), state: 'declined', report: 'private report', claimantId: randomUUID() }
    discover.mockImplementation(async (url, init) => {
      expect(new URL(String(url)).pathname).toBe('/~tasks/list')
      const { cursor } = JSON.parse(String(init?.body))
      return Response.json(cursor ? { items: [prior] } : { items: [item], cursor: 'more' })
    })
    const counts = await run('brief', '--tasks', '--counts-only')
    expect(counts.tasks).toMatchObject({ scope: 'account', counts: { total: 1, attention: 1 }, more: { sent: true, inbox: true } })
    expect(JSON.stringify(counts)).not.toMatch(/reviewer|team|terminal|https|session|private|attention":\[/)
    const full = await run('brief', '--tasks', '--pages', '2')
    expect(full.tasks.counts.total).toBe(2)
    expect(full.tasks.more).toEqual({ sent: false, inbox: false })
    expect(full.tasks.attention[0]).toMatchObject({ id: prior.id, agent: 'reviewer', box: 'sent', state: 'declined' })
    expect(JSON.stringify(full)).not.toMatch(/private|original-id/)
    expect(discover).toHaveBeenCalledTimes(6)
    discover.mockRejectedValueOnce(new Error('private failure'))
    expect(await run('brief', '--tasks')).toMatchObject({ code: 'unavailable', error: expect.not.stringContaining('private') })
  })

  it('stops both reads on denial or cursor cycles and never prints partial snapshots', async () => {
    declared()
    vi.stubEnv('TB_BASE_URL', target.baseUrl)
    vi.stubEnv('TB_SK', target.sk)
    let resolvePage!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
      resolvePage = resolve
    })
    discover.mockRejectedValueOnce(new Error('private')).mockImplementationOnce(() => pending)
    expect(await run('brief', '--tasks', '--pages', '10')).toMatchObject({ code: 'unavailable' })
    resolvePage(Response.json({ items: [], cursor: 'retry' }))
    await new Promise(resolve => setImmediate(resolve))
    expect(discover).toHaveBeenCalledTimes(2)
    discover.mockClear().mockImplementation(async (_, init) => {
      const { box, cursor } = JSON.parse(String(init?.body))
      return Response.json({ items: [], ...(box === 'sent' && { cursor: cursor === 'a' ? 'b' : 'a' }) })
    })
    const error = await run('brief', '--tasks', '--pages', '10')
    expect(error).toMatchObject({ code: 'unavailable' })
    expect(error.tasks).toBeUndefined()
    expect(discover).toHaveBeenCalledTimes(4)
  })

  it('creates an offline manager and runs its actual sample, without a login, host changes or overwrites', async () => {
    const { files, workspace } = await run('init', 'manager')
    expect(workspace).toMatch(/^team-[a-f0-9]{10}$/)
    expect(readFileSync(join(root, 'adapters/claude/hooks/hooks.json'), 'utf8')).toContain('tb activity record ' + workspace)
    expect((await run('init', 'another')).workspace).not.toBe(workspace)
    expect(files).toEqual(expect.arrayContaining([
      '.tbconfig', 'AGENTS.md', '.agents/skills/tb-manager/SKILL.md', '.agents/subagents/worker.md',
      '.agents/subagents/reviewer.md', 'cron/manager.crontab', 'scripts/brief.mjs',
    ]))
    const demo = execFileSync(process.execPath, ['scripts/brief.mjs', '--demo'], { cwd: root, encoding: 'utf8' })
    expect(demo).toContain('离线演练')
    expect(demo).toContain('申请只读权限 · 等待 · 120 分钟前更新')
    expect(demo).toContain('运行 2（超过 30 分钟无更新 1）')
    writeFileSync(join(root, 'AGENTS.md'), 'custom')
    expect((await run('init', root)).code).toBe('conflict')
    expect((await run('init', root, '--config-only')).code).toBe('conflict')
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe('custom')
    vi.mocked(process.cwd).mockReturnValue(root)
    expect(await run('plan')).toMatchObject({ root, workspace, resources: [], approval: null })
    expect(existsSync(join(dir, 'config'))).toBe(false)
    expect(discover).not.toHaveBeenCalled()
  })

  it('only writes the declaration to an existing repository and refuses a symbolic link', async () => {
    mkdirSync(root)
    symlinkSync(root, join(dir, 'alias'), 'dir')
    expect((await run('init', 'alias', '--config-only')).ok).toBe(false)
    expect(existsSync(file)).toBe(false)
    expect((await run('init', root, '--name', 'team;curl', '--config-only')).code).toBe('invalid_argument')
    expect(await run('init', root, '--config-only', '--name', 'alpha')).toEqual({ root, workspace: 'alpha', files: ['.tbconfig'] })
    expect(existsSync(join(root, 'AGENTS.md'))).toBe(false)
  })

  it('previews offline, then applies to the manifest root only with the reviewed login and resources', async () => {
    declared()
    expect(await run('plan')).toMatchObject({ resources: [uri], approval: null })
    vi.stubEnv('TB_BASE_URL', target.baseUrl)
    vi.stubEnv('TB_SK', target.sk)
    const { approval } = await run('plan')
    expect(approval).toMatch(/^[0-9a-f]{64}$/)
    expect(loadWorkspace(target)).toBeUndefined()
    expect((await run('apply', '--approve', approval, '--sk', 'other')).code).toBe('conflict')
    expect((await run('apply', '--approve', approval, '--base-url', 'https://other.example')).code).toBe('permission_denied')
    expect((await run('apply', '--approve', approval, '--base-url', 'https://other.example', '--sk', target.sk)).code).toBe('conflict')
    writeFileSync(file, yaml.replace('team', 'another'))
    expect((await run('apply', '--approve', approval)).code).toBe('conflict')
    expect(discover).not.toHaveBeenCalled()
    writeFileSync(file, yaml)
    expect(await run('apply', '--approve', approval)).toMatchObject({ root, state: 'bound', items: [{ uri }] })
    expect(loadWorkspace(target, root)?.id).toBe(loadWorkspace(target, child)?.id)
    expect(discover).toHaveBeenCalledTimes(1)
    writeFileSync(file, yaml.replace(uri, ''))
    expect(await run('plan')).toMatchObject({ conflict: true, approval: null, existing: [uri] })
    expect(loadWorkspace(target)?.entries).toHaveLength(1)
  })

  it('never applies across a repository boundary, a nearer local selection or a replaced root', async () => {
    declared()
    const { approval } = workspacePlan(target)
    renameSync(root, root + '-old')
    declared()
    await expect(applyWorkspace(target, approval!)).rejects.toMatchObject({ code: 'conflict' })
    saveWorkspace(target, [{ uri, path: hit.path, kind: hit.kind }], child)
    expect(workspacePlan(target).conflict).toBe(true)
    writeFileSync(join(child, '.git'), 'gitdir: ../somewhere')
    expect(() => workspacePlan(target)).toThrow(/No .tbconfig/)
    expect(discover).not.toHaveBeenCalled()
  })

  it('rechecks the reviewed manifest after discovery under the binding lock', async () => {
    declared()
    const { approval } = workspacePlan(target)
    discover.mockImplementationOnce(async () => {
      writeFileSync(file, yaml.replace('issues', 'other'))
      return Response.json({ items: [hit], state: 'found', partial: false })
    })
    await expect(applyWorkspace(target, approval!)).rejects.toMatchObject({ code: 'conflict' })
    expect(loadWorkspace(target)).toBeUndefined()
  })

  it('checks at most four resources at once, preserves order and stops after a failed batch', async () => {
    declared()
    const resources = Array.from({ length: 24 }, (_, n) => 'tool://item' + n)
    writeFileSync(file, JSON.stringify({ version: 1, workspace: 'demo', resources }))
    const { approval } = workspacePlan(target)
    let active = 0
    let peak = 0
    let missing = resources[5]
    discover.mockImplementation(async (_, init) => {
      const { query } = JSON.parse(String(init?.body))
      const name = query.slice('tool://'.length)
      peak = Math.max(++active, peak)
      // Resolve the first member of each batch last.
      await Promise.resolve()
      if (Number(name.slice(4)) % 4 === 0) await new Promise<void>(done => setImmediate(done))
      active--
      if (query === missing) return Response.json({ state: 'not_found', items: [], partial: false })
      return Response.json({ state: 'found', items: [{ uri: query, name, kind: 'tool', path: 'tools/' + name }], partial: false })
    })
    await expect(applyWorkspace(target, approval!)).rejects.toMatchObject({ code: 'not_found', hint: expect.stringContaining('resource 6') })
    expect(peak).toBe(4)
    expect(active).toBe(0)
    expect(discover).toHaveBeenCalledTimes(8)
    expect(loadWorkspace(target)).toBeUndefined()
    missing = undefined
    const bound = await applyWorkspace(target, approval!)
    expect(bound.entries.map(entry => entry.uri)).toEqual(resources)
    expect(peak).toBe(4)
  })

  it('requires a physical device URI before reading project info or saving a project binding', async () => {
    declared()
    writeFileSync(file, yaml.replace(uri, 'context://bridge'))
    const project = { kind: 'context', uri: 'context://bridge', deviceId: 'mac', name: 'bridge', project: true, path: 'device/mac/projects/bridge', presence: 'online' }
    discover.mockImplementationOnce(async () => Response.json({ items: [project], state: 'found', partial: false }))
    await expect(applyWorkspace(target, workspacePlan(target).approval!)).rejects.toMatchObject({ code: 'conflict' })
    expect(discover).toHaveBeenCalledTimes(1)
    expect(loadWorkspace(target)).toBeUndefined()
  })

  it('rejects links, malformed or executable declarations without falling back or leaking input', async () => {
    declared()
    const local = join(child, '.tbconfig')
    symlinkSync(file, local)
    expect(() => workspacePlan(target)).toThrow()
    rmSync(local)
    linkSync(file, local)
    expect(() => workspacePlan(target)).toThrow()
    rmSync(local)
    for (const bad of [
      yaml + 'command: private-value', yaml + 'baseUrl: https://other.example', yaml + 'workspace: duplicate',
      yaml.replace(uri, 'a'), yaml.replace(uri, uri + ', tool://ISSUES'), yaml.replace(uri, 'https://bad'),
      yaml.replace(uri, 'context://notes/Authorization%3A%20Basic%20ZGVtbzpkZW1v'),
      yaml.replace(uri, 'context://notes/X-Api-Key%3A%20private-value'),
      yaml.replace(uri, 'tool://' + target.sk), yaml.replace(uri, 'context://notes/token%3Dprivate-value'), yaml + ' '.repeat(17 * 1024), 'version: 1\nworkspace: &w team\nresources: [*w]',
    ]) {
      writeFileSync(local, bad)
      const reply = await run('plan')
      expect(reply.ok).toBe(false)
      expect(reply.error).not.toContain('private-value')
    }
    expect(discover).not.toHaveBeenCalled()
  })
})
