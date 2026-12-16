import { AGENT_PREFIX, type Scope, SKRegistryStore, TASK_PREFIX } from '@tool-bridge/core'
import { agentResults, type SessionProof, taskResults } from '@tool-bridge/core/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from './harness'
import { processDeviceHello } from '../src/deviceHello'
import { connectTestMcpClient } from './mcpClient'
import { TEST_ADMIN_SK } from './fixtures'

const origin = 'https://tb.test'
const name = 'reviewer'
const to = 'agent://' + name
const path = 'system/agent/' + name
const initial = { to, instruction: 'Review the versioned change', reference: 'context://bridge', version: 'abc123' }
const create = () => ({ ...initial, requestId: crypto.randomUUID() })
let tb: TestApp
let keys: SKRegistryStore
let reviewer: Awaited<ReturnType<typeof identity>>
let sender: typeof reviewer
const identity = (actions: Scope['actions'], owner = 'user:example') =>
  keys.write({ owner, scopes: [{ pattern: path, actions }] }, new Date().toISOString())

function post(sk: string, route: string, body: object, base = origin) {
  return tb.request(base + '/~' + route, {
    method: 'POST', headers: { 'content-type': 'application/json', 'authorization': 'Bearer ' + sk }, body: JSON.stringify(body),
  })
}

async function ok(sk: string, route: string, body: object) {
  const res = await post(sk, route, body)
  const data = await res.json()
  expect(res.status, JSON.stringify(data)).toBe(200)
  expect(res.headers.get('cache-control')).toBe('no-store')
  return data
}

async function open(): Promise<SessionProof> {
  const { sessionId, token } = agentResults.open.parse(await ok(reviewer.secret, 'agents/open', { name }))
  return { name, sessionId, token }
}

