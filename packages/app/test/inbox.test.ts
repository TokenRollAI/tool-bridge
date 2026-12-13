import { agentResults, type SessionProof, taskResults, type TaskWatchInput } from '@tool-bridge/core/protocol'
import { type EventRepository, inboxSignal, SKRegistryStore, TASK_PREFIX } from '@tool-bridge/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from './harness'
import { TEST_ADMIN_SK } from './fixtures'

const name = 'reviewer'
const to = 'agent://' + name
let tb: TestApp
let keys: SKRegistryStore
let receiver: string
let keyId: string
let agentId: string

function post(path: string, body: object, sk = receiver, signal?: AbortSignal) {
  return tb.request('https://tb.test/~' + path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'authorization': 'Bearer ' + sk },
    body: JSON.stringify(body), signal,
  })
}

async function snapshot(input: TaskWatchInput = { name }) {
  const response = await post('tasks/watch', input)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  return taskResults.watch.parse(await response.json())
}

async function send(target = to) {
  const response = await post('tasks/create', {
    to: target, instruction: 'Private review details', requestId: crypto.randomUUID(),
    reference: 'context://bridge', version: 'private revision',
  }, TEST_ADMIN_SK)
  return taskResults.create.parse(await response.json())
}

async function open(): Promise<SessionProof> {
  const response = await post('agents/open', { name })
  const { sessionId, token } = agentResults.open.parse(await response.json())
  return { name, sessionId, token }
}

// Wait for the first inbox scan, which runs after subscription. No launch delay
// or assumption about how fast the test machine can deliver a publication.
async function startWait(session?: SessionProof, signal?: AbortSignal) {
  const { cursor } = await snapshot({ name, session })
  const scan = vi.spyOn(tb.state, 'listPendingTaskIds')
  try {
    const response = post('tasks/watch', { name, session, after: cursor, waitMs: 5000 }, receiver, signal)
    await vi.waitFor(() => expect(scan).toHaveBeenCalled(), { interval: 2 })
    return { response }
  } finally {
    scan.mockRestore()
  }
}

