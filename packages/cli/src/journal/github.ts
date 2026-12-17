import { isPublicPullTitle, githubRepositoryPattern as repository } from '@tool-bridge/sdk/client'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import pRetry from 'p-retry'
import { z } from 'zod/v4'
import type { Pull, PullPage, Repo } from './types'
import { CliError } from '../cliError'

const run = promisify(execFile)
// Never search the checkout, npm's .bin, or relative PATH entries for either tool.
const PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'

export function parseGitHubOrigin(value: string): string | undefined {
  // Match the wire spelling before any URL normalization (userinfo, dot segments, escapes).
  const path = /^(?:(?:https:\/\/|ssh:\/\/git@)github\.com\/|git@github\.com:)([^/]+\/[^/]+)\/?$/i.exec(value)?.[1]
  const repo = path?.replace(/\.git$/i, '')
  return repo && repository.test(repo) ? repo.toLowerCase() : undefined
}

function outsideProject(path: string, root: string) {
  if (!isAbsolute(path)) throw new Error()
  const physical = lstatSync(path, { throwIfNoEntry: false }) ? realpathSync(path) : resolve(path)
  if (physical === root || physical.startsWith(root + sep)) throw new Error()
  return physical
}

function environment(root: string, gh: boolean) {
  const env: NodeJS.ProcessEnv = { PATH }
  for (const key of ['HOME', 'XDG_CONFIG_HOME', ...(gh ? ['GH_CONFIG_DIR'] : [])]) {
    const dir = process.env[key]
    if (dir) env[key] = outsideProject(dir, root)
  }
  if (gh) {
    // Even a trusted HOME can contain a symlink into a checkout.
    if (!env.HOME) throw new Error()
    const config = env.GH_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME ?? join(env.HOME, '.config'), 'gh')
    env.GH_CONFIG_DIR = outsideProject(config, root)
    for (const name of ['config.yml', 'hosts.yml']) outsideProject(join(env.GH_CONFIG_DIR, name), root)
  }
  return env
}

function trusted(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && (stat.isSymbolicLink() || (stat.mode & 0o002) || (process.getuid && stat.uid !== process.getuid()))) {
    throw new Error()
  }
  return stat
}

function checkoutRoot() {
  let root = realpathSync(process.cwd())
  if (root.split(sep).some(part => part.toLowerCase() === '.git')) throw new Error()
  while (dirname(root) !== root) {
    const marker = trusted(join(root, '.git'))
    if (marker) {
      if (!trusted(root)?.isDirectory() || !(marker.isDirectory() || (marker.isFile() && marker.size <= 4096))) throw new Error()
      if (marker.isDirectory() && !trusted(join(root, '.git', 'config'))?.isFile()) throw new Error()
      return root
    }
    root = dirname(root)
  }
  throw new Error()
}

export async function resolveRepo(requested?: string): Promise<Repo> {
  try {
    if (requested !== undefined && !repository.test(requested)) throw new Error()
    const root = checkoutRoot()
    const env = {
      ...environment(root, false),
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_ALLOW_PROTOCOL: '',
      GIT_NO_LAZY_FETCH: '1',
    }
    const git = async (...args: string[]) => (await run('git', [
      '--no-pager', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args,
    ], { cwd: root, env, timeout: 5000, maxBuffer: 64 * 1024, killSignal: 'SIGKILL' })).stdout

    // Check Git's physical root against the nearest marker. A linked worktree must
    // have the reverse pointer too, not just a .git file pointing at another repo.
    const paths = await git('rev-parse', '--show-toplevel', '--absolute-git-dir', '--path-format=absolute', '--git-common-dir')
    const [top, dir, common] = paths.split('\n')
    if (top !== root || !dir || !common || paths !== [top, dir, common, ''].join('\n')
      || realpathSync(dir) !== dir || realpathSync(common) !== common
      || !trusted(dir)?.isDirectory() || !trusted(common)?.isDirectory() || !trusted(join(common, 'config'))?.isFile()) throw new Error()
    const marker = join(root, '.git')
    if (dir !== marker || common !== marker) {
      const back = join(dir, 'gitdir')
      const stat = trusted(back)
      if (!trusted(marker)?.isFile() || dirname(dir) !== join(common, 'worktrees') || !stat?.isFile()
        || stat.size > 4096 || resolve(dir, readFileSync(back, 'utf8').replace(/\n$/, '')) !== marker) throw new Error()
    }

    // Require a single literal, local origin. Also check Git's effective URL
    // (includes, worktree/global config and url.*.insteadOf can change it).
    const raw = await git('config', '--local', '--no-includes', '--null', '--get-all', 'remote.origin.url')
    const url = raw.slice(0, -1)
    const repo = parseGitHubOrigin(url)
    if (!raw.endsWith('\0') || !repo || (requested !== undefined && requested.toLowerCase() !== repo)
      || await git('remote', 'get-url', '--all', 'origin') !== url + '\n') throw new Error()
    return { root, repo }
  } catch {
    throw new CliError('Expected a trusted Git worktree with one matching, unmodified github.com origin.', 'invalid_argument')
  }
}

