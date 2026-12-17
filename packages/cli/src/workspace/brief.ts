import { type AgentTask, groupAgentTasks, isSensitiveWorkspaceText, parseAgentTarget } from '@tool-bridge/sdk/client'
import { realpathSync } from 'node:fs'
import { showWorkCounts, workBrief } from '../commands/work'
import { CliError, type Target, withClient } from '../http'
import { journalBrief } from '../journal/discover'
import { activityReport } from '../activity/store'
import { findManifest } from './manifest'
import { printLine } from '../output'

type Box = 'inbox' | 'sent'
type Row = Pick<AgentTask, 'id' | 'state' | 'updatedAt'> & { agent: string }
const minutes = 30

// Only fetch with explicit opt-in. A workspace name and a terminal hint
// cannot establish who owns a task, so the two scopes stay separate.
async function readBox(target: Target, box: Box, pages: number, signal: AbortSignal) {
  return withClient(target, async (client) => {
    const items: Row[] = []
    const seen = new Set<string>()
    let cursor: string | undefined
    for (let page = 0; page < pages; page++) {
      signal.throwIfAborted()
      const next = await client.tasks.list({ box, cursor, limit: 100 }, { signal })
      for (const { id, state, updatedAt, to } of next.items) {
        const agent = parseAgentTarget(to).name
        items.push({ id, state, updatedAt, agent: isSensitiveWorkspaceText(agent, target.sk) ? '[redacted]' : agent })
      }
      if (!next.cursor) return { items, more: false }
      if (seen.has(next.cursor)) throw new CliError('Unexpected cursor.', 'invalid_argument')
      seen.add(next.cursor)
      cursor = next.cursor
    }
    return { items, more: true }
  })
}

async function accountTasks(target: Target, pages: number, countsOnly: boolean) {
  const controller = new AbortController()
  const [sent, inbox] = await Promise.all([
    readBox(target, 'sent', pages, controller.signal),
    readBox(target, 'inbox', pages, controller.signal),
  ])
    .catch(() => {
      controller.abort()
      // No partial report or upstream error bodies on network or authorization failures.
      throw new CliError('Cannot verify both task lists. Check tb whoami or omit --tasks for a local brief.', 'unavailable')
    })
  const more = { inbox: inbox.more, sent: sent.more }
  const groups = groupAgentTasks({ sent: sent.items, inbox: inbox.items, more })
  return {
    scope: 'account' as const,
    more,
    counts: {
      total: groups.all.length,
      attention: groups.attention.length,
      active: groups.active.length,
      delivered: groups.delivered.length,
      unresolved: groups.unresolved.length,
    },
    ...(!countsOnly && {
      gateway: target.baseUrl,
      attention: groups.attention.map(({ task, box }) => ({ ...task, box })),
    }),
  }
}

export async function workspaceBrief(target: Target | undefined, pages: number, countsOnly: boolean, include = { tasks: !!target, work: false, journal: false }) {
  const { workspace, root } = findManifest(target?.sk)
  const { items } = activityReport(workspace, minutes * 60_000)
  const counts = { running: 0, waiting: 0, idle: 0, ended: 0, stale: 0 }
  for (const item of items) {
    counts[item.state]++
    if (item.stale) counts.stale++
  }
  return {
    version: 1,
    observedAt: new Date().toISOString(),
    local: {
      scope: 'local' as const, staleAfterMinutes: minutes, counts,
      atRoot: realpathSync(process.cwd()) === root,
      ...(!countsOnly && {
        workspace,
        attention: items.filter(item => item.stale || item.state === 'waiting'),
      }),
    },
    ...(include.journal && { journal: await journalBrief(countsOnly) }),
    ...(target && include.tasks && { tasks: await accountTasks(target, pages, countsOnly) }),
    ...(target && include.work && { work: await workBrief(target, countsOnly) }),
  }
}

export function showBrief({ local, tasks, work, journal }: Awaited<ReturnType<typeof workspaceBrief>>) {
  const { running, waiting, idle, ended, stale } = local.counts
  const limit = 8
  printLine('Local activity' + (local.workspace ? ' · ' + local.workspace : ''))
  printLine(running + waiting + idle + ended
    ? 'Running ' + running + ' (' + stale + ' silent >30m) · waiting ' + waiting + ' · idle ' + idle + ' · ended ' + ended
    : 'No observations yet. Check the workspace label and hook before inferring progress.')
  for (const item of local.attention?.slice(0, limit) ?? []) {
    printLine('  ' + (item.terminal ?? item.session.slice(0, 12)) + ' · ' + (item.stale ? 'check progress' : 'waiting') + ' · ' + item.updatedAt)
  }
  if (local.attention && local.attention.length > limit) printLine('  … ' + (local.attention.length - limit) + ' more sessions. Use --json for all loaded entries.')
  if (stale) printLine('Verify the original session and receipts before considering another attempt.')
  if (journal) {
    printLine('Local journal · ' + journal.counts.goals + ' goals · ' + journal.counts.references + ' PRs · live state unknown')
    for (const group of journal.goals?.slice(0, limit) ?? []) {
      printLine('  ' + group.goal + ' · ' + group.references.map(ref => '#' + ref.number).join(', '))
    }
    if (journal.goals && journal.goals.length > limit) printLine('  More local goals in tb work journal.')
  }
  if (work) {
    showWorkCounts(work)
    for (const item of work.attention?.slice(0, limit) ?? []) {
      printLine('  ' + item.goal + (item.mixed ? ' · mixed decisions' : '') + ' · ' + item.reason + ' · ' + item.state + ' · tb task get ' + item.id)
    }
    if (work.attention && work.attention.length > limit) printLine('  … ' + (work.attention.length - limit) + ' more goals. Use tb work ls --attention.')
  }
  if (!tasks) return
  printLine('Tasks across this login' + (tasks.gateway ? ' · ' + tasks.gateway : ''))
  const { total, attention, active, delivered } = tasks.counts
  printLine('Loaded ' + total + ' · attention ' + attention + ' · active ' + active + ' · delivered ' + delivered)
  if (tasks.counts.unresolved) printLine('May need attention after loading both lists: ' + tasks.counts.unresolved)
  if (tasks.more.sent || tasks.more.inbox) printLine('Partial results. Increase --pages or inspect tb task ls for earlier tasks.')
  for (const item of tasks.attention?.slice(0, limit) ?? []) {
    printLine('  ' + item.state + ' · ' + item.box + ' · ' + item.agent + ' · tb task get ' + item.id)
  }
  if (tasks.attention && attention > limit) printLine('  … ' + (attention - limit) + ' more tasks. Use --json for all loaded entries.')
}
