import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import { z } from 'zod/v4'
import which from 'which'
import type { Fragment } from './edit'
import { nativeHooks } from '../commands/activityHooks'
import { historyAlias } from '../activity/historyTypes'
import { findManifest } from '../workspace/manifest'
import { CliError } from '../cliError'
import { piExtension } from './pi'

export const hosts = ['codex', 'claude', 'pi', 'agy'] as const
export type Host = typeof hosts[number]
export type Scope = 'global' | 'project'
export type Role = 'activity' | 'mcp'
export type Launch = { args: string[], command: string }
export const label = historyAlias.max(63).lowercase()
export const settings = z.strictObject({
  announce: z.boolean(), announceOnly: z.boolean(),
  workspace: label,
  project: historyAlias.optional(),
  context: z.boolean(), herdr: z.boolean(),
  tools: z.boolean(), materials: z.boolean(), history: z.boolean(), historyContext: z.boolean(),
})
export type Settings = z.infer<typeof settings>
export interface Options {
  activity?: boolean
  all?: boolean
  announce?: boolean
  announceOnly?: boolean
  approve?: string
  context?: boolean
  dryRun?: boolean
  herdr?: boolean
  history?: boolean
  historyContext?: boolean
  json?: boolean
  materials?: boolean
  mcp?: boolean
  project?: string
  scope?: string
  tools?: boolean
  workspace?: string
}

export function invalid(reason: string): never {
  throw new CliError(reason, 'invalid_argument')
}

export function executable(host: Host): string | undefined {
  // Never probe the program with --version or run it during discovery.
  const path = which.sync(host, { nothrow: true })
  return path && isAbsolute(path) ? path : undefined
}

export function launcher(): Launch {
  // An installed npm shim and a standalone Bun executable both work without
  // depending on the PATH or the current directory of a future hook.
  const command = realpathSync(process.execPath)
  const binary = process.versions.bun && process.argv[1]?.startsWith('/$bunfs/')
  const args = binary ? [] : [realpathSync(process.argv[1]!)]
  return { command, args }
}

export function available(invocation: Launch) {
  try {
    accessSync(invocation.command, constants.X_OK)
    return [invocation.command, ...invocation.args].every(path => isAbsolute(path) && statSync(path).isFile())
  } catch {
    return false
  }
}

export function location(opts: Options, tolerateInvalid = false) {
  const scope = opts.scope ?? 'global'
  if (scope !== 'project' && scope !== 'global') invalid('Use --scope global or --scope project.')
  const home = homedir()
  if (!isAbsolute(home)) invalid('Use an absolute home directory.')
  if (scope === 'global') return { scope: 'global' as const, root: realpathSync(home), manifest: undefined }
  let manifest
  try {
    manifest = findManifest()
  } catch (error) {
    if (!tolerateInvalid && !(error instanceof CliError && error.code === 'not_found')) throw error
  }
  return { scope: 'project' as const, root: manifest?.root ?? realpathSync(process.cwd()), manifest }
}
export type Location = ReturnType<typeof location>

export function select(opts: Options, where: Location): { roles: Role[], setup: Settings } {
  const mcp = !!(opts.mcp || opts.history || opts.historyContext || opts.materials || opts.tools)
  const activity = !!(opts.announceOnly || opts.activity || opts.context || opts.herdr || opts.project !== undefined || !mcp)
  if (opts.announceOnly && (opts.announce === false || opts.activity || opts.herdr || opts.context || opts.project !== undefined)) {
    invalid('--announce-only does not record sessions. Omit activity options.')
  }
  const workspace = opts.workspace ?? where.manifest?.workspace ?? 'coding'
  if (opts.historyContext && !opts.history) invalid('Use --history-context together with --history.')
  if (opts.history && workspace !== where.manifest?.workspace) {
    invalid('History requires --scope project in a trusted directory with a matching .tbconfig.')
  }
  const value = settings.safeParse({
    announce: opts.announce !== false, announceOnly: !!opts.announceOnly,
    workspace, project: opts.project, context: !!opts.context, herdr: !!opts.herdr,
    history: !!opts.history, historyContext: !!opts.historyContext, tools: !!opts.tools, materials: !!opts.materials,
  })
  if (!value.success) invalid('Use a public lowercase workspace name and a short public project alias.')
  const roles: Role[] = []
  if (activity) roles.push('activity')
  if (mcp) roles.push('mcp')
  return { roles, setup: value.data }
}

