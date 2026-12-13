import type { TaskWatchInput, TaskWatchResult } from '@tool-bridge/core/protocol'
import { inboxSignal, sha256Hex, TBError } from '@tool-bridge/core'
import type { AppContext, TbAppDeps } from './deps'
import { controlsAgent, readAgent, requireLease } from './agentProfiles'
import { waitForPublication } from './events'
import { localSource } from './inboxSignals'
import { listTasks } from './agentTasks'

const snapshotLimit = 100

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
  const targets = ['agent://' + agent.name]
  if (input.session) targets.push('session://' + agent.name + '/' + input.session.sessionId)
  const snapshot = async () => {
    if (store.listPendingTaskIds) {
      const ids = await store.listPendingTaskIds({
        recipientKeyId: agent.keyId, recipientId: agent.id, targets,
        now: new Date().toISOString(), limit: snapshotLimit + 1,
      })
      return { ids: ids.slice(0, snapshotLimit), more: ids.length > snapshotLimit }
    }
    // Hosts implementing the original StateStore contract still see their inbox.
    const page = await listTasks(store, actor, { box: 'inbox', limit: snapshotLimit }, {
      agentId: agent.id, sessionId: input.session?.sessionId, signal,
    })
    return { ids: page.items.map(task => task.id), more: !!page.cursor }
  }
  const { value } = await waitForPublication(
    deps.eventRepository ?? localSource(store), path, actor.keyId, signal, wait,
    async () => {
      const { ids, more } = await snapshot()
      const cursor = await sha256Hex(JSON.stringify([path, input.session?.sessionId, ids, more]))
      // Recheck the live identity and proof after the scan, even on timeout.
      if ((await authorize()).id !== agent.id) throw TBError.notFound()
      return { ids, cursor, more }
    }, page => page.cursor !== input.after, 10_000,
  )
  return value
}
