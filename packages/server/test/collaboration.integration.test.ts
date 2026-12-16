import { agentResults, type SessionProof, taskResults } from '@tool-bridge/core/protocol'
import { inboxSignal, SKRegistryStore, TASK_PREFIX } from '@tool-bridge/core'
import { mkdtemp, rm } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PgEventRepository } from '../src/pgEventRepository'
import { createTbServer, type TbServer } from '../src'
import { testServerConfig } from './helpers/server'

it('serializes delivery, competing claims and cancellation across PostgreSQL replicas', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-bridge-'))
  const servers: TbServer[] = []
  async function replica(replicaId: string) {
    const server = createTbServer(await testServerConfig({
      dataDir, replicaId, redisUrl: process.env.TB_TEST_REDIS_URL,
    }))
    servers.push(server)
    const { port } = await server.start()
    return (sk: string, path: string, input: object) => fetch('http://127.0.0.1:' + port + '/~' + path, {
      method: 'POST', headers: { 'content-type': 'application/json', 'authorization': 'Bearer ' + sk },
      body: JSON.stringify(input),
    })
  }
  try {
    const a = await replica('agent-a')
    const b = await replica('agent-b')
    const store = servers[0]!.state
    const keys = new SKRegistryStore(store)
    const now = new Date().toISOString()
    const pattern = 'system/agent/reviewer'
    const { secret: sender } = await keys.write({ owner: 'user:dev', scopes: [{ pattern, actions: ['read', 'call'] }] }, now)
    const { secret: agent } = await keys.write({ owner: 'agent:reviewer', scopes: [{ pattern, actions: ['register'] }] }, now)
    const name = 'reviewer'
    expect((await a(agent, 'agents/register', { name })).status).toBe(200)
    async function open(post: typeof a): Promise<SessionProof> {
      const { sessionId, token } = agentResults.open.parse(await (await post(agent, 'agents/open', { name })).json())
      return { name, sessionId, token }
    }
    const left = await open(a)
    const right = await open(b)
    const input = { requestId: crypto.randomUUID(), to: 'agent://reviewer', instruction: '核对价格' }
    const sent = await Promise.all([a, b].map(async (post) => {
      const response = await post(sender, 'tasks/create', input)
      const result = await response.json()
      expect(response.status, JSON.stringify(result)).toBe(200)
      return taskResults.create.parse(result)
    }))
    expect(sent[0]).toEqual(sent[1])
    expect((await store.list(TASK_PREFIX)).items).toHaveLength(1)
    const id = sent[0]!.id
    const inbox = await b(agent, 'tasks/list', { box: 'inbox' })
    expect(await inbox.json()).toEqual({ items: [sent[0]] })
    const claims = await Promise.all([
      a(agent, 'tasks/claim', { id, session: left }), b(agent, 'tasks/claim', { id, session: right }),
    ])
    expect(claims.map(c => c.status).sort()).toEqual([200, 409])
    const session = claims[0].ok ? left : right
    const other = claims[0].ok ? right : left
    const report = '已核对'
    expect((await a(agent, 'tasks/complete', { id, session: other, report })).status).toBe(409)
    expect((await b(agent, 'tasks/complete', { id, session, report })).status).toBe(200)
    expect(await (await a(sender, 'tasks/get', { id })).json()).toMatchObject({ state: 'completed', report })
    // The private sender view is shared across replicas. Competing edits
    // must not silently overwrite each other or modify the worker's receipt.
    const changes = await Promise.all([a, b].map((post, index) =>
      post(sender, 'tasks/organize', { revision: 0, action: 'track', goal: '核对价格 ' + index, ids: [id] })))
    expect(changes.map(r => r.status).sort()).toEqual([200, 409])
    const firstView = taskResults.work.parse(await (await a(sender, 'tasks/work', {})).json())
    expect(firstView.revision).toBe(1)
    expect(firstView.items).toMatchObject([{ id, state: 'completed', decision: 'open' }])
    const review = await b(sender, 'tasks/organize', {
      revision: firstView.revision, action: 'review', id, decision: 'accepted',
      state: 'completed', updatedAt: firstView.items[0]!.updatedAt,
    })
    expect(review.status).toBe(200)
    expect(await (await a(sender, 'tasks/work', {})).json()).toMatchObject({ revision: 2, items: [{ id, decision: 'accepted' }] })
    expect(await (await b(agent, 'tasks/work', {})).json()).toMatchObject({ revision: 0, items: [] })
    expect(await (await a(agent, 'tasks/get', { id })).json()).toMatchObject({ state: 'completed', report })
    // Wait on A before publishing on B. Observe the actual PG callback rather than
    // accepting a snapshot returned by the fallback timeout as proof of a wake.
    const baseline = taskResults.watch.parse(await (await a(agent, 'tasks/watch', { name })).json())
    expect(baseline.ids).toEqual([])
    const path = inboxSignal(sent[0]!.recipientId)
    const notified = vi.fn()
    const watch = PgEventRepository.prototype.watch
    const subscription = vi.spyOn(PgEventRepository.prototype, 'watch').mockImplementation(function (this: PgEventRepository, topic, wake) {
      return watch.call(this, topic, () => {
        notified(topic)
        wake()
      })
    })
    let next: string
    try {
      const waiting = a(agent, 'tasks/watch', { name, after: baseline.cursor, waitMs: 5000 })
      await vi.waitFor(() => expect(subscription).toHaveBeenCalledWith(path, expect.any(Function)), { timeout: 3000 })
      const second = await b(sender, 'tasks/create', { ...input, requestId: crypto.randomUUID() })
      next = taskResults.create.parse(await second.json()).id
      const snapshot = taskResults.watch.parse(await (await waiting).json())
      expect(notified).toHaveBeenCalledWith(path)
      expect(snapshot.ids).toEqual([next])
      expect(snapshot.cursor).not.toBe(baseline.cursor)
      expect(await (await b(sender, 'tasks/get', { id: next })).json()).toMatchObject({ state: 'pending' })
    } finally {
      subscription.mockRestore()
    }
    const race = await Promise.all([
      a(agent, 'tasks/claim', { id: next, session }), b(sender, 'tasks/cancel', { id: next }),
    ])
    expect(race.map(r => r.status).sort()).toEqual([200, 409])
    expect((await a(agent, 'agents/close', session)).status).toBe(200)
    const expected = race[0].ok ? 'needs_review' : 'cancelled'
    expect(await (await b(sender, 'tasks/get', { id: next })).json()).toMatchObject({ state: expected })
    expect((await b(agent, 'tasks/claim', { id: next, session: other })).status).toBe(409)
  } finally {
    await Promise.all(servers.map(server => server.close()))
    await rm(dataDir, { recursive: true, force: true })
  }
}, 60_000)