export function paths(host: Host, where: Location) {
  const { root, scope } = where
  const local = scope === 'project'
  const directory = (env: string, fallback: string) => {
    const dir = local ? undefined : process.env[env]
    if (dir && !isAbsolute(dir)) invalid('Use absolute harness configuration directories.')
    return dir || join(root, fallback)
  }
  switch (host) {
    case 'codex': {
      const dir = directory('CODEX_HOME', '.codex')
      return { activity: join(dir, 'hooks.json'), mcp: join(dir, 'config.toml') }
    }
    case 'claude': {
      const dir = directory('CLAUDE_CONFIG_DIR', '.claude')
      return {
        activity: join(dir, local ? 'settings.local.json' : 'settings.json'),
        mcp: local ? join(root, '.mcp.json') : join(process.env.CLAUDE_CONFIG_DIR || root, '.claude.json'),
      }
    }
    case 'pi': {
      const dir = directory('PI_CODING_AGENT_DIR', local ? '.pi' : '.pi/agent')
      return { activity: join(dir, 'extensions', 'tb-activity.js'), mcp: join(dir, 'mcp.json') }
    }
    case 'agy': {
      const dir = join(root, local ? '.agents' : '.gemini/config')
      return { activity: join(dir, 'hooks.json'), mcp: join(dir, 'mcp_config.json') }
    }
  }
}

export function invocation(tb: Launch, role: Role, source: Host | 'generic', setup: Settings): Launch {
  const args = tb.args.slice()
  if (role === 'activity' && setup.announceOnly) {
    args.push('activity', 'announce', '--source', source)
  } else if (role === 'activity') {
    args.push('activity', 'record', setup.workspace, '--history', '--source', source)
    if (setup.announce && source !== 'generic') args.push('--announce')
    if (setup.project) args.push('--project', setup.project)
    if (setup.herdr) args.push('--herdr')
    if (setup.context) args.push('--context')
  } else {
    args.push('workspace', 'mcp')
    if (setup.history) args.push('--history', setup.workspace)
    if (setup.historyContext) args.push('--history-context')
    if (setup.tools) args.push('--tools')
    if (setup.materials) args.push('--materials')
  }
  return { command: tb.command, args }
}

// The command hooks of these hosts are interpreted by a shell. Restrict every
// word, including executable paths. Pi and stdio always receive argv directly.
export function hookCommand({ command, args }: Launch) {
  if (process.platform === 'win32' || [command, ...args].some(arg => !/^[a-zA-Z0-9_./@+-]+$/.test(arg))) {
    invalid('Command hooks need a trusted absolute POSIX path without spaces or shell syntax.')
  }
  return [command, ...args].join(' ')
}

export function fragments(host: Host, role: Role, call: Launch): Fragment[] {
  if (role === 'mcp') {
    if (host === 'codex') return [{ kind: 'toml', value: call }]
    const value = host === 'pi' ? { ...call, exposure: 'direct' } : call
    return [{ kind: 'json', path: ['mcpServers', 'tb_workspace'], value }]
  }
  if (host === 'pi') return [{ kind: 'file', value: piExtension(call.command, call.args) }]
  const hooks = nativeHooks(host, hookCommand(call))
  const only = call.args.at(-4) === 'activity' && call.args.at(-3) === 'announce'
  if (host === 'agy') {
    const entries = hooks.tb_workspace as Record<string, unknown>
    return [{ kind: 'json', path: ['tb_workspace'], value: only ? { SessionStart: entries.SessionStart } : entries }]
  }
  return Object.entries(hooks.hooks as Record<string, Record<string, unknown>[]>)
    .filter(([event]) => !only || event === 'SessionStart')
    .flatMap(([event, entries]) => entries.map(value => ({ kind: 'hook' as const, event, value })))
}
