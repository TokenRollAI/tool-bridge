import type { ExecFileOptions } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseGitHubOrigin, readPulls, resolveRepo } from '../src/journal/github'
import { CliError } from '../src/cliError'

const execute = vi.hoisted(() => vi.fn<(tool: string, args: string[], options: ExecFileOptions) => Promise<{ stdout: string }>>())
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: execute }) }
})

let dir: string
let root: string
let home: string
const repo = 'owner/repo'
const origin = 'https://github.com/Owner/Repo.git'
const config = '[remote "origin"]\n  url = ' + origin + '\n'
const secret = 'do-not-disclose'

beforeEach(() => {
  execute.mockReset()
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'journal-github-')))
  root = join(dir, 'checkout')
  home = join(dir, 'home')
  mkdirSync(home)
  mkdirSync(join(root, 'nested'), { recursive: true })
  vi.spyOn(process, 'cwd').mockReturnValue(join(root, 'nested'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('XDG_CONFIG_HOME', undefined)
  vi.stubEnv('GH_CONFIG_DIR', undefined)
  vi.stubEnv('GH_TOKEN', 'test-auth')
  for (const key of ['TB_SK', 'GH_REPO', 'GH_HOST', 'GH_PAGER', 'GIT_DIR', 'GIT_CONFIG_COUNT', 'GIT_EXEC_PATH', 'GIT_TRACE', 'GIT_BRANCH', 'HTTP_PROXY']) {
    vi.stubEnv(key, secret)
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

describe('github.com origins', () => {
  it.each([origin, 'ssh://git@github.com/Owner/REPO', 'git@GitHub.com:owner/Repo.git/', 'https://github.com/Owner/repo/'])('normalizes %s', (value) => {
    expect(parseGitHubOrigin(value)).toBe(repo)
  })

  it.each([
    'https://secret@github.com/owner/repo', 'https://user:secret@github.com/owner/repo',
    'https://github.com@evil.example/owner/repo', 'https://github.com.evil/owner/repo',
    'ssh://token@github.com/owner/repo', 'git@github.com:owner/repo?token=secret', 'http://github.com/owner/repo',
    'https://github.com/owner/%2frepo', 'https://github.com/owner/..', 'https://github.com/owner/repo#secret',
    'https://github.com/owner/a/../repo', origin + '\n', 'https://github.com/owner/$(id)', 'owner/repo',
  ])('rejects %s', (value) => {
    expect(parseGitHubOrigin(value)).toBeUndefined()
  })
})

describe('local git discovery', () => {
  beforeEach(async () => {
    // Synthetic Git metadata, no init, checkout, real account or network.
    const { execFile } = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    execute.mockImplementation(async (tool, args, options) => {
      if (tool !== 'git') throw new Error('unexpected command')
      return promisify(execFile)('git', args, { ...options, encoding: 'utf8', env: { ...options.env, GIT_CONFIG_NOSYSTEM: '1' } })
    })
    mkdirSync(join(root, '.git/objects'), { recursive: true })
    mkdirSync(join(root, '.git/refs'))
    writeFileSync(join(root, '.git/HEAD'), 'ref: refs/heads/main\n')
    writeFileSync(join(root, '.git/config'), config)
  })

  it('uses the physical root and only bounded read-only builtins with a clean environment', async () => {
    symlinkSync(join(root, 'nested'), join(dir, 'alias'))
    vi.mocked(process.cwd).mockReturnValue(join(dir, 'alias'))
    await expect(resolveRepo('OWNER/Repo')).resolves.toEqual({ root, repo })
    expect(execute).toHaveBeenCalledTimes(3)
    for (const [tool, args, options] of execute.mock.calls) {
      expect(tool).toBe('git')
      expect(args).toEqual(expect.arrayContaining(['--no-pager', 'core.hooksPath=/dev/null', 'core.fsmonitor=false']))
      expect(options.cwd).toBe(root)
      expect(options.shell).toBeFalsy()
      expect(options.timeout).toBeGreaterThan(0)
      expect(options.maxBuffer).toBeGreaterThan(0)
      expect(JSON.stringify(options.env)).not.toContain(secret)
      expect(options.env?.GH_TOKEN).toBeUndefined()
    }
  })

  it('accepts linked worktrees only with a matching backlink', async () => {
    const linked = join(dir, 'linked')
    const gitdir = join(root, '.git/worktrees/linked')
    mkdirSync(linked)
    mkdirSync(gitdir, { recursive: true })
    writeFileSync(join(linked, '.git'), 'gitdir: ' + gitdir + '\n')
    writeFileSync(join(gitdir, 'HEAD'), 'ref: refs/heads/topic\n')
    writeFileSync(join(gitdir, 'commondir'), '../..\n')
    vi.mocked(process.cwd).mockReturnValue(linked)
    await expect(resolveRepo()).rejects.toBeInstanceOf(CliError)
    writeFileSync(join(gitdir, 'gitdir'), join(linked, '.git') + '\n')
    await expect(resolveRepo()).resolves.toEqual({ root: linked, repo })
  })

  it('stops at a nested symlink marker', async () => {
    symlinkSync(join(root, '.git'), join(root, 'nested/.git'))
    await expect(resolveRepo()).rejects.toBeInstanceOf(CliError)
    expect(execute).not.toHaveBeenCalled()
  })

  it('refuses Git internals and a symlinked local config before invoking Git', async () => {
    vi.mocked(process.cwd).mockReturnValue(join(root, '.git/objects'))
    await expect(resolveRepo()).rejects.toBeInstanceOf(CliError)
    vi.mocked(process.cwd).mockReturnValue(root)
    writeFileSync(join(dir, 'other'), config)
    rmSync(join(root, '.git/config'))
    symlinkSync(join(dir, 'other'), join(root, '.git/config'))
    await expect(resolveRepo()).rejects.toBeInstanceOf(CliError)
    expect(execute).not.toHaveBeenCalled()
  })

  it('rejects global host rewrites, ambiguous origins, credentials and mismatched requests', async () => {
    await expect(resolveRepo('other/repo')).rejects.toBeInstanceOf(CliError)
    await expect(resolveRepo(origin)).rejects.toBeInstanceOf(CliError)
    writeFileSync(join(home, '.gitconfig'), '[url "https://evil.invalid/"]\n  insteadOf = https://github.com/\n')
    await expect(resolveRepo()).rejects.toBeInstanceOf(CliError)
    writeFileSync(join(home, '.gitconfig'), '')
    writeFileSync(join(root, '.git/config'), config + '  url = ' + origin + '\n')
    await expect(resolveRepo()).rejects.toBeInstanceOf(CliError)
    writeFileSync(join(root, '.git/config'), config.replace('github.com', secret + '@github.com'))
    await expect(resolveRepo()).rejects.toMatchObject({ name: 'CliError', message: expect.not.stringContaining(secret) })
  })
})

const user = { login: 'sample' }
const view = { nameWithOwner: 'Owner/Repo', url: 'https://github.com/Owner/Repo', defaultBranchRef: { name: 'main' } }
const since = Date.parse('2026-01-02T00:00:00Z')
const row = {
  number: 12,
  html_url: view.url + '/pull/12',
  state: 'open',
  title: secret,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  closed_at: null,
  merged_at: null,
  base: { repo: { full_name: view.nameWithOwner } },
  head: { ref: 'topic', sha: 'a'.repeat(40), repo: { full_name: view.nameWithOwner } },
}

function respond(rows: unknown[], next = false) {
  const headers = 'HTTP/2.0 200 OK\r\n' + (next ? 'Link: <https://evil.invalid/>; rel="next"\r\n' : '') + '\r\n'
  execute.mockResolvedValueOnce({ stdout: JSON.stringify(user) })
    .mockResolvedValueOnce({ stdout: JSON.stringify(view) })
    .mockResolvedValueOnce({ stdout: headers + JSON.stringify(rows) })
}

describe('one read-only GitHub page', () => {
  it('checks identity then repository, leaks no local signals and never follows a link', async () => {
    respond([row], true)
    await expect(readPulls({ root, repo }, since)).resolves.toEqual({
      ...user,
      defaultBranch: 'main',
      more: true,
      items: [{
        number: 12, state: 'OPEN', url: row.html_url.toLowerCase(), createdAt: Date.parse(row.created_at),
        updatedAt: since, head: row.head.sha, branch: 'topic', fork: false,
      }],
    })
    expect(execute).toHaveBeenCalledTimes(3)
    const commands = execute.mock.calls.map(([, args]) => args)
    expect(commands[0]).toContain('user')
    expect(commands[1]).toContain('/repos/owner/repo')
    expect(commands[2]).toContain('/repos/owner/repo/pulls?state=all&sort=updated&direction=desc&per_page=100')
    for (const [tool, args, options] of execute.mock.calls) {
      expect(tool).toBe('gh')
      expect(options.cwd).toBe('/')
      expect(options.env).toMatchObject({ GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_PAGER: 'cat' })
      expect(options.shell).toBeFalsy()
      expect(options.timeout).toBeGreaterThan(0)
      expect(options.maxBuffer).toBeGreaterThan(0)
      expect(JSON.stringify([args, options])).not.toContain(root)
      expect(JSON.stringify([args, options])).not.toContain(secret)
      expect(args).not.toContain('--paginate')
    }
  })

  it('returns only explicitly requested, screened PR titles', async () => {
    for (const [title, enabled, expected] of [
      ['private example', false, undefined], ['private example', true, 'private example'],
      ['newline\ncommand', true, undefined], ['tbk_secret', true, undefined],
    ] as const) {
      respond([{ ...row, title }])
      const result = await readPulls({ root, repo }, since, enabled)
      expect(result.items[0]?.title).toBe(expected)
    }
  })

  it('maps merged and closed, treats missing heads as forks and stops at the window', async () => {
    const closed = { ...row, state: 'closed', closed_at: row.updated_at }
    respond([
      { ...closed, merged_at: row.updated_at, head: { ...row.head, repo: null } },
      { ...closed, number: 13, html_url: view.url + '/pull/13', head: { ...row.head, repo: { full_name: 'fork/repo' } } },
      { ...row, number: 14, html_url: view.url + '/pull/14', updated_at: row.created_at },
    ], true)
    await expect(readPulls({ root, repo }, since)).resolves.toMatchObject({
      more: false, items: [{ state: 'MERGED', closedAt: since, fork: true }, { state: 'CLOSED', fork: true }],
    })
  })

  it('refuses malformed input and project-controlled gh configuration before gh starts', async () => {
    await expect(readPulls({ root, repo: '../repo' }, since)).rejects.toBeInstanceOf(CliError)
    vi.stubEnv('GH_CONFIG_DIR', root)
    await expect(readPulls({ root, repo }, since)).rejects.toBeInstanceOf(CliError)
    vi.stubEnv('GH_CONFIG_DIR', undefined)
    mkdirSync(join(home, '.config/gh'), { recursive: true })
    writeFileSync(join(root, 'config.yml'), secret)
    symlinkSync(join(root, 'config.yml'), join(home, '.config/gh/config.yml'))
    await expect(readPulls({ root, repo }, since)).rejects.toBeInstanceOf(CliError)
    expect(execute).not.toHaveBeenCalled()
  })

  it('distinguishes a complete 100-row page from overflow and rejects oversized responses', async () => {
    const full = Array.from({ length: 100 }, (_, index) => ({ ...row, number: index + 1, html_url: view.url + '/pull/' + (index + 1) }))
    respond(full)
    await expect(readPulls({ root, repo }, since)).resolves.toMatchObject({ more: false })
    respond(full, true)
    await expect(readPulls({ root, repo }, since)).resolves.toMatchObject({ more: true })
    respond([...full, row])
    await expect(readPulls({ root, repo }, since)).rejects.toBeInstanceOf(CliError)
  })

  it('stops on invalid identity, redirected projects and subprocess errors without echoing data', async () => {
    execute.mockResolvedValueOnce({ stdout: JSON.stringify({ login: '' }) })
      .mockResolvedValueOnce({ stdout: JSON.stringify(user) })
      .mockResolvedValueOnce({ stdout: JSON.stringify({ ...view, nameWithOwner: 'other/repo' }) })
      .mockRejectedValueOnce(new Error(secret))
    for (const calls of [1, 3, 4]) {
      await expect(readPulls({ root, repo }, since)).rejects.toMatchObject({ name: 'CliError', message: expect.not.stringContaining(secret) })
      expect(execute).toHaveBeenCalledTimes(calls)
    }
  })

  it.each([{ html_url: 'https://evil.invalid/pull/12' }, { base: { repo: { full_name: 'other/repo' } } }, { updated_at: secret }, { head: { ...row.head, sha: secret } }])('fails closed on invalid PR data %j', async (value) => {
    respond([{ ...row, ...value }])
    await expect(readPulls({ root, repo }, since)).rejects.toMatchObject({ name: 'CliError', message: expect.not.stringContaining(secret) })
  })
})
