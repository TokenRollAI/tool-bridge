import { groupWork, isSensitiveWorkspaceText, type WorkChange, type WorkDecision, type WorkSnapshot } from '@tool-bridge/sdk/client'
import { taskInputs, validWorkDecision, workDecisionSchema } from '@tool-bridge/core/protocol'
import { Argument, Command } from 'commander'
import { createHmac } from 'node:crypto'
import { parseIsoTimestamp, withGlobalOpts } from '../args'
import { CliError, type Target, withClient } from '../http'
import { deviceApiTarget } from '../pairingCredentials'
import { printJson, printLine } from '../output'
import { addJournalCommands } from './journal'

function readWork(target: Target) {
  return withClient(target, client => client.tasks.work({}))
}

// Auth scope can change without changing the tracker's revision or hidden
// count. Bind the confirmation to exactly the visible set the sender saw.
function clearApproval(target: Target, snapshot: WorkSnapshot) {
  if (!target.sk || !snapshot.unavailable) return
  return createHmac('sha256', target.sk).update(JSON.stringify([
    'tb.work.clear.v1', target.baseUrl, snapshot.revision, snapshot.unavailable,
    snapshot.items.map(item => item.id).sort(),
  ])).digest('hex')
}

function summarize(snapshot: WorkSnapshot, target: Target, countsOnly: boolean, attentionOnly: boolean) {
  const { counts, goals } = groupWork(snapshot)
  const safe = (text: string) => isSensitiveWorkspaceText(text, target.sk) ? '[redacted]' : text
  return {
    scope: 'account' as const,
    observedAt: snapshot.observedAt,
    unavailable: snapshot.unavailable,
    counts,
    ...(!countsOnly && {
      revision: snapshot.revision,
      goals: goals.filter(group => !attentionOnly || group.status === 'attention').map(group => ({
        ...group,
        goal: safe(group.goal),
        items: group.items.map(item => ({ ...item, goal: safe(item.goal), to: safe(item.to) })),
      })),
    }),
  }
}

export async function workBrief(target: Target, countsOnly: boolean) {
  const snapshot = await readWork(target).catch(() => {
    throw new CliError('Cannot verify tracked work. Check tb whoami or omit --work.', 'unavailable')
  })
  const { goals, ...summary } = summarize(snapshot, target, countsOnly, true)
  return {
    ...summary,
    // The SDK ranks items within a goal. Give each goal one place in the brief.
    ...(goals && { attention: goals.map(({ items, mixed }) => ({ ...items[0]!, mixed })) }),
  }
}

export function showWorkCounts(summary: Pick<ReturnType<typeof summarize>, 'counts' | 'unavailable' | 'revision'>) {
  const { total, attention, active, accepted, closed } = summary.counts
  printLine('Tracked goals across this login' + (summary.revision === undefined ? '' : ' · revision ' + summary.revision))
  if (summary.unavailable) printLine('Incomplete. Showing visible work only · unavailable tasks ' + summary.unavailable)
  printLine('Goals ' + total + ' · attention ' + attention + ' · active ' + active + ' · accepted ' + accepted + ' · closed ' + closed)
}

function output(summary: ReturnType<typeof summarize>, json: boolean, approval?: string) {
  if (json) return printJson({ ...summary, ...(approval && { clearApproval: approval }) })
  showWorkCounts(summary)
  if (approval) {
    printLine('To permanently forget all ' + summary.unavailable + ' unavailable follow-ups after review:')
    printLine('  tb work clear-unavailable --if-revision ' + summary.revision + ' --confirm ' + approval)
  }
  for (const group of summary.goals ?? []) {
    printLine(group.goal + ' · ' + group.status + (group.mixed ? ' · mixed decisions' : ''))
    for (const item of group.items) {
      printLine('  ' + item.reason + ' · ' + item.state + ' · ' + item.to
        + (item.followAt ? ' · follow ' + item.followAt : '') + ' · tb task get ' + item.id)
    }
  }
}

function revision(value?: string) {
  if (value === undefined) return
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new CliError('--if-revision must be a nonnegative integer.', 'invalid_argument')
  }
  return Number(value)
}

type Edit = Omit<Extract<WorkChange, { action: 'track' }>, 'revision'>
  | Omit<Extract<WorkChange, { action: 'untrack' }>, 'revision'>
  | { action: 'review', decision: WorkDecision, id: string }
  | { action: 'clearUnavailable', approval: string }