beforeEach(async () => {
  tb = await createTestApp()
  keys = new SKRegistryStore(tb.state)
  const result = await keys.write({
    owner: 'user:receiver', scopes: [{ pattern: 'system/agent/*', actions: ['register'] }],
  }, new Date().toISOString())
  receiver = result.secret
  keyId = result.key.id
  agentId = agentResults.register.parse(await (await post('agents/register', { name })).json()).id
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('pending inbox notifications', () => {
  it('reads only pending IDs on the fast path and preserves cursors for legacy hosts', async () => {
    const session = await open()
    const target = 'session://' + name + '/' + session.sessionId
    const cancelled = await send()
    expect((await post('tasks/cancel', { id: cancelled.id }, TEST_ADMIN_SK)).ok).toBe(true)
    const direct = await send(target)
    const role = await send()
    const list = vi.spyOn(tb.state, 'list')
    const getMany = vi.spyOn(tb.state, 'getMany')
    const page = await snapshot({ name, session })
    expect([...page.ids].sort()).toEqual([direct.id, role.id].sort())
    expect(await snapshot({ name, session, after: page.cursor, waitMs: 1 })).toEqual(page)
    expect(list).not.toHaveBeenCalled()
    expect(getMany.mock.calls.flatMap(([keys]) => keys).some(key => key.startsWith(TASK_PREFIX))).toBe(false)

    tb.state.listPendingTaskIds = undefined
    expect(await snapshot({ name, session })).toEqual(page)
  })

  it('returns only IDs on first read and reconnect without consuming work or registering sessions', async () => {
    const initial = await snapshot()
    const task = await send()
    const page = await snapshot({ name, waitMs: 30_000 })
    expect(page).toEqual({ ids: [task.id], more: false, cursor: expect.any(String) })
    expect(page.cursor).not.toBe(initial.cursor)
    expect(await snapshot({ name, after: initial.cursor, waitMs: 30_000 })).toEqual(page)
    expect(await snapshot({ name, after: page.cursor, waitMs: 1 })).toEqual(page)
    expect(await (await post('tasks/get', { id: task.id })).json()).toEqual(task)
    expect(await (await post('agents/list', { name })).json()).toMatchObject({ items: [{ sessions: [] }] })
    expect((await tb.state.list(TASK_PREFIX)).items).toHaveLength(1)
    expect((await post('tasks/watch', { name }, TEST_ADMIN_SK)).status).toBe(404)
  })

  it('isolates roles sharing a key and only adds targeted work with the matching window proof', async () => {
    const a = await open()
    const b = await open()
    const other = 'editor'
    expect((await post('agents/register', { name: other })).ok).toBe(true)
    const direct = await send('session://' + name + '/' + a.sessionId)
    const role = await send()
    const unrelated = await send('agent://' + other)
    expect((await snapshot()).ids).toEqual([role.id])
    expect((await snapshot({ name: other })).ids).toEqual([unrelated.id])
    expect((await snapshot({ name, session: a })).ids.sort()).toEqual([role.id, direct.id].sort())
    expect((await snapshot({ name, session: b })).ids).toEqual([role.id])
    expect((await post('tasks/watch', { name, session: { ...a, token: b.token } })).status).toBe(403)
    expect((await post('tasks/watch', { name: other, session: a })).status).toBe(400)
  })

  it('wakes every subscriber for new work and removes cancellations and claims from subsequent snapshots', async () => {
    const session = await open()
    const left = await startWait()
    const right = await startWait()
    const task = await send()
    const page = await snapshot()
    expect(await (await left.response).json()).toEqual(page)
    expect(await (await right.response).json()).toEqual(page)
    const cancellation = await startWait()
    expect((await post('tasks/cancel', { id: task.id }, TEST_ADMIN_SK)).ok).toBe(true)
    expect(await (await cancellation.response).json()).toMatchObject({ ids: [] })
    const next = await send()
    const claim = await startWait()
    expect((await post('tasks/claim', { id: next.id, session })).ok).toBe(true)
    expect(await (await claim.response).json()).toMatchObject({ ids: [] })
  })

  it('bounds snapshots, reports overflow, and stops showing expired tasks', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await Promise.all(Array.from({ length: 101 }, () => send()))
    const page = await snapshot()
    expect(page.ids).toHaveLength(100)
    expect(page.more).toBe(true)
    vi.setSystemTime(Date.now() + 1000)
    const newest = await send()
    const updated = await snapshot({ name, after: page.cursor })
    expect(updated.ids).toContain(newest.id)
    expect(updated.cursor).not.toBe(page.cursor)
    vi.setSystemTime(Date.parse(newest.expiresAt) + 1)
    expect(await snapshot()).toMatchObject({ ids: [], more: false })
  })

  it('rechecks a window closed while waiting and drops its proof', async () => {
    const session = await open()
    const { response } = await startWait(session)
    expect((await post('agents/close', session)).ok).toBe(true)
    const result = await response
    expect(result.status).toBe(403)
    expect(await result.text()).not.toContain(session.token)
  })

  it.each(['revoked', 'expired', 'scope', 'window', 'abort'] as const)('releases subscriptions and quotas after %s', async (reason) => {
    const session = await open()
    const stop = vi.fn()
    const release = vi.fn(async () => {})
    const watch = vi.fn<EventRepository['watch']>(() => stop)
    tb.deps.eventRepository = {
      acquireWait: vi.fn(async () => release), watch, binding: vi.fn(), read: vi.fn(), publish: vi.fn(),
    }
    const controller = new AbortController()
    const { response } = await startWait(session, controller.signal)
    expect(watch).toHaveBeenCalledWith(inboxSignal(agentId), expect.any(Function))
    expect(tb.deps.eventRepository.acquireWait).toHaveBeenCalledWith(keyId)
    if (reason === 'revoked') await keys.update(keyId, { disabled: true })
    if (reason === 'expired') await keys.update(keyId, { expiresAt: '2000-01-01T00:00:00Z' })
    if (reason === 'scope') await keys.update(keyId, { scopes: [] })
    if (reason === 'window') {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.now() + 3_601_000)
    }
    if (reason === 'abort') controller.abort()
    else watch.mock.calls[0]![1]()
    const result = await response
    if (reason === 'abort') expect(result.ok).toBe(false)
    else expect(result.status).toBe(reason === 'window' ? 403 : reason === 'scope' ? 404 : 401)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledTimes(1)
  })
})
