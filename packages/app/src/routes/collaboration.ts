import { agentInputs, agentResults, taskInputs, taskResults } from '@tool-bridge/core/protocol'
import { type CallContext, type StateStore, TBError } from '@tool-bridge/core'
import type { AppContext, TbAppDeps, TbHono } from '../deps'
import { createTask, getTask, listTasks, reviewTask, transitionTask } from '../agentTasks'
import { listAgents, registerAgent, updateSession } from '../agentProfiles'
import { resolveStoreRequestOrigin } from '../store'
import { mailboxJsonObject } from './deviceMailbox'
import { workSnapshot } from '../workTracking'
import { runHandler } from '../responses'
import { watchInbox } from '../inbox'

export function registerCollaboration(app: TbHono, deps: TbAppDeps) {
  function post<T>(
    path: string,
    input: { safeParse(value: unknown): { data: T, success: true } | { success: false } },
    output: { parse(value: unknown): object },
    handler: (store: StateStore, ctx: CallContext, args: T, c: AppContext) => Promise<unknown>,
  ) {
    app.post(path, c => runHandler(async () => {
      c.header('Cache-Control', 'no-store')
      const origin = new URL(resolveStoreRequestOrigin(c.req.url, deps.canonicalOrigin))
      if (origin.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) {
        throw new TBError('permission_denied', 'Collaboration requires an HTTPS gateway')
      }
      if (new URL(c.req.url).search || c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        throw new TBError('invalid_argument', 'Send a JSON object without query parameters')
      }
      const parsed = input.safeParse(await mailboxJsonObject(c, { maxBytes: 64 * 1024 }))
      if (!parsed.success) throw new TBError('invalid_argument', 'Invalid collaboration request')
      const result = await handler(c.get('store'), c.get('ctx'), parsed.data, c)
      return c.json(output.parse(result))
    }))
  }
  post('/~agents/register', agentInputs.register, agentResults.register, registerAgent)
  post('/~agents/list', agentInputs.list, agentResults.list, (store, ctx, input) => listAgents(store, ctx, input))
  post('/~agents/open', agentInputs.open, agentResults.open, (store, ctx, { name }) => updateSession(store, ctx, name, undefined))
  post('/~agents/heartbeat', agentInputs.heartbeat, agentResults.heartbeat, (store, ctx, proof) => updateSession(store, ctx, proof.name, proof))
  post('/~agents/close', agentInputs.close, agentResults.close, (store, ctx, proof) => updateSession(store, ctx, proof.name, proof, true))
  post('/~tasks/create', taskInputs.create, taskResults.create, (_store, ctx, input) => createTask(deps, ctx, input))
  post('/~tasks/work', taskInputs.work, taskResults.work, (_store, _ctx, _input, c) => workSnapshot(c))
  post('/~tasks/organize', taskInputs.organize, taskResults.organize, (_store, _ctx, input, c) => workSnapshot(c, input))
  post('/~tasks/review', taskInputs.review, taskResults.review, (_store, _ctx, input, c) => reviewTask(c, deps, input))
  post('/~tasks/get', taskInputs.get, taskResults.get, (store, ctx, { id }) => getTask(store, ctx, id))
  post('/~tasks/list', taskInputs.list, taskResults.list, (store, ctx, input) => listTasks(store, ctx, input))
  post('/~tasks/watch', taskInputs.watch, taskResults.watch, (_store, _ctx, input, c) => watchInbox(c, deps, input))
  post('/~tasks/cancel', taskInputs.cancel, taskResults.cancel, (_store, ctx, { id }) => transitionTask(deps, ctx, id, { action: 'cancel' }))
  post('/~tasks/claim', taskInputs.claim, taskResults.claim, (_store, ctx, { id, session }) => transitionTask(deps, ctx, id, { action: 'claim', session }))
  post('/~tasks/complete', taskInputs.complete, taskResults.complete, (_store, ctx, { id, ...input }) =>
    transitionTask(deps, ctx, id, { action: 'complete', ...input }))
  post('/~tasks/decline', taskInputs.decline, taskResults.decline, (_store, ctx, { id, ...input }) =>
    transitionTask(deps, ctx, id, { action: 'decline', ...input }))
}
