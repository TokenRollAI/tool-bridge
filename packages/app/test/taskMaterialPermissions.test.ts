import { agentResults, taskResults, workspaceMaterialSchema } from '@tool-bridge/core/protocol'
import { SKRegistryStore, TASK_PREFIX, taskRequestKey } from '@tool-bridge/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bearer, createTestApp } from './harness'
import { TEST_ADMIN_SK } from './fixtures'

afterEach(() => vi.restoreAllMocks())

async function fixture() {
  const tb = await createTestApp()
  const keys = new SKRegistryStore(tb.state)
  const pattern = 'system/agent/reviewer'
  const now = new Date().toISOString()
  const sender = await keys.write({ owner: 'user:sender', scopes: [
    { pattern, actions: ['read', 'call'] }, { pattern: 'ctx/inputs', actions: ['read'] },
  ] }, now)
  const worker = await keys.write({ owner: 'agent:reviewer', scopes: [
    { pattern, actions: ['register'] }, { pattern: 'ctx/results', actions: ['read'] },
  ] }, now)
  async function post(secret: string, route: string, body: object, status = 200) {
    const response = await tb.request('https://tb.test/' + route, bearer(secret, {
      method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'accept': 'application/json' },
    }))
    const value: unknown = await response.json()
    expect(response.status, route).toBe(status)
    return value
  }
  async function material(name: string) {
    const path = 'ctx/' + name
    await post(TEST_ADMIN_SK, path + '/~register', {
      path, kind: 'context', description: 'fixture', config: { kind: 'context', provider: 'storage' },
    })
    await post(TEST_ADMIN_SK, path + '/write', { path: 'entry', entry: { content: 'Fixture', contentType: 'text/plain' } })
    return workspaceMaterialSchema.parse(await post(TEST_ADMIN_SK, '~workspace/materials/resolve', {
      path, uri: 'context://' + name + '/entry',
    }))
  }
  const input = await material('inputs')
  const artifact = await material('results')
  await post(worker.secret, '~agents/register', { name: 'reviewer' })
  const { sessionId, token } = agentResults.open.parse(await post(worker.secret, '~agents/open', { name: 'reviewer' }))
  const session = { name: 'reviewer', sessionId, token }
  const create = { to: 'agent://reviewer', instruction: 'Review', requestId: crypto.randomUUID(), inputs: [input] }
  const revoke = (actor: typeof worker) => keys.update(actor.key.id, { scopes: actor.key.scopes.filter(s => s.pattern === pattern) })
  const restore = (actor: typeof worker) => keys.update(actor.key.id, { scopes: actor.key.scopes })
  function revokeDuringRead(actor: typeof worker) {
    // Keep the HTTP credentials, task grants, lease, registration and bytes
    // unchanged. Only the read grant disappears during the real object read.
    const objects = tb.objects!
    const get = objects.get.bind(objects)
    vi.spyOn(objects, 'get').mockImplementationOnce(async (key) => {
      const result = await get(key)
      await revoke(actor)
      return result
    })
  }
  return { tb, post, sender, worker, create, input, artifact, session, revoke, restore, revokeDuringRead }
}

describe('material disclosure at the task commit boundary', () => {
  it('does not save input references or reserve the request ID if the sender loses read access during verification', async () => {
    const { tb, sender, worker, post, create, input, restore, revokeDuringRead } = await fixture()
    revokeDuringRead(sender)
    await post(sender.secret, '~tasks/create', create, 404)
    await post(sender.secret, '~workspace/materials/open', input, 404)
    expect(await tb.state.get(taskRequestKey(sender.key.id, create.requestId))).toBeNull()
    expect((await tb.state.list(TASK_PREFIX)).items).toHaveLength(0)
    expect(await post(sender.secret, '~tasks/list', { box: 'sent' })).toEqual({ items: [] })
    expect(await post(worker.secret, '~tasks/list', { box: 'inbox' })).toEqual({ items: [] })
    await restore(sender)
    expect(await post(sender.secret, '~tasks/create', create)).toMatchObject({ state: 'pending', inputs: [input] })
  })

  it('does not publish a report or artifacts after revocation and preserves existing inputs, claims and receipts', async () => {
    const { sender, worker, post, create, session, artifact, revoke, restore, revokeDuringRead } = await fixture()
    const task = taskResults.create.parse(await post(sender.secret, '~tasks/create', create))
    const { id } = task
    await revoke(sender)
    expect(await post(sender.secret, '~tasks/create', create)).toEqual(task)
    const claimed = await post(worker.secret, '~tasks/claim', { id, session })
    const complete = { id, session, report: 'Reviewed', artifacts: [artifact] }
    revokeDuringRead(worker)
    await post(worker.secret, '~tasks/complete', complete, 404)
    await post(worker.secret, '~workspace/materials/open', artifact, 404)
    expect(await post(sender.secret, '~tasks/get', { id })).toEqual(claimed)
    await restore(worker)
    const delivered = await post(worker.secret, '~tasks/complete', complete)
    expect(delivered).toMatchObject({ state: 'completed', inputs: create.inputs, artifacts: [artifact] })
    await revoke(worker)
    expect(await post(worker.secret, '~tasks/complete', complete)).toEqual(delivered)
  })

  it('does not reauthorize old inputs on cancel, decline, or completion with just a report', async () => {
    const { sender, worker, post, create, session, revoke } = await fixture()
    const ids: string[] = []
    for (let i = 0; i < 3; i++) {
      const result = await post(sender.secret, '~tasks/create', { ...create, requestId: crypto.randomUUID() })
      ids.push(taskResults.create.parse(result).id)
    }
    await revoke(sender)
    await revoke(worker)
    await post(sender.secret, '~tasks/cancel', { id: ids[0] })
    for (const [index, action] of ['decline', 'complete'].entries()) {
      const id = ids[index + 1]
      await post(worker.secret, '~tasks/claim', { id, session })
      await post(worker.secret, '~tasks/' + action, { id, session, report: 'Fixture' })
    }
  })
})
