import type { Command } from 'commander'
import type { z } from 'zod/v4'
import { activityState, historyKind, historySource } from '../activity/historyTypes'
import { printJson, printLine, table } from '../output'
import { history, sessions } from '../activity/query'
import { CliError } from '../cliError'

function common(group: Command, name: string) {
  return group.command(name)
    .argument('<workspace>', 'Same local label used by record --history')
    .option('--project <alias>', 'Filter by exact project alias')
    .option('--source <host>', 'Filter by codex, claude, pi, agy or generic')
    .option('--since <duration>', 'Only count and show activity received within this window (e.g. 24h)')
    .option('--limit <n>', 'Show the newest 1–200 matches (default 50). Totals cover all matches')
    .option('--offset <n>', 'Skip this many matches, newest first. New events may shift pages')
    .option('--counts-only', 'Show totals without details. Omit --limit and --offset')
    .option('--json', 'Output parseable JSON with full session hashes')
}

function filter<T>(schema: z.ZodType<T>, value: string | undefined, flag: string) {
  if (value === undefined) return
  const result = schema.safeParse(value)
  if (!result.success) throw new CliError(`Invalid ${flag} filter.`, 'invalid_argument')
  return result.data
}

function integer(value?: string) {
  if (value === undefined) return
  // Reject JS numeric syntax before applying the shared schema's bounds.
  return /^(0|[1-9]\d*)$/.test(value) ? Number(value) : NaN
}

function queryOptions(opts: ReturnType<ReturnType<typeof common>['opts']>) {
  return {
    project: opts.project, source: filter(historySource, opts.source, '--source'), since: opts.since,
    countsOnly: opts.countsOnly, limit: integer(opts.limit), offset: integer(opts.offset),
  }
}

function age(ms: number) {
  if (ms < 60000) return Math.floor(ms / 1000) + 's'
  if (ms < 3600000) return Math.floor(ms / 60000) + 'm'
  if (ms < 86400000) return Math.floor(ms / 3600000) + 'h'
  return Math.floor(ms / 86400000) + 'd'
}

type Report = ReturnType<typeof sessions> | ReturnType<typeof history>

function totals(report: Report) {
  const { counts, coverage, hasMore } = report
  const { running, waiting, idle, ended } = counts.byState
  const scope = coverage.since ? `Last ${coverage.since}` : coverage.olderThan ? `Last seen > ${coverage.olderThan} ago` : 'Retained'
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
  const states = `${running} running, ${waiting} waiting, ${idle} idle, ${ended} ended`
  printLine(`${scope} · ${count(counts.sessions, 'session')} (${states}) · ${count(counts.events, 'event')} · ${count(counts.toolFailures, 'tool failure')}`)
  if (hasMore) printLine(`More matches. Continue with --offset ${report.nextOffset}. New events may shift pages.`)
  else if (report.offset && !report.items.length) printLine('No matches at this offset.')
  if (coverage.truncated) printLine('Earlier history was discarded. Totals cover retained observations only.')
}

function detail(row: Report['items'][number]) {
  return [row.kind, row.tool, row.terminal].filter(Boolean).join(' ')
}

export function addActivityQueries(group: Command): void {
  common(group, 'sessions')
    .description('Last observed state per session. Silence alone does not establish progress or a stall.')
    .option('--state <state>', 'Filter the latest state (running, waiting, idle or ended)')
    .option('--older-than <duration>', 'Last observation strictly older than e.g. 3d. Omit --since')
    .addHelpText('after', '\nAGE is time since the latest event. WAIT SINCE includes consecutive waiting observations before --since.\nUse history <workspace> --session <hash> to inspect events.')
    .action((workspace, opts) => {
      const report = sessions(workspace, {
        ...queryOptions(opts), state: filter(activityState, opts.state, '--state'), olderThan: opts.olderThan,
      })
      if (opts.json) return printJson(report)
      totals(report)
      const showWait = report.items.some(row => row.state === 'waiting')
      if (report.items.length) printLine(table(
        ['SESSION', 'SOURCE', 'PROJECT', 'STATE', 'AGE', 'LAST SEEN', ...(showWait ? ['WAIT SINCE'] : []), 'EVENTS', 'FAILS', 'LATEST'],
        report.items.map(row => [
          row.session.slice(0, 12), row.source, row.project ?? '—', row.state, age(row.ageMs), row.updatedAt,
          ...(showWait ? [row.state === 'waiting' ? row.stateSince : '—'] : []),
          String(row.eventCount), String(row.toolFailures), detail(row),
        ]),
      ))
    })

  common(group, 'history')
    .description('Local hook events, newest first. State totals count the latest observation per session.')
    .option('--kind <event>', `Match an event type (${historyKind.options.join(', ')})`)
    .option('--session <hash>', 'Full session hash or unique prefix of at least 12 characters')
    .option('--context', 'Include stored private file names and excerpts for one --session. Omit --counts-only')
    .action((workspace, opts) => {
      const report = history(workspace, {
        ...queryOptions(opts), kind: filter(historyKind, opts.kind, '--kind'), session: opts.session, context: opts.context,
      })
      if (opts.json) return printJson(report)
      totals(report)
      if (report.items.length) printLine(table(
        ['RECEIVED', 'SESSION', 'SOURCE', 'PROJECT', 'STATE', 'EVENT', ...(opts.context ? ['CONTEXT'] : [])],
        report.items.map(row => [
          row.updatedAt, row.session.slice(0, 12), row.source, row.project ?? '—', row.state, detail(row),
          ...(opts.context ? [[row.file, row.excerpt].filter(Boolean).join(' ')] : []),
        ]),
      ))
    })
}
