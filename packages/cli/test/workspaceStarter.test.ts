import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyWorkspace, workspacePlan } from '../src/workspace/manifest'
import { loadWorkspace, saveWorkspace } from '../src/workspace/store'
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
  it('creates an offline manager and runs its actual sample, without a login, host changes or overwrites', async () => {
    const { files, workspace } = await run('init', 'manager')
    expect(workspace).toMatch(/^team-[a-f0-9]{10}$/)
    expect(readFileSync(join(root, 'adapters/claude/hooks/hooks.json'), 'utf8')).toContain('tb activity record ' + workspace)
    expect((await run('init', 'another')).workspace).not.toBe(workspace)
    expect(files).toEqual(expect.arrayContaining([
      '.tbconfig', 'AGENTS.md', '.agents/skills/tb-manager/SKILL.md', '.agents/subagents/worker.md',
      '.agents/subagents/reviewer.md', 'cron/manager.crontab', 'scripts/brief.mjs',
    ]))
    expect(execFileSync(process.execPath, ['scripts/brief.mjs', '--demo'], { cwd: root, encoding: 'utf8' })).toContain('离线演练')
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
