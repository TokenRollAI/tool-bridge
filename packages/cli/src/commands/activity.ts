import { Command } from 'commander'
import { activityReport, recordActivity } from '../activity/store'
import { readActivity, workspaceLabel } from '../activity/input'
import { printJson, printLine, table } from '../output'
import { CliError } from '../cliError'

function staleDuration(value: string) {
  const units = { s: 1000, m: 60000, h: 3600000, d: 86400000 }
  const match = /^([1-9]\d*)([smhd])$/.exec(value)
  if (match) {
    const ms = Number(match[1]) * units[match[2] as keyof typeof units]
    if (Number.isSafeInteger(ms)) return ms
  }
  throw new CliError('Use a positive --stale-after duration such as 30m, 45s, 2h or 1d.', 'invalid_argument')
}

export function activityCommand(): Command {
  const group = new Command('activity')
    .description('Optional offline hook observations. Use the same workspace label for record and report.')
  group.command('record')
    .argument('<workspace>', 'Workspace name from .tbconfig, independent of login and current directory')
    .option('--herdr', 'Include a valid local HC_TERMINAL_ID as a follow-up hint')
    .description('Read one hook from stdin (64 KiB maximum). Silent on success.')
    .addHelpText('after', `
Hook input: {"hook_event_name":"PreToolUse","session_id":"abc","tool_name":"Bash"}
Generic input: {"session":"abc","state":"running"} (running, waiting, idle or ended)
UserPromptSubmit, PreToolUse and PostToolUse mark running. PermissionRequest marks waiting.
Stop marks idle. SessionEnd marks ended. Configure only the events you want to record.
By default only hashes, state and local receipt time are saved. Keeps the latest 512 sessions across all workspaces.`)
    .action(async (workspace, opts) => {
      if (process.stdin.isTTY) throw new CliError('Pipe one JSON event to stdin.', 'invalid_argument')
      await recordActivity(workspaceLabel(workspace), await readActivity(process.stdin), opts.herdr)
    })
  group.command('report')
    .argument('<workspace>', 'Same local label used by record')
    .description('Show latest observations. Stale means no recent running update. No diagnosis or automatic reassignment.')
    .option('--stale-after <duration>', 'Running inactivity threshold (s, m, h or d)', '30m')
    .option('--json', 'Output parseable JSON')
    .action((workspace, opts) => {
      const report = activityReport(workspaceLabel(workspace), staleDuration(opts.staleAfter))
      if (opts.json) return printJson(report)
      if (!report.items.length) return printLine('No local activity recorded.')
      printLine(table(['SESSION', 'TERMINAL', 'STATE', 'UPDATED', 'STALE'], report.items.map(item =>
        [item.session.slice(0, 12), item.terminal ?? '—', item.state, item.updatedAt, item.stale ? 'yes' : 'no'])))
    })
  return group
}
