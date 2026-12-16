import { AGENT_PREFIX, type Scope, SKRegistryStore, TASK_PREFIX } from '@tool-bridge/core'
import { agentResults, taskResults } from '@tool-bridge/core/protocol'
import { beforeEach, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from './harness'
import { TEST_ADMIN_SK } from './fixtures'

const name = 'reviewer'
const to = 'agent://' + name
const pattern = 'system/agent/' + name
const goal = '核对交付'
const followAt = '2020-01-01T12:34:56.789Z'
const instruction = 'Private request'
const report = 'Private response'
let tb: TestApp
let keys: SKRegistryStore
let sender: Awaited<ReturnType<typeof identity>>
let receiver: typeof sender
const identity = (actions: Scope['actions']) =>
  keys.write({ owner: 'user:same', scopes: [{ pattern, actions }] }, new Date().toISOString())

function post(route: string, body: object, secret = sender.secret) {
  return tb.request('https://tb.test/~' + route, {
    method: 'POST', headers: { 'content-type': 'application/json', 'authorization': 'Bearer ' + secret }, body: JSON.stringify(body),
  })
}

async function ok(route: string, body: object, secret = sender.secret) {
  const res = await post(route, body, secret)
  const data = await res.json()
  expect(res.status, JSON.stringify(data)).toBe(200)
  expect(res.headers.get('cache-control')).toBe('no-store')
  return data
}

const create = async (target = to, secret = sender.secret) =>
  taskResults.create.parse(await ok('tasks/create', { to: target, instruction, requestId: crypto.randomUUID() }, secret))
const track = (revision: number, ...ids: string[]) => ({ action: 'track', revision, goal, ids })
const work = async (secret = sender.secret) => taskResults.work.parse(await ok('tasks/work', {}, secret))
const organize = async (body: object) => taskResults.organize.parse(await ok('tasks/organize', body))
const saved = () => tb.state.get('agent:work:' + sender.key.id)
async function open() {
  const { sessionId, token } = agentResults.open.parse(await ok('agents/open', { name }, receiver.secret))
  return { name, sessionId, token }
}

beforeEach(async () => {
  tb = await createTestApp()
  keys = new SKRegistryStore(tb.state)
  sender = await identity(['read', 'call'])
  receiver = await identity(['register', 'read', 'call'])
  await ok('agents/register', { name }, receiver.secret)
})

it('isolates same-owner keys, receivers and admins and rejects mixed batches atomically', async () => {
  const { id } = await create()
  const other = await identity(['read', 'call'])
  const foreign = await create(to, other.secret)
  expect((await post('tasks/organize', track(0, id, foreign.id))).status).toBe(404)
  expect(await work()).toMatchObject({ revision: 0, items: [], unavailable: 0 })
  await organize(track(0, id))
  for (const secret of [receiver.secret, other.secret, TEST_ADMIN_SK]) {
    expect(await work(secret)).toMatchObject({ revision: 0, items: [], unavailable: 0 })
    expect((await post('tasks/organize', track(0, id), secret)).status).toBe(404)
  }
  expect((await post('tasks/work', { keyId: sender.key.id }, other.secret)).status).toBe(400)
})

it('checks current read and call grants even for self-addressed tasks and allows forgetting hidden entries', async () => {
  sender = receiver
  const { id } = await create()
  await organize(track(0, id))
  for (const action of ['read', 'call'] as const) {
    await keys.update(sender.key.id, { scopes: [{ pattern, actions: ['register', action] }] })
    expect(await work()).toEqual({ observedAt: expect.any(String), revision: 1, items: [], unavailable: 1 })
    expect((await post('tasks/organize', track(1, id))).status).toBe(404)
  }
  expect(await organize({ action: 'untrack', ids: [id], revision: 1 })).toMatchObject({ revision: 2, items: [], unavailable: 0 })
  await keys.update(sender.key.id, { scopes: sender.key.scopes })
  expect((await post('tasks/organize', track(0, id))).status).toBe(409)
  expect(await organize(track(2, id))).toMatchObject({ revision: 3, items: [{ id, decision: 'open' }] })
})

it('rechecks identity and permissions after batch I/O', async () => {
  const { id } = await create()
  await organize(track(0, id))
  const read = tb.state.getMany.bind(tb.state)
  tb.state.getMany = async (batch) => {
    const result = await read(batch)
    if (batch.includes(AGENT_PREFIX + name)) await keys.update(sender.key.id, { scopes: [] })
    return result
  }
  expect(await work()).toMatchObject({ items: [], unavailable: 1 })
  await keys.update(sender.key.id, { scopes: sender.key.scopes })
  tb.state.getMany = async (batch) => {
    const result = await read(batch)
    if (batch.includes(AGENT_PREFIX + name)) await keys.update(sender.key.id, { owner: 'user:other' })
    return result
  }
  expect((await post('tasks/organize', track(1, id))).status).toBe(401)
  expect(await saved()).toMatchObject({ revision: 1 })
})

it('hides other labels if access is revoked while committing a change', async () => {
  const keep = await create()
  const remove = await create()
  await organize(track(0, keep.id, remove.id))
  const cas = tb.state.compareAndSwap!.bind(tb.state)
  tb.state.compareAndSwap = async (key, revision, value) => {
    const result = await cas(key, revision, value)
    if (key === 'agent:work:' + sender.key.id) await keys.update(sender.key.id, { scopes: [] })
    return result
  }
  const receipt = await organize({ action: 'untrack', revision: 1, ids: [remove.id] })
  expect(receipt).toEqual({ revision: 2, items: [], unavailable: 1, observedAt: expect.any(String) })
  expect(await saved()).toMatchObject({ revision: 2, items: [{ id: keep.id }] })
})

it('checks the exact visible set when the sender forgets inaccessible entries', async () => {
  const a = await create()
  const b = await create()
  await organize(track(0, a.id, b.id))
  await tb.state.delete(TASK_PREFIX + a.id)
  expect((await work()).unavailable).toBe(1)
  const clear = { action: 'clearUnavailable', revision: 1 }
  for (const keep of [[], [a.id], [a.id, b.id]]) {
    expect((await post('tasks/organize', { ...clear, keep })).status).toBe(409)
  }
  const receipt = await organize({ ...clear, keep: [b.id] })
  expect(receipt).toMatchObject({ revision: 2, items: [{ id: b.id }], unavailable: 0 })
  await keys.update(sender.key.id, { scopes: [] })
  expect(await organize({ ...clear, revision: 2, keep: [] })).toMatchObject({ revision: 3, items: [], unavailable: 0 })
  expect(await tb.state.get(TASK_PREFIX + b.id)).toMatchObject({ task: { id: b.id } })
})

it('does not record a lost session when a worker delivered between the task and session reads', async () => {
  const session = await open()
  const { id } = await create()
  const claim = taskResults.claim.parse(await ok('tasks/claim', { id, session }, receiver.secret))
  await organize(track(0, id))
  const read = tb.state.getMany.bind(tb.state)
  let intervened = false
  tb.state.getMany = async (batch) => {
    const result = await read(batch)
    if (!intervened && batch.includes(TASK_PREFIX + id)) {
      intervened = true
      await ok('tasks/complete', { id, session, report }, receiver.secret)
      await ok('agents/close', session, receiver.secret)
    }
    return result
  }
  const change = { action: 'review', revision: 1, id, updatedAt: claim.updatedAt, state: 'needs_review', decision: 'checked' }
  expect((await post('tasks/organize', change)).status).toBe(409)
  expect(await work()).toMatchObject({ revision: 1, items: [{ state: 'completed', decision: 'open' }] })
})

it('hides deleted, corrupt and mismatched tasks and profiles without exposing their IDs or goals', async () => {
  const a = await create()
  const b = await create()
  const profile = await tb.state.get(AGENT_PREFIX + name) as object
  await organize(track(0, a.id, b.id))
  const hidden = async () => expect(await work()).toEqual({ revision: 1, observedAt: expect.any(String), items: [], unavailable: 2 })
  for (const replacement of [{ id: crypto.randomUUID() }, { keyId: crypto.randomUUID() }, { name: 'other' }, { sessions: false }]) {
    await tb.state.put(AGENT_PREFIX + name, { ...profile, ...replacement })
    await hidden()
    expect((await post('tasks/organize', track(1, a.id))).status).toBe(404)
  }
  await tb.state.put(AGENT_PREFIX + name, profile)
  await tb.state.put(TASK_PREFIX + a.id, await tb.state.get(TASK_PREFIX + b.id))
  await tb.state.delete(TASK_PREFIX + b.id)
  await hidden()
  await tb.state.put(TASK_PREFIX + a.id, { invalid: instruction })
  await hidden()
  expect(await organize({ action: 'untrack', revision: 1, ids: [b.id] })).toMatchObject({ revision: 2, items: [], unavailable: 1 })
})

it('forces overlapping windows through CAS, keeps the winner and refuses a non-atomic store', async () => {
  const { id } = await create()
  await organize(track(0, id))
  const cas = tb.state.compareAndSwap!.bind(tb.state)
  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  let waiting = 0
  tb.state.compareAndSwap = async (key, expected, value) => {
    if (++waiting === 2) release()
    await ready
    return cas(key, expected, value)
  }
  const results = await Promise.all(['A', 'B'].map(label => post('tasks/organize', { ...track(1, id), goal: label })))
  expect(results.map(r => r.status).sort()).toEqual([200, 409])
  const winner = taskResults.work.parse(await results.find(r => r.ok)!.json())
  expect(winner.revision).toBe(2)
  expect((await work()).items).toEqual(winner.items)
  tb.state.compareAndSwap = undefined
  expect((await post('tasks/organize', track(2, id))).status).toBe(501)
  expect(await work()).toMatchObject({ revision: 2, items: winner.items })
})

it('preserves reminders when regrouping, projects lease loss and checks state even at the same timestamp', async () => {
  const session = await open()
  const target = 'session://' + name + '/' + session.sessionId
  const { id } = await create(target)
  const queued = await create(target)
  const claim = taskResults.claim.parse(await ok('tasks/claim', { id, session }, receiver.secret))
  await organize({ ...track(0, id, queued.id), followAt })
  expect((await organize({ ...track(1, id), goal: '新目标' })).items[0]).toMatchObject({ goal: '新目标', followAt })
  expect((await organize({ ...track(2, queued.id), followAt: null })).items[1]).not.toHaveProperty('followAt')
  await ok('agents/close', session, receiver.secret)
  const current = await work()
  expect(current.items).toMatchObject([{ state: 'needs_review' }, { state: 'expired' }])
  expect(current.items[0]).not.toHaveProperty('followAt')
  expect((await post('tasks/organize', { ...track(3, id), followAt })).status).toBe(400)
  const review = { action: 'review', revision: 3, id, updatedAt: claim.updatedAt, state: 'claimed', decision: 'open' }
  expect((await post('tasks/organize', review)).status).toBe(409)
  expect((await organize({ ...review, state: 'needs_review', decision: 'checked' })).items[0]).toMatchObject({
    decision: 'checked', decidedAt: expect.any(String),
  })
  expect(await tb.state.get(TASK_PREFIX + id)).toMatchObject({ task: { state: 'claimed' } })
})

it('requires explicit review of an exact completion, preserves verdicts and never copies task content', async () => {
  const { id } = await create()
  const session = await open()
  await organize({ ...track(0, id), followAt })
  await ok('tasks/claim', { id, session }, receiver.secret)
  const done = taskResults.complete.parse(await ok('tasks/complete', { id, session, report }, receiver.secret))
  const { state, updatedAt } = done
  expect((await work()).items).toEqual([{ id, goal, to, state, updatedAt, decision: 'open' }])
  const review = { action: 'review', revision: 1, id, state, updatedAt, decision: 'accepted' }
  expect((await post('tasks/organize', { ...review, updatedAt: followAt })).status).toBe(409)
  expect((await post('tasks/organize', { ...review, decision: 'checked' })).status).toBe(400)
  const accepted = await organize(review)
  const decidedAt = accepted.items[0]!.decidedAt
  expect(Date.parse(decidedAt!)).toBeLessThanOrEqual(Date.parse(accepted.observedAt))
  expect(accepted.items).toEqual([{ id, goal, to, state, updatedAt, decision: 'accepted', decidedAt }])
  expect(await saved()).toEqual({ revision: 2, items: [{ id, goal, decision: 'accepted', decidedAt, decidedFor: { state, updatedAt } }] })
  expect((await organize({ ...track(2, id), goal: '新目标' })).items[0]).toMatchObject({ decision: 'accepted', decidedAt })
  expect((await organize({ ...review, revision: 3, decision: 'changes' })).items[0]).toMatchObject({ decision: 'changes' })
  expect((await organize({ ...review, revision: 4, decision: 'open' })).items[0]).not.toHaveProperty('decidedAt')
  expect(await ok('tasks/get', { id })).toEqual(done)
})

it('validates stored data before reading or overwriting and keeps errors free of stored values', async () => {
  const { id } = await create()
  const item = { id, goal, decision: 'open' }
  const valid = { revision: 1, items: [item] }
  for (const corrupt of [
    false, { ...valid, revision: 0 }, { ...valid, revision: 1.5 }, { ...valid, report },
    { ...valid, items: [item, item] },
    ...[
      { id: 'invalid' }, { id: 'AAAAAAAA-AAAA-4AAA-AAAA-AAAAAAAAAAAA' }, { goal: 'https://example.com' },
      { instruction }, { followAt: 'tomorrow' }, { decidedAt: followAt }, { decision: 'unknown' },
      { decision: 'accepted' }, { decision: 'accepted', decidedAt: followAt },
      { decision: 'checked', decidedAt: followAt, followAt },
    ].map(fields => ({ ...valid, items: [{ ...item, ...fields }] })),
  ]) {
    await tb.state.put('agent:work:' + sender.key.id, corrupt)
    const response = await post('tasks/work', {})
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ code: 'unavailable', message: 'Invalid follow-up record', retryable: false })
    expect((await post('tasks/organize', track(1, id))).status).toBe(503)
    expect(await saved()).toEqual(corrupt)
  }
})

