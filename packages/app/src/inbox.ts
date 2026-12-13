import type { TaskWatchInput, TaskWatchResult } from '@tool-bridge/core/protocol'
import { inboxSignal, sha256Hex, TBError } from '@tool-bridge/core'
import type { AppContext, TbAppDeps } from './deps'
import { controlsAgent, readAgent, requireLease } from './agentProfiles'
import { waitForPublication } from './events'
import { localSource } from './inboxSignals'
import { listTasks } from './agentTasks'

export async function watchInbox(c: AppContext, deps: TbAppDeps, input: TaskWatchInput): Promise<TaskWatchResult> {
  const store = c.get('store')
  const actor = c.get('ctx')
  const signal = deps.eventStreamShutdown
    ? AbortSignal.any([c.req.raw.signal, deps.eventStreamShutdown])
    : c.req.raw.signal
  const authorize = async () => {
    const user = await c.get('authenticate')()
    if (!user || user.keyId !== actor.keyId || user.owner !== actor.owner) throw TBError.unauthenticated()
    const agent = await readAgent(store, input.name)
    if (!agent || !controlsAgent(user, agent)) throw TBError.notFound()
    if (input.session) await requireLease(user, agent, input.session)
    return agent
  }
  const agent = await authorize()
  const path = inboxSignal(agent.id)
  const wait = input.after ? input.waitMs ?? 0 : 0
  const { value } = await waitForPublication(
    deps.eventRepository ?? localSource(store), path, actor.keyId, signal, wait,
    async () => {
      const page = await listTasks(store, actor, { box: 'inbox', limit: 100 }, {
        agentId: agent.id, sessionId: input.session?.sessionId, signal,
      })
      const ids = page.items.map(task => task.id)
      const more = !!page.cursor
      const cursor = await sha256Hex(JSON.stringify([path, input.session?.sessionId, ids, more]))
      // Recheck the live identity and proof after the scan, even on timeout.
      if ((await authorize()).id !== agent.id) throw TBError.notFound()
      return { ids, cursor, more }
    }, page => page.cursor !== input.after, 10_000,
  )
  return value
}