async function change(target: Target, edit: Edit, opts: { ifRevision?: string, json: boolean }) {
  const expected = revision(opts.ifRevision)
  if (edit.action === 'track' && isSensitiveWorkspaceText(edit.goal, target.sk)) {
    throw new CliError('Do not include credentials in a goal.', 'invalid_argument')
  }
  if (edit.action === 'clearUnavailable' && (expected === undefined || !/^[a-f0-9]{64}$/.test(edit.approval))) {
    throw new CliError('Supply the revision and clearApproval from tb work ls --json.', 'invalid_argument')
  }
  if ((edit.action === 'track' || edit.action === 'untrack') && !taskInputs.organize.safeParse({ ...edit, revision: expected ?? 0 }).success) {
    throw new CliError('Use 1–24 distinct task IDs and a short goal without links or credentials when tracking.', 'invalid_argument')
  }

  const current = await readWork(target).catch((error) => {
    if (error instanceof CliError && error.outcome === 'unknown') {
      const failure = new CliError('Could not read tracked work. No change was sent.', error.code)
      failure.kind = error.kind
      failure.hint = 'Check tb work ls --json with the same login.'
      throw failure
    }
    throw error
  })
  try {
    if (expected !== undefined && expected !== current.revision) {
      throw new CliError('Tracked work has changed since the supplied revision.', 'conflict', false)
    }
    let input: WorkChange
    if (edit.action === 'clearUnavailable') {
      if (clearApproval(target, current) !== edit.approval) throw new CliError('Visibility changed or approval does not match.', 'conflict', false)
      input = { action: 'clearUnavailable', revision: current.revision, keep: current.items.map(item => item.id) }
    } else if (edit.action === 'review') {
      const item = current.items.find(item => item.id === edit.id)
      if (!item) throw new CliError('Task is not visible in tracked work.', 'not_found')
      if (!validWorkDecision({ state: item.state, decision: edit.decision })) {
        throw new CliError('This decision is invalid for a ' + item.state + ' task. Check tb task get ' + item.id + '.', 'invalid_argument')
      }
      input = { ...edit, revision: current.revision, state: item.state, updatedAt: item.updatedAt }
    } else {
      input = { ...edit, revision: current.revision }
    }
    const result = await withClient(target, client => client.tasks.organize(input))
    if (opts.json) return printJson(summarize(result, target, false, false))
    if (edit.action === 'review') printLine('Decision saved · ' + edit.decision + ' · ' + edit.id)
    else if (edit.action === 'clearUnavailable') printLine('Removed ' + current.unavailable + ' unavailable follow-ups · tasks unchanged')
    else printLine((edit.action === 'track' ? 'Tracked ' : 'Untracked ') + edit.ids.length + ' · tasks unchanged')
    showWorkCounts({ counts: groupWork(result).counts, revision: result.revision, unavailable: result.unavailable })
  } catch (error) {
    if (error instanceof CliError && (error.code === 'conflict' || error.outcome === 'unknown')) {
      error.hint = 'Check tb work ls --json with the same login before another change.'
        + (edit.action === 'review' ? ' Verify the latest report with tb task get ' + edit.id + '.' : '')
    }
    throw error
  }
}

export function workCommand() {
  const group = new Command('work').description('Follow sent tasks across this login, or discover and remember PRs locally')
  const edit = (name: string) => withGlobalOpts(new Command(name))
    .option('--if-revision <n>', 'Require the revision seen in tb work ls, including 0')
  group.addCommand(withGlobalOpts(new Command('ls'))
    .description('List visible goals and the tasks you track')
    .option('--counts-only', 'Omit goals, names and identifiers')
    .option('--attention', 'Show details only for goals needing attention. Counts cover all visible goals.')
    .action(async (opts) => {
      const target = deviceApiTarget(opts)
      const view = await readWork(target)
      output(summarize(view, target, !!opts.countsOnly, !!opts.attention), opts.json,
        opts.countsOnly || opts.attention ? undefined : clearApproval(target, view))
    }))
  group.addCommand(edit('track')
    .description('Track or regroup sent tasks, preserving decisions and existing follow-up times by default')
    .argument('<goal>', 'Short personal goal, up to 80 characters')
    .argument('<ids...>', '1–24 distinct task IDs')
    .option('--follow-at <iso>', 'Follow up on pending or claimed tasks at this ISO timestamp with timezone')
    .option('--clear-follow', 'Remove an existing follow-up time')
    .action(async (goal, ids, opts) => {
      if (opts.clearFollow && opts.followAt !== undefined) {
        throw new CliError('Use --follow-at or --clear-follow, not both.', 'invalid_argument')
      }
      const followAt = opts.clearFollow ? null : opts.followAt === undefined ? undefined : parseIsoTimestamp(opts.followAt, '--follow-at')
      await change(deviceApiTarget(opts), { action: 'track', goal, ids, followAt }, opts)
    }))
  group.addCommand(edit('review')
    .description('Record a personal decision after inspecting tb task get <id>. Use open to clear it.')
    .argument('<id>', 'Tracked task ID')
    .addArgument(new Argument('<decision>', 'accepted or changes for completed reports, checked for other terminal states')
      .choices(workDecisionSchema.options))
    .action(async (id, decision, opts) => {
      const task = taskInputs.get.safeParse({ id })
      if (!task.success) throw new CliError('Expected a task UUID.', 'invalid_argument')
      await change(deviceApiTarget(opts), { action: 'review', id: task.data.id, decision }, opts)
    }))
  group.addCommand(edit('untrack')
    .description('Forget personal follow-up and decisions without cancelling tasks')
    .argument('<ids...>', '1–24 distinct tracked task IDs')
    .action(async (ids, opts) => change(deviceApiTarget(opts), { action: 'untrack', ids }, opts)))
  group.addCommand(withGlobalOpts(new Command('clear-unavailable'))
    .description('Permanently forget currently unavailable follow-ups and private decisions, leaving original tasks unchanged')
    .requiredOption('--if-revision <n>', 'Revision from tb work ls')
    .requiredOption('--confirm <fingerprint>', 'clearApproval from the complete tb work ls --json')
    .action(async opts => change(deviceApiTarget(opts), {
      action: 'clearUnavailable', approval: opts.confirm,
    }, opts)))
  addJournalCommands(group)
  return group
}
