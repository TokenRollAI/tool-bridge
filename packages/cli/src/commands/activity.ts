import { isAbsolute } from 'node:path'
import { Command } from 'commander'
import { historyAlias, historySource } from '../activity/historyTypes'
import { activityReport, recordActivity } from '../activity/store'
import { readActivity, workspaceLabel } from '../activity/input'
import { clearHistory } from '../activity/historyStore'
import { printJson, printLine, table } from '../output'
import { addActivityQueries } from './activityQueries'
import { addActivityHooks } from './activityHooks'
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

async function respond(event: Awaited<ReturnType<typeof readActivity>>, announce: boolean) {
  let response: object | undefined = event.agyReply
  if (announce && event.details?.kind === 'SessionStart') {
    const cwd = event.startDir
    if (cwd === undefined || (cwd && isAbsolute(cwd) && !/[\p{C}]/u.test(cwd))) {
      const { announcement } = await import('../activity/announce')
      response = announcement(event.details.source, cwd) ?? response
    }
  }
  if (response) printJson(response)
}

export function activityCommand(): Command {
  const group = new Command('activity')
    .description('Optional offline hook observations. Use the same workspace label for record and report.')
  group.command('announce')
    .requiredOption('--source <host>', 'codex, claude, agy, pi or generic')
    .description('Read a SessionStart hook and declare the nearest .tbconfig without recording activity')
    .action(async (opts) => {
      const source = historySource.safeParse(opts.source)
      if (!source.success || process.stdin.isTTY) throw new CliError('Pipe a supported SessionStart hook to stdin.', 'invalid_argument')
      const event = await readActivity(process.stdin, { source: source.data, announce: true })
      if (event.details?.kind !== 'SessionStart') throw new CliError('Expected SessionStart.', 'invalid_argument')
      await respond(event, true)
    })
  group.command('record')
    .argument('<workspace>', 'Workspace name from .tbconfig, independent of login and current directory')
    .option('--herdr', 'Include a valid local HC_TERMINAL_ID as a follow-up hint')
    .option('--history', 'Also retain a bounded local history for this workspace')
    .option('--source <host>', 'With --history, namespace by codex, claude, agy, pi or generic')
    .option('--project <alias>', 'With --history, separate projects sharing one workspace label')
    .option('--context', 'With --history, allow private text excerpts and file names on disk')
    .option('--announce', 'On SessionStart, also declare the nearest .tbconfig to this host')
    .description('Read one hook from stdin (64 KiB maximum). Silent except for requested declarations and native agy replies.')
    .addHelpText('after', `
Hook input: {"hook_event_name":"PreToolUse","session_id":"abc","tool_name":"Bash"}
Antigravity (--history --source agy): {"hookEventName":"PreInvocation","conversationId":"abc"}
PreInvocation marks running. An agy Stop with fullyIdle=false keeps the session running.
Generic input: {"session":"abc","state":"running"} (running, waiting, idle or ended)
UserPromptSubmit, PreToolUse and PostToolUse mark running. PermissionRequest marks waiting.
Stop marks idle. SessionEnd marks ended. Configure only the events you want to record.
By default only hashes, state and local receipt time are saved. Keeps the latest 512 sessions across all workspaces.
Add --history for event types and tool names. Use activity sessions and history to review them.
--context can store private excerpts in plain text. Only use it for trusted sources.`)
    .action(async (workspace, opts) => {
      if (!opts.history && (opts.source !== undefined || opts.project !== undefined || opts.context || opts.announce)) {
        throw new CliError('Use --history to select a source, project or context.', 'invalid_argument')
      }
      const source = historySource.safeParse(opts.source ?? 'generic')
      const project = historyAlias.optional().safeParse(opts.project)
      if (!source.success || !project.success) {
        throw new CliError('Choose a known source and a short public project alias.', 'invalid_argument')
      }
      if (process.stdin.isTTY) throw new CliError('Pipe one JSON event to stdin.', 'invalid_argument')
      const label = workspaceLabel(workspace)
      const event = await readActivity(process.stdin, opts.history
        ? { source: source.data, project: project.data, context: opts.context, announce: opts.announce }
        : undefined)
      await recordActivity(label, event, opts.herdr, event.details)
      await respond(event, !!opts.announce)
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
  addActivityQueries(group)
  addActivityHooks(group)
  group.command('clear')
    .argument('<workspace>', 'Local label to clear across all its projects and hosts')
    .description('Delete this label’s history including excerpts. Retains the latest status snapshot and configured hooks.')
    .option('--yes', 'Confirm deletion of this label’s entire local history')
    .option('--json', 'Output parseable JSON')
    .action(async (workspace, opts) => {
      if (!opts.yes) {
        throw new CliError('Review activity sessions first. Use --yes to delete the full history for this label.', 'invalid_argument')
      }
      const removed = await clearHistory(workspaceLabel(workspace))
      if (opts.json) return printJson({ removed })
      printLine(`Removed ${removed} history entries. Latest statuses and hook settings were retained.`)
    })
  return group
}