const branch = z.string().min(1).max(1024).regex(/^[^\p{C}\s]+$/u)
const account = z.object({ login: z.string().regex(/^[a-z0-9_-]{1,100}$/i) })
const project = z.object({ nameWithOwner: z.string(), url: z.string(), defaultBranchRef: z.object({ name: branch }) })
const timestamp = z.iso.datetime().transform(value => Date.parse(value))
const remote = z.object({ full_name: z.string().regex(repository) })
const pulls = z.array(z.object({
  number: z.int().positive(),
  html_url: z.string(),
  title: z.string().optional(),
  state: z.enum(['open', 'closed']),
  created_at: timestamp,
  updated_at: timestamp,
  closed_at: timestamp.nullable(),
  merged_at: timestamp.nullable(),
  base: z.object({ repo: remote }),
  head: z.object({ repo: remote.nullable(), ref: branch, sha: z.string().regex(/^[0-9a-f]{40}$/i) }),
})).max(100)

function pullPage(output: string, repo: string, since: number, titles: boolean) {
  // Only inspect pagination metadata. Never follow a Link supplied by the server.
  const header = /^HTTP\/[\d.]+ 200[^\n]*\n(?:[^\r\n]+\r?\n)*\r?\n/i.exec(output)?.[0]
  if (!header) throw new Error()
  const rows = pulls.parse(JSON.parse(output.slice(header.length)))
  const items: Pull[] = []
  let previous = Infinity
  for (const row of rows) {
    const url = 'https://github.com/' + repo + '/pull/' + row.number
    if (row.base.repo.full_name.toLowerCase() !== repo || row.html_url.toLowerCase() !== url
      || row.updated_at > previous || row.created_at > row.updated_at
      || (row.state === 'closed') !== (row.closed_at !== null) || (row.merged_at !== null && row.state !== 'closed')) throw new Error()
    previous = row.updated_at
    if (previous < since) continue
    items.push({
      number: row.number,
      ...(titles && row.title && isPublicPullTitle(row.title) && { title: row.title }),
      url,
      state: row.merged_at !== null ? 'MERGED' : row.state === 'closed' ? 'CLOSED' : 'OPEN',
      branch: row.head.ref,
      head: row.head.sha,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.closed_at !== null && { closedAt: row.closed_at }),
      fork: row.head.repo?.full_name.toLowerCase() !== repo,
    })
  }
  return { items, more: previous >= since && /^link:.*\brel="next"/im.test(header) }
}

export async function readPulls({ root, repo }: Repo, since: number, titles = false): Promise<PullPage> {
  let message = 'Could not verify the active github.com account with gh.'
  try {
    if (!repository.test(repo) || repo !== repo.toLowerCase() || !Number.isSafeInteger(since)) throw new Error()
    const env = {
      ...environment(root, true),
      GH_TOKEN: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN,
      GH_HOST: 'github.com',
      GH_NO_UPDATE_NOTIFIER: '1',
      GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
      GH_PROMPT_DISABLED: '1',
      GH_PAGER: 'cat',
    }
    // Nothing from the checkout (including PWD, Git state or a local branch)
    // belongs in gh's environment, working directory or API parameters.
    const gh = (...args: string[]) => pRetry(async () => (await run('gh', args, {
      cwd: '/', env, timeout: 20_000, maxBuffer: 16 * 1024 * 1024, killSignal: 'SIGKILL',
    })).stdout, {
      retries: 1, minTimeout: 350,
      shouldRetry: ({ error }) => 'stderr' in error && typeof error.stderr === 'string'
        && /EOF|TLS handshake timeout|connection reset by peer|i\/o timeout/i.test(error.stderr),
    })
    const api = ['api', '--hostname', 'github.com', '--method', 'GET']
    const { login } = account.parse(JSON.parse(await gh(...api, 'user', '--jq', '{login}')))
    message = 'Could not verify the github.com repository and its default branch.'
    const view = project.parse(JSON.parse(await gh(...api, '/repos/' + repo, '--jq', '{nameWithOwner:.full_name,url:.html_url,defaultBranchRef:{name:.default_branch}}')))
    if (view.nameWithOwner.toLowerCase() !== repo || view.url.toLowerCase() !== 'https://github.com/' + repo) throw new Error()
    message = 'Could not verify GitHub pull request metadata.'
    const output = await gh(...api, '/repos/' + repo + '/pulls?state=all&sort=updated&direction=desc&per_page=100',
      '--include', '--jq', 'map({number,' + (titles ? 'title,' : '') + 'html_url,state,created_at,updated_at,closed_at,merged_at,base:{repo:(.base.repo|{full_name})},head:{sha:.head.sha,ref:.head.ref,repo:(.head.repo|if . then {full_name} else null end)}})')
    return { login, defaultBranch: view.defaultBranchRef.name, ...pullPage(output, repo, since, titles) }
  } catch {
    throw new CliError(message, 'unavailable')
  }
}