beforeEach(async () => {
  tb = await createTestApp()
  keys = new SKRegistryStore(tb.state)
  reviewer = await identity(['register'], 'agent:reviewer')
  sender = await identity(['read', 'call'])
  await ok(reviewer.secret, 'agents/register', { name, description: 'Reviews only' })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('collaboration', () => {
  it('keeps a stable profile and opt-in presence separate from legacy key aliases', async () => {
    const profile = agentResults.register.parse(await ok(reviewer.secret, 'agents/register', { name }))
    expect(profile).toMatchObject({ description: 'Reviews only', keyId: reviewer.key.id, presence: 'offline' })
    expect(profile.id).not.toBe(profile.keyId)
    const another = await identity(['register'])
    expect((await post(another.secret, 'agents/register', { name })).status).toBe(409)
    expect((await post(sender.secret, 'agents/open', { name })).status).toBe(404)
    expect((await post(sender.secret, 'agents/register', { name })).status).toBe(403)
    const session = await open()
    const listing = await ok(sender.secret, 'agents/list', {})
    expect(listing).toMatchObject({ items: [{ id: profile.id, presence: 'online', sessions: [{ id: session.sessionId }] }] })
    expect(JSON.stringify(listing)).not.toContain(session.token)
    expect(JSON.stringify(await tb.state.get(AGENT_PREFIX + name))).not.toContain(session.token)
    for (const sk of [sender.secret, reviewer.secret, TEST_ADMIN_SK]) {
      expect(await ok(sk, 'discover', { query: to })).toMatchObject({
        state: 'found', items: [{ keyId: reviewer.key.id, presence: 'online', agentId: profile.id }],
      })
    }
    const stranger = await identity([])
    expect(await ok(stranger.secret, 'agents/list', {})).toEqual({ items: [] })
    expect(await ok(stranger.secret, 'discover', { query: to })).toMatchObject({ state: 'not_found' })
    await keys.update(reviewer.key.id, { disabled: true })
    expect(await ok(sender.secret, 'agents/list', {})).toEqual({ items: [] })
    expect((await post(sender.secret, 'tasks/create', create())).status).toBe(404)
    expect((await post(reviewer.secret, 'agents/heartbeat', session)).status).toBe(401)
  })

  it('accepts offline work once, separates identities and never transfers resource grants', async () => {
    const project = 'device/mac/projects/bridge'
    await processDeviceHello({
      authorization: TEST_ADMIN_SK, store: tb.state, deviceIdHint: 'mac',
      hello: { deviceId: 'mac', expose: { nodes: [{
        kind: 'tool', path: 'projects/bridge', description: 'Shared project',
        cmds: ['read', 'grep', 'list', 'edit', 'run', 'info'].map(cmd => ({ name: cmd })),
      }] } },
    })
    await keys.update(sender.key.id, { scopes: [...sender.key.scopes, { pattern: project, actions: ['read', 'call'] }] })
    const help = (key: string) => tb.request(origin + '/' + project + '/info/~help', {
      headers: { authorization: 'Bearer ' + key, accept: 'application/json' },
    })
    expect((await help(sender.secret)).status).toBe(200)
    const input = create()
    const replies = await Promise.all([1, 2].map(() => ok(sender.secret, 'tasks/create', input)))
    expect(replies[0]).toEqual(replies[1])
    const { id } = taskResults.create.parse(replies[0])
    const other = await identity(['read', 'call', 'register'])
    expect((await post(other.secret, 'tasks/get', { id })).status).toBe(404)
    expect((await post(TEST_ADMIN_SK, 'tasks/get', { id })).status).toBe(404)
    expect(await ok(other.secret, 'tasks/list', { box: 'inbox' })).toEqual({ items: [] })
    expect(await ok(reviewer.secret, 'tasks/list', { box: 'inbox' })).toEqual({ items: [replies[0]] })
    expect((await post(sender.secret, 'tasks/create', { ...input, version: 'different' })).status).toBe(409)
    expect((await post(reviewer.secret, 'tasks/cancel', { id })).status).toBe(404)
    expect((await post(reviewer.secret, 'tasks/create', create())).status).toBe(404)
    expect((await help(reviewer.secret)).status).toBe(404)
    expect(await ok(reviewer.secret, 'discover', { query: input.reference })).toMatchObject({ state: 'not_found' })
    expect(await ok(sender.secret, 'tasks/cancel', { id })).toMatchObject({ state: 'cancelled' })
    expect(await ok(sender.secret, 'tasks/create', input)).toMatchObject({ id, state: 'cancelled' })
    const independent = taskResults.create.parse(await ok(other.secret, 'tasks/create', input))
    expect(independent.id).not.toBe(id)
    expect((await tb.state.list(TASK_PREFIX)).items).toHaveLength(2)
  })

  it('prevents a second window from claiming or submitting a late report', async () => {
    const a = await open()
    const b = await open()
    const input = create()
    const { id } = taskResults.create.parse(await ok(sender.secret, 'tasks/create', input))
    const attempts = await Promise.all([a, b].map(session => post(reviewer.secret, 'tasks/claim', { id, session })))
    expect(attempts.map(r => r.status).sort()).toEqual([200, 409])
    const session = attempts[0]!.ok ? a : b
    const loser = session === a ? b : a
    const report = 'Reviewed abc123'
    expect((await post(sender.secret, 'tasks/cancel', { id })).status).toBe(409)
    expect((await post(reviewer.secret, 'tasks/complete', { id, session: loser, report })).status).toBe(409)
    const result = await ok(reviewer.secret, 'tasks/complete', { id, session, report })
    expect(result).toMatchObject({ state: 'completed', claimantId: session.sessionId, report, version: initial.version })
    expect(await ok(reviewer.secret, 'tasks/complete', { id, session, report })).toEqual(result)
    expect((await post(reviewer.secret, 'tasks/complete', { id, session, report: 'different' })).status).toBe(409)
    await ok(reviewer.secret, 'agents/close', session)
    expect(await ok(sender.secret, 'tasks/get', { id })).toEqual(result)
    expect(await ok(sender.secret, 'tasks/create', input)).toEqual(result)
  })

  it('does not redirect a session assignment or requeue claimed work on lease loss', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const a = await open()
    const b = await open()
    const input = { ...create(), to: 'session://reviewer/' + a.sessionId }
    const { id } = taskResults.create.parse(await ok(sender.secret, 'tasks/create', input))
    expect((await post(reviewer.secret, 'tasks/claim', { id, session: b })).status).toBe(404)
    expect((await post(reviewer.secret, 'tasks/claim', { id, session: { ...a, token: b.token } })).status).toBe(403)
    await ok(reviewer.secret, 'tasks/claim', { id, session: a })
    const queued = taskResults.create.parse(await ok(sender.secret, 'tasks/create', { ...input, requestId: crypto.randomUUID() }))
    vi.setSystemTime(Date.now() + 3_000_000)
    await ok(reviewer.secret, 'agents/heartbeat', b)
    vi.setSystemTime(Date.now() + 610_000)
    expect((await post(reviewer.secret, 'agents/heartbeat', a)).status).toBe(403)
    expect(await ok(sender.secret, 'tasks/get', { id })).toMatchObject({ state: 'needs_review' })
    expect(await ok(sender.secret, 'tasks/get', { id: queued.id })).toMatchObject({ state: 'expired' })
    expect((await post(sender.secret, 'tasks/create', { ...input, requestId: crypto.randomUUID() })).status).toBe(404)
    const task = taskResults.create.parse(await ok(sender.secret, 'tasks/create', create()))
    await ok(reviewer.secret, 'tasks/claim', { id: task.id, session: b })
    await ok(reviewer.secret, 'agents/close', b)
    expect(await ok(sender.secret, 'tasks/get', { id: task.id })).toMatchObject({ state: 'needs_review' })
    expect((await post(reviewer.secret, 'tasks/claim', { id: task.id, session: await open() })).status).toBe(409)
  })

  it('rechecks changing permissions, validates payloads and pages only private inbox entries', async () => {
    const session = await open()
    for (let i = 0; i < 3; i++) await ok(sender.secret, 'tasks/create', create())
    const list = (cursor?: string) => ok(reviewer.secret, 'tasks/list', { box: 'inbox', limit: 2, cursor })
    const first = taskResults.list.parse(await list())
    const last = taskResults.list.parse(await list(first.cursor))
    expect(new Set([...first.items, ...last.items].map(t => t.id)).size).toBe(3)
    expect(last.cursor).toBeUndefined()
    const id = first.items[0]!.id
    await keys.update(sender.key.id, { scopes: [{ pattern: path, actions: ['read'] }] })
    expect((await post(reviewer.secret, 'tasks/claim', { id, session })).status).toBe(404)
    expect((await post(sender.secret, 'tasks/get', { id })).status).toBe(404)
    expect((await post(reviewer.secret, 'agents/open', { name }, 'http://tb.test')).status).toBe(403)
    expect((await post(reviewer.secret, 'agents/close?token=x', session)).status).toBe(400)
    expect((await post(sender.secret, 'tasks/create', { ...create(), version: undefined })).status).toBe(400)
  })

  it('never restores an expired window when a renewal reaches the commit after its lease', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const session = await open()
    const task = taskResults.create.parse(await ok(sender.secret, 'tasks/create', {
      ...create(), to: 'session://reviewer/' + session.sessionId,
    }))
    const commit = tb.state.commitAgentProfile!.bind(tb.state)
    tb.state.commitAgentProfile = async (change) => {
      vi.setSystemTime(Date.now() + 3_601_000)
      return commit(change)
    }
    expect((await post(reviewer.secret, 'agents/heartbeat', session)).status).toBe(409)
    expect(await ok(sender.secret, 'tasks/get', { id: task.id })).toMatchObject({ state: 'expired' })
    expect(await ok(sender.secret, 'agents/list', {})).toMatchObject({ items: [{ sessions: [] }] })
  })

  it('keeps the target deadline when a cancellation waits past session expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const session = await open()
    const task = taskResults.create.parse(await ok(sender.secret, 'tasks/create', {
      ...create(), to: 'session://reviewer/' + session.sessionId,
    }))
    const commit = tb.state.commitAgentTask!.bind(tb.state)
    tb.state.commitAgentTask = async (change) => {
      vi.setSystemTime(Date.now() + 3_601_000)
      return commit(change)
    }
    expect((await post(sender.secret, 'tasks/cancel', { id: task.id })).status).toBe(409)
    expect(await ok(sender.secret, 'tasks/get', { id: task.id })).toMatchObject({ state: 'expired' })
  })

  it('paginates visible tasks after scope changes without exposing an inaccessible ID in the cursor', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const scopes = sender.key.scopes
    await keys.update(sender.key.id, { scopes: [...scopes, { pattern: 'system/agent/build', actions: ['read', 'call'] }] })
    await ok(TEST_ADMIN_SK, 'agents/register', { name: 'build' })
    const first = taskResults.create.parse(await ok(sender.secret, 'tasks/create', create()))
    vi.setSystemTime(Date.now() + 1000)
    await ok(sender.secret, 'tasks/create', { ...create(), to: 'agent://build' })
    await keys.update(sender.key.id, { scopes })
    expect(await ok(sender.secret, 'tasks/list', { box: 'sent', limit: 1 })).toEqual({ items: [first] })
  })

  it('accepts only one case-normalized request and rejects changed input on a lost receipt', async () => {
    const request = create()
    const task = await ok(sender.secret, 'tasks/create', request)
    expect(await ok(sender.secret, 'tasks/create', {
      ...request, requestId: request.requestId.toUpperCase(),
    })).toEqual(task)
    expect((await tb.state.list(TASK_PREFIX)).items).toHaveLength(1)
  })

  it('lets the MCP sender request, inspect and cancel work without receiving session credentials', async () => {
    const session = await open()
    const client = await connectTestMcpClient(origin + '/~mcp', sender.secret, (input, init) => tb.request(input, init))
    try {
      const call = async (tool: string, args: object) => {
        const result = await client.callTool({ name: tool, arguments: { ...args } })
        expect(result.isError).not.toBe(true)
        expect(JSON.stringify(result)).not.toContain(session.token)
        return result.structuredContent
      }
      expect(await call('tb_tasks', { action: 'agents' })).toMatchObject({ items: [{ uri: to }] })
      const task = taskResults.create.parse(await call('tb_delegate', { action: 'create', ...create() }))
      expect(await call('tb_tasks', { action: 'get', id: task.id })).toEqual(task)
      const before = taskResults.work.parse(await call('tb_tasks', { action: 'work' }))
      const tracked = taskResults.organize.parse(await call('tb_delegate', {
        action: 'track', revision: before.revision, ids: [task.id], goal: '核对授权',
      }))
      expect(tracked.items).toMatchObject([{ goal: '核对授权', id: task.id, decision: 'open' }])
      expect(tracked.items[0]).not.toHaveProperty('instruction')
      expect(await call('tb_delegate', { action: 'cancel', id: task.id })).toMatchObject({ state: 'cancelled' })
      const current = taskResults.work.parse(await call('tb_tasks', { action: 'work' }))
      expect(current.items[0]?.state).toBe('cancelled')
      const checked = taskResults.organize.parse(await call('tb_delegate', {
        action: 'review', revision: current.revision, id: task.id, decision: 'checked',
        state: 'cancelled', updatedAt: current.items[0]!.updatedAt,
      }))
      expect(checked.items[0]?.decision).toBe('checked')
      expect(await call('tb_delegate', { action: 'untrack', ids: [task.id], revision: checked.revision })).toMatchObject({ items: [] })
    } finally {
      await client.close()
    }
  })
})
