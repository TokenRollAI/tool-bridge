import { lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { visit } from 'jsonc-parser'
import { parse } from 'smol-toml'
import { tmpdir } from 'node:os'
import { z } from 'zod/v4'
import {
  executable, fragments, type Host, hosts, invalid, invocation, launcher, location, type Options, paths, type Role, select,
} from './adapter'
import { readFile, safeFailure } from './files'
import { edit, type Fragment } from './edit'
import { CliError } from '../cliError'

// Use the same SessionStart-only selection, commands and timeouts as
// persistent installs. Only generated entries belong in the CLI layer.
function hookArgs(host: 'codex' | 'claude', entries: Fragment[]) {
  const hooks = entries.filter(entry => entry.kind === 'hook')
  if (host === 'claude') {
    return ['--settings', JSON.stringify({ hooks: Object.fromEntries(hooks.map(h => [h.event, [h.value]])) })]
  }
  return hooks.flatMap(({ event, value }) => {
    const [{ command, timeout }] = z.tuple([z.object({ command: z.string(), timeout: z.number() })]).parse(value.hooks)
    return ['-c', `hooks.${event}=[{hooks=[{type="command",command=${JSON.stringify(command)},timeout=${timeout}}]}]`]
  })
}

// A run must not replace entries from a different layer or load a second
// recorder. Never promote a project's own hook commands to CLI overrides.
function conflict(role: Role): never {
  const entry = role === 'activity' ? 'activity hooks or extension' : 'tb_workspace MCP server'
  throw new CliError('Cannot safely add temporary ' + entry + '. Check existing global and project settings.', 'conflict')
}

function checkCodex(text: string, role: Role, entries: Fragment[]) {
  try {
    const config = parse(text, { integersAsBigInt: 'asNeeded' })
    const layers = [config, ...Object.values(z.record(z.string(), z.record(z.string(), z.unknown())).parse(config.profiles ?? {}))]
    for (const layer of layers) {
      // On Codex 0.178, hooks/list includes both layers, but config/read
      // replaces a same-event array. Leave that choice to the user.
      const table = role === 'activity' ? layer.hooks : layer.mcp_servers
      if (table === undefined) continue
      const keys = z.record(z.string(), z.unknown()).parse(table)
      if (role === 'mcp'
        ? Object.hasOwn(keys, 'tb_workspace')
        : entries.some(entry => entry.kind === 'hook' && Object.hasOwn(keys, entry.event))) conflict(role)
    }
  } catch {
    conflict(role)
  }
}

function projectRoots() {
  const roots: string[] = []
  for (let root = realpathSync(process.cwd()); ; root = dirname(root)) {
    roots.push(root)
    if (lstatSync(join(root, '.git'), { throwIfNoEntry: false }) || root === dirname(root)) return roots
  }
}

function checkPi(path: string) {
  const dir = dirname(path)
  for (const name of ['tb-activity.js', 'tb-activity.ts', 'tb-activity.mjs', 'tb-activity', 'pi-activity.mjs']) {
    if (lstatSync(join(dir, name), { throwIfNoEntry: false })) conflict('activity')
  }
  // Pi can also load the extension explicitly, outside its discovery directory.
  const text = readFile(join(dirname(dir), 'settings.json')).text
  if (text === undefined) return
  visit(text, {
    onError: () => conflict('activity'),
    onLiteralValue(value, _offset, _length, _line, _column, getPath) {
      if (typeof value !== 'string' || getPath()[0] !== 'extensions' || /^[-!]/.test(value)) return
      if (/(?:^\+?|[/\\])(?:tb|pi)-activity(?:\.[cm]?[jt]s|[/\\]|$)/.test(value)) conflict('activity')
    },
  }, { allowTrailingComma: true })
}

function checkExisting(host: Host, role: Role, entries: Fragment[]) {
  const roots = projectRoots()
  const global = paths(host, location({ scope: 'global' }))
  const targets = [global, ...roots.map(root => paths(host, { root, scope: 'project', manifest: undefined }))]
  function checkJson(path: string, expected = entries) {
    const text = readFile(path).text
    if (text !== undefined && edit(text, expected, 'inspect').state !== 'absent') conflict(role)
  }
  for (const target of targets) {
    if (host === 'codex') {
      const text = readFile(target.mcp).text
      if (text !== undefined) checkCodex(text, role, entries)
      if (role === 'activity') checkJson(target.activity)
    } else if (host === 'pi') {
      checkPi(target.activity)
    } else if (host === 'claude') {
      if (role === 'activity') {
        checkJson(target.activity)
        if (target !== global) checkJson(join(dirname(target.activity), 'settings.json'))
      } else if (target === global) {
        // Claude keeps project-specific local servers in the user file too.
        checkJson(target.mcp, [...entries, ...roots.map(root => ({
          kind: 'json' as const, path: ['projects', root, 'mcpServers', 'tb_workspace'], value: {},
        }))])
      } else checkJson(target.mcp)
    }
  }
}

// Extra native flags must not silently change which settings we checked,
// supply competing overrides, or suppress the host's own trust checks.
function checkExtra(host: Host, extra: string[]) {
  const unsafe = host === 'codex'
    ? /^(?:-[cCp]|--(?:config|profile|cd|worktree|remote|cloud|dangerously-bypass-hook-trust|dangerously-bypass-approvals-and-sandbox|yolo)(?:=|$))/
    : host === 'pi'
      ? /^(?:-[ea]|--(?:extension|approve|trust|cwd)(?:=|$))/
      : /^(?:-w|--(?:settings|setting-sources|mcp-config|strict-mcp-config|worktree|dangerously-skip-permissions)(?:=|$))/
  if (extra.some(arg => unsafe.test(arg))) invalid('Omit native configuration, working directory and trust overrides for a temporary run.')
}

export function temporary(name: string, opts: Options, tb = launcher(), extra: string[] = []) {
  const result = z.enum(hosts).safeParse(name)
  if (!result.success) invalid('Choose codex, claude or pi.')
  const host = result.data
  checkExtra(host, extra)
  const program = executable(host)
  if (!program) invalid('Host not found on PATH.')
  const where = location({ scope: 'project' })
  const { setup, roles } = select(opts, where)
  const args: string[] = []
  let extension: string | undefined
  if (host === 'agy') invalid('This agy version has no temporary hook or MCP override. Use project scope.')
  if (host === 'pi' && roles.includes('mcp')) invalid('Pi supports a one-run activity extension. Use project scope for Pi MCP.')
  try {
    for (const role of roles) {
      const call = invocation(tb, role, host, setup)
      const entries = fragments(host, role, call)
      checkExisting(host, role, entries)
      if (role === 'mcp') {
        if (host === 'claude') args.push('--mcp-config', JSON.stringify({ mcpServers: { tb_workspace: call } }))
        else args.push('-c', 'mcp_servers.tb_workspace={command=' + JSON.stringify(call.command) + ',args=' + JSON.stringify(call.args) + '}')
      } else if (host === 'pi') {
        const [entry] = entries
        if (entry?.kind !== 'file') invalid('Missing Pi extension.')
        extension = entry.value
      } else args.push(...hookArgs(host, entries))
    }
  } catch (error) {
    safeFailure(error)
  }
  return { host, program, args, extension }
}

export async function runOnce(name: string, opts: Options, extra: string[]) {
  if (opts.json) invalid('An interactive host cannot produce TB JSON. Use harness export to inspect the command contract.')
  const { program, args, extension } = temporary(name, opts, undefined, extra)
  let folder: string | undefined
  try {
    if (extension) {
      folder = mkdtempSync(join(tmpdir(), 'tb-pi-'))
      const path = join(folder, 'activity.mjs')
      writeFileSync(path, extension, { flag: 'wx', mode: 0o600 })
      args.push('-e', path)
    }
    return await new Promise<number>((resolve, reject) => {
      const child = spawn(program, [...args, ...extra], { stdio: 'inherit' })
      const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
      let timer: NodeJS.Timeout | undefined
      function forward(signal: NodeJS.Signals) {
        child.kill(signal)
        timer ??= setTimeout(() => child.kill('SIGKILL'), 5000).unref()
      }
      function cleanup() {
        clearTimeout(timer)
        for (const signal of signals) process.off(signal, forward)
      }
      for (const signal of signals) process.on(signal, forward)
      child.once('error', () => {
        cleanup()
        reject(new CliError('Cannot start the selected host.', 'unavailable'))
      })
      child.once('exit', (code, signal) => {
        cleanup()
        resolve(code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : signal === 'SIGHUP' ? 129 : 1))
      })
    })
  } finally {
    if (folder) rmSync(folder, { recursive: true, force: true })
  }
}
