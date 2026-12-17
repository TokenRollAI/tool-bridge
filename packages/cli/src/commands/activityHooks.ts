import type { Command } from 'commander'
import { posix } from 'node:path'
import { historyAlias, historySource } from '../activity/historyTypes'
import { CliError } from '../cliError'
import { printJson } from '../output'

const hosts = historySource.extract(['codex', 'claude'])
const workspaceName = historyAlias.max(63).lowercase()
const events = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'Stop', 'SessionEnd',
]

export function addActivityHooks(group: Command): void {
  group.command('hooks')
    .argument('<workspace>', 'Local workspace label shared by the selected projects')
    .description('Print a JSON snippet to review and merge into host settings. Does not install hooks.')
    .requiredOption('--source <host>', 'codex or claude')
    .option('--project <alias>', 'Public alias for this project')
    .option('--tb <path>', 'Trusted absolute POSIX path ending in /tb, without spaces or shell syntax', 'tb')
    .option('--herdr', 'Include the local terminal hint when recording')
    .option('--context', 'Allow recording short excerpts that may contain sensitive text')
    .option('--json', 'Also report errors as JSON')
    .action((workspace, opts) => {
      // Hosts run this string in a shell. Every variable must be one literal word.
      if (!hosts.safeParse(opts.source).success) {
        throw new CliError('Use --source codex or claude.', 'invalid_argument')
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

      const args = [opts.tb, 'activity', 'record', workspace, '--history', '--source', opts.source]
      if (opts.project) args.push('--project', opts.project)
      if (opts.herdr) args.push('--herdr')
      if (opts.context) args.push('--context')
      const command = args.join(' ')
      const names = [...events, opts.source === 'claude' ? 'PostToolUseFailure' : 'Interrupt']
      const hooks = Object.fromEntries(names.map(name => [
        name, [{ hooks: [{ type: 'command', command, timeout: name === 'SessionEnd' || name === 'Interrupt' ? 3 : 5 }] }],
      ]))
      printJson({ hooks })
    })
}
