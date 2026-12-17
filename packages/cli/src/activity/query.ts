import { z } from 'zod/v4'
import { activityState, historyAlias, type HistoryEvent, historyKind, historySource } from './historyTypes'
import { readHistory } from './historyStore'
import { workspaceLabel } from './input'
import { CliError } from '../cliError'

const units = { s: 1000, m: 60000, h: 3600000, d: 86400000 }
function milliseconds(value: string) {
  return Number(value.slice(0, -1)) * units[value.slice(-1) as keyof typeof units]
}
const duration = z.string().regex(/^[1-9]\d*[smhd]$/).refine(value => Number.isSafeInteger(milliseconds(value)))
const common = {
  countsOnly: z.boolean().optional().describe('Totals only. Omit limit, offset and context.'),
  limit: z.int().min(1).max(200).optional().describe('Page size, default 50. Counts cover all matches.'),
  offset: z.int().nonnegative().optional().describe('Skip this many matches, newest first. New events may shift pages.'),
  since: duration.optional().describe('Count only events received in this window, e.g. 24h. Session state uses retained observations.'),
  project: historyAlias.optional(),
  source: historySource.optional(),
}

function validPage(opts: { countsOnly?: boolean, limit?: number, offset?: number }) {
  return !opts.countsOnly || (opts.limit === undefined && opts.offset === undefined)
}
const pageMessage = 'Omit --limit and --offset with --counts-only.'

export const sessionOptionsSchema = z.strictObject({
  ...common,
  state: activityState.optional(),
  olderThan: duration.optional().describe('Last receipt strictly older than this duration, e.g. 3d. Omit since.'),
}).refine(validPage, pageMessage)
  .refine(opts => !opts.olderThan || !opts.since, 'Choose either --since or --older-than.')

export const historyOptionsSchema = z.strictObject({
  ...common,
  kind: historyKind.optional(),
  session: z.string().regex(/^[a-f0-9]{12,64}$/).optional().describe('Full hash or unique prefix across all retained sessions.'),
  context: z.boolean().optional().describe('Include stored private excerpts and file names for one session only.'),
}).refine(validPage, pageMessage)
  .refine(opts => !opts.context || (opts.session && !opts.countsOnly), '--context requires --session and cannot be combined with --counts-only.')

export type SessionOptions = z.infer<typeof sessionOptionsSchema>
export type HistoryOptions = z.infer<typeof historyOptionsSchema>

function parse<T>(schema: z.ZodType<T>, options: unknown) {
  const result = schema.safeParse(options)
  if (result.success) return result.data
  const issue = result.error.issues[0]!
  const key = issue.path[0]
  // Never echo rejected values or unknown keys.
  let message = 'Invalid activity query options.'
  if (key === 'since' || key === 'olderThan') message = 'Use a positive duration such as 45s, 30m, 24h or 3d.'
  else if (key === 'limit') message = 'Use an integer --limit from 1 to 200.'
  else if (key === 'offset') message = 'Use a non-negative integer --offset.'
  else if (key === 'session') message = 'Use a session hash or unique prefix of 12 to 64 lowercase hex characters.'
  else if (issue.code === 'custom' && !issue.path.length) message = issue.message
  else if (key) message = `Invalid activity filter (${String(key)}).`
  throw new CliError(message, 'invalid_argument')
}

function observation({ session, source, project, state, kind, tool, terminal, updatedAt }: HistoryEvent) {
  return { session, source, project, state, kind, tool, terminal, updatedAt }
}

function query(label: string, opts: SessionOptions & HistoryOptions) {
  const { events, truncated } = readHistory(workspaceLabel(label))
  const now = Date.now()
  const since = opts.since ? now - milliseconds(opts.since) : undefined
  const olderThan = opts.olderThan ? now - milliseconds(opts.olderThan) : undefined
  const bySession = new Map<string, HistoryEvent[]>()
  // Resolve before filtering. A time window or project must never disambiguate
  // an otherwise ambiguous request for private context.
  for (const event of events) {
    if (opts.session && !event.session.startsWith(opts.session)) continue
    const rows = bySession.get(event.session)
    if (rows) rows.push(event)
    else bySession.set(event.session, [event])
  }
  if (opts.session && bySession.size > 1) {
    throw new CliError('Ambiguous session prefix. Use --json to find the full hash.', 'invalid_argument')
  }

  const counts = { sessions: 0, events: 0, toolFailures: 0, byState: { running: 0, waiting: 0, idle: 0, ended: 0 } }
  const summaries = []
  const matched = new Set<HistoryEvent>()
  for (const rows of bySession.values()) {
    const latest = rows[0]!
    if ((opts.source && latest.source !== opts.source) || (opts.project && latest.project !== opts.project)
      || (opts.state && latest.state !== opts.state) || (olderThan !== undefined && Date.parse(latest.updatedAt) >= olderThan)) continue

    // State is a run of consecutive observations in receipt order. Repeated
    // permission prompts do not restart it. A prior run cannot extend it.
    let stateSince = latest.updatedAt
    let sameState = true
    let eventCount = 0
    let toolFailures = 0
    for (const row of rows) {
      if (row.state !== latest.state) sameState = false
      if (sameState) stateSince = row.updatedAt
      if (since !== undefined && Date.parse(row.updatedAt) < since) continue
      if (opts.kind && row.kind !== opts.kind) continue
      matched.add(row)
      eventCount++
      if (row.kind === 'PostToolUseFailure') toolFailures++
    }
    if (!eventCount) continue
    counts.sessions++
    counts.events += eventCount
    counts.toolFailures += toolFailures
    counts.byState[latest.state]++
    summaries.push({
      ...observation(latest), stateSince, ageMs: Math.max(0, now - Date.parse(latest.updatedAt)), eventCount, toolFailures,
    })
  }
  const matchingEvents = events.filter(event => matched.has(event))
  const coverage = {
    asOf: new Date(now).toISOString(), truncated, since: opts.since, olderThan: opts.olderThan,
    ...(!opts.countsOnly && matchingEvents.length && {
      oldestAt: matchingEvents.at(-1)!.updatedAt, newestAt: matchingEvents[0]!.updatedAt,
    }),
  }
  function result<T>(rows: T[]) {
    const offset = opts.offset ?? 0
    const end = offset + (opts.limit ?? 50)
    const hasMore = !opts.countsOnly && end < rows.length
    return {
      items: opts.countsOnly ? [] : rows.slice(offset, end), counts, coverage, hasMore,
      ...(!opts.countsOnly && { offset }), ...(hasMore && { nextOffset: end }),
    }
  }
  return { summaries, matchingEvents, result }
}

export function sessions(label: string, options: SessionOptions = {}) {
  const { summaries, result } = query(label, parse(sessionOptionsSchema, options))
  return result(summaries)
}

export function history(label: string, options: HistoryOptions = {}) {
  const opts = parse(historyOptionsSchema, options)
  const { matchingEvents, result } = query(label, opts)
  const page = result(matchingEvents)
  return {
    ...page,
    items: page.items.map(row => ({
      ...observation(row), ...(opts.context && { file: row.file, excerpt: row.excerpt }),
    })),
  }
}
