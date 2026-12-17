import { type AgentTask, parseAgentTarget } from '@tool-bridge/sdk/client'
import { failureCode, safeLabel, snapshot, tally } from './factsCommon'
import { CliError, type Target, withClient } from '../http'

type Box = 'inbox' | 'sent'

// Only fetch with explicit opt-in. A workspace name and a terminal hint
// cannot establish who owns a task, so the two scopes stay separate.
export async function readTaskBox(target: Target, box: Box, pages: number, accept: (task: AgentTask) => void, signal?: AbortSignal) {
  return withClient(target, async (client) => {
    const seen = new Set<string>()
    let cursor: string | undefined
    for (let page = 0; page < pages; page++) {
      signal?.throwIfAborted()
      const next = await client.tasks.list({ box, cursor, limit: 100 }, { signal })
      for (const task of next.items) accept(task)
      if (!next.cursor) return { more: false }
      if (seen.has(next.cursor)) throw new CliError('Unexpected cursor.', 'invalid_argument')
      seen.add(next.cursor)
      cursor = next.cursor
    }
    return { more: true }
  })
}

export async function taskFacts(target: Target, pages: number, countsOnly: boolean) {
  function project({ id, to, state, createdAt, updatedAt, expiresAt }: AgentTask) {
    return { id, agent: safeLabel(parseAgentTarget(to).name, target.sk), state, createdAt, updatedAt, expiresAt }
  }
  async function load(box: Box) {
    const items: ReturnType<typeof project>[] = []
    try {
      const { more } = await readTaskBox(target, box, pages, task => items.push(project(task)))
      return { items, coverage: { complete: !more, more } }
    } catch (error) {
      // Preserve earlier pages only on interrupted transport. A rejected
      // request may mean access has changed since the first page.
      const interrupted = error instanceof CliError && (error.kind === 'network' || error.kind === 'timeout')
      return { items: interrupted ? items : [], coverage: { complete: false, error: failureCode(error) } }
    }
  }
  const [sent, inbox] = await Promise.all([load('sent'), load('inbox')])
  const boxes = { sent: sent.coverage, inbox: inbox.coverage }
  // Reads need not be simultaneous. Even with the same updatedAt a lease
  // may have expired between them. Coalesce identical observations only.
  const rows = new Map<string, ReturnType<typeof project> & { boxes: Box[] }>()
  for (const [box, page] of [['sent', sent], ['inbox', inbox]] as const) {
    for (const item of page.items) {
      const key = JSON.stringify(item)
      const row = rows.get(key) ?? { ...item, boxes: [] as Box[] }
      if (!row.boxes.includes(box)) row.boxes.push(box)
      rows.set(key, row)
    }
  }
  const items = Array.from(rows.values())
  const result = snapshot(items, countsOnly, boxes.sent.complete && boxes.inbox.complete)
  return {
    ...result, scope: 'account', coverage: { ...result.coverage, boxes },
    counts: {
      total: new Set(items.map(item => item.id)).size, observations: items.length,
      byState: tally(items.map(item => item.state)),
    },
  }
}

export async function workFacts(target: Target, countsOnly: boolean) {
  const work = await withClient(target, client => client.tasks.work({}))
  const items = work.items.map(({ id, to, goal, state, updatedAt, decision, decidedAt, followAt }) => ({
    id, agent: safeLabel(parseAgentTarget(to).name, target.sk), state, updatedAt,
    goal: safeLabel(goal, target.sk), decision, ...(decidedAt && { decidedAt }), ...(followAt && { followAt }),
  }))
  return {
    ...snapshot(items, countsOnly, work.unavailable === 0), scope: 'account',
    counts: { total: items.length, byState: tally(items.map(item => item.state)), byDecision: tally(items.map(item => item.decision)) },
    observedAt: work.observedAt, unavailable: work.unavailable, ...(!countsOnly && { revision: work.revision }),
  }
}
