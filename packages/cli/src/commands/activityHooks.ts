import type { Command } from 'commander'
import { posix } from 'node:path'
import { historyAlias, historySource } from '../activity/historyTypes'
import { CliError } from '../cliError'
import { printJson } from '../output'

const hosts = historySource.extract(['codex', 'claude', 'agy'])
const workspaceName = historyAlias.max(63).lowercase()
const events = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'Stop', 'SessionEnd',
]

// The caller supplies a trusted, shell-safe command.
export function nativeHooks(source: 'codex' | 'claude' | 'agy', command: string): Record<string, unknown> {
  const handler = { type: 'command', command, timeout: 5 }
  if (source === 'agy') {
    const tools = { matcher: '*', hooks: [handler] }
    return {
      tb_workspace: {
        SessionStart: [handler], PreInvocation: [handler],
        PreToolUse: [tools], PostToolUse: [tools], Stop: [handler],
      },
    }
  }
  const names = [...events, source === 'claude' ? 'PostToolUseFailure' : 'Interrupt']
  return {
    hooks: Object.fromEntries(names.map(name => [
      name, [{ hooks: [name === 'SessionEnd' || name === 'Interrupt' ? { ...handler, timeout: 3 } : handler] }],
    ])),
  }
}

export function addActivityHooks(group: Command): void {
  group.command('hooks')
    .argument('<workspace>', 'Local workspace label shared by the selected projects')
    .description('Print a JSON snippet to review and merge into host settings. Does not install hooks.')
    .requiredOption('--source <host>', 'codex, claude or agy')
    .option('--project <alias>', 'Public alias for this project')
    .option('--tb <path>', 'Trusted absolute POSIX path ending in /tb, without spaces or shell syntax', 'tb')
    .option('--herdr', 'Include the local terminal hint when recording')
    .option('--context', 'Allow recording short excerpts that may contain sensitive text')
    .option('--announce', 'Declare the nearest .tbconfig at session start')
    .option('--json', 'Also report errors as JSON')
    .action((workspace, opts) => {
      // Hosts run this string in a shell. Every variable must be one literal word.
      const source = hosts.safeParse(opts.source)
      if (!source.success) {
        throw new CliError('Use --source codex, claude or agy.', 'invalid_argument')
      }
      if (!workspaceName.safeParse(workspace).success) {
        throw new CliError('Use a public .tbconfig workspace name (1–63 lowercase letters, digits, dots, hyphens or underscores, starting with a letter or digit).', 'invalid_argument')
      }
      if (!historyAlias.optional().safeParse(opts.project).success) {
        throw new CliError('Use a public project alias (1–64 ASCII letters, digits, dots, hyphens or underscores, starting with a letter or digit).', 'invalid_argument')
      }
      if (opts.tb !== 'tb' && (!/^\/(?:[a-zA-Z0-9._@+-]+\/)*tb$/.test(opts.tb) || posix.normalize(opts.tb) !== opts.tb)) {
        throw new CliError('Use tb or a trusted absolute path ending in /tb without spaces or shell syntax.', 'invalid_argument')
      }

      const args = [opts.tb, 'activity', 'record', workspace, '--history', '--source', source.data]
      if (opts.project) args.push('--project', opts.project)
      if (opts.herdr) args.push('--herdr')
      if (opts.context) args.push('--context')
      if (opts.announce) args.push('--announce')
      printJson(nativeHooks(source.data, args.join(' ')))
    })
}