it('batches 100 tasks and distinct profiles without individual reads and counts hidden entries towards the cap', async () => {
  const task = await create()
  const profile = await tb.state.get(AGENT_PREFIX + name) as object
  const original = await tb.state.get(TASK_PREFIX + task.id) as object
  const ids = Array.from({ length: 100 }, () => crypto.randomUUID())
  for (const [i, id] of ids.entries()) {
    const agent = 'worker-' + i
    const recipientId = crypto.randomUUID()
    await tb.state.put(AGENT_PREFIX + agent, { ...profile, name: agent, id: recipientId })
    await tb.state.put(TASK_PREFIX + id, { ...original, task: { ...task, id, recipientId, to: 'agent://' + agent } })
  }
  await keys.update(sender.key.id, { scopes: [{ pattern: 'system/agent/*', actions: ['read', 'call'] }] })
  for (let i = 0; i < 5; i++) await organize(track(i, ...ids.slice(i * 20, i * 20 + 20)))
  const get = vi.spyOn(tb.state, 'get')
  const batch = vi.spyOn(tb.state, 'getMany')
  expect((await work()).items.map(item => item.id)).toEqual(ids)
  expect(batch.mock.calls.map(([keys]) => keys.length)).toEqual([100, 100])
  expect(get.mock.calls.some(([key]) => key.startsWith(TASK_PREFIX) || key.startsWith(AGENT_PREFIX))).toBe(false)
  await tb.state.delete(TASK_PREFIX + ids[0])
  expect((await post('tasks/organize', track(5, task.id))).status).toBe(400)
  expect(await work()).toMatchObject({ revision: 5, unavailable: 1 })
})
