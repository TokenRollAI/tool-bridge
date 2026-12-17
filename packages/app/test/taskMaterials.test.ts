import { agentResults, taskResults, workspaceMaterialSchema } from '@tool-bridge/core/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SKRegistryStore } from '@tool-bridge/core'
import * as materials from '../src/workspaceMaterial'
import * as projects from '../src/projectReview'
import { TEST_ADMIN_SK } from './fixtures'
import { createTestApp } from './harness'

afterEach(() => vi.restoreAllMocks())

async function fixture() {
  const tb = await createTestApp()
  const keys = new SKRegistryStore(tb.state)
  const name = 'reviewer'
  const pattern = 'system/agent/' + name
  const now = new Date().toISOString()
  const sender = await keys.write({ owner: 'user:sender', scopes: [
    { pattern, actions: ['read', 'call'] }, { pattern: 'ctx/inputs', actions: ['read'] },
    { pattern: 'device/pc/projects/app', actions: ['read', 'call'] },
  ] }, now)
  const worker = await keys.write({ owner: 'agent:reviewer', scopes: [
    { pattern, actions: ['register'] }, { pattern: 'ctx/results', actions: ['read'] },
    { pattern: 'device/pc/projects/app', actions: ['read', 'call'] },
  ] }, now)
  async function post(sk: string, route: string, body: object, status = 200) {
    const response = await tb.request('https://tb.test/' + route, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'authorization': 'Bearer ' + sk, 'content-type': 'application/json', 'accept': 'application/json' },
    })
    const result: unknown = await response.json()
    expect(response.status, route + ' ' + JSON.stringify(result)).toBe(status)
    return result
  }
  await post(worker.secret, '~agents/register', { name })
  for (const path of ['ctx/inputs', 'ctx/results']) {
    await post(TEST_ADMIN_SK, path + '/~register', {
      path, kind: 'context', description: 'Fixture', config: { kind: 'context', provider: 'storage' },
    })
  }
  async function write(node: string, file: string, content = 'Private fixture text') {
    const path = 'ctx/' + node
    await post(TEST_ADMIN_SK, path + '/write', { path: file, entry: { contentType: 'text/plain', content } })
    return workspaceMaterialSchema.parse(await post(TEST_ADMIN_SK, '~workspace/materials/resolve', {
      path, uri: 'context://' + node + '/' + file,
    }))
  }
  async function open() {
    const { sessionId, token } = agentResults.open.parse(await post(worker.secret, '~agents/open', { name }))
    return { name, sessionId, token }
  }
  const create = { to: 'agent://' + name, requestId: crypto.randomUUID(), instruction: 'Review the inputs' }
  return { create, sender: sender.secret, worker: worker.secret, post, write, open }
}

describe('verified task materials', () => {
  it('keeps the verified project alongside inputs and artifacts without repeating project reads on replay', async () => {
    const { post, sender, worker, write, create, open } = await fixture()
    const project = { uri: 'device://pc/projects/app', revision: 'tb-project-v1:' + 'a'.repeat(64), files: 1, bytes: 23 }
    const verify = vi.spyOn(projects, 'verifyProject').mockResolvedValue({
      project, binding: crypto.randomUUID(), deviceKeyId: crypto.randomUUID(),
    })
    const inputs = [await write('inputs', 'spec')]
    const input = { ...create, project: project.uri, inputs }
    const { id } = taskResults.create.parse(await post(sender, '~tasks/create', input))
    const session = await open()
    const artifacts = [await write('results', 'report')]
    const finish = { id, session, artifacts, report: 'Reviewed' }
    await post(worker, '~tasks/claim', { id, session })
    const result = await post(worker, '~tasks/complete', finish)
    expect(result).toMatchObject({ state: 'completed', inputs, project, artifacts })
    expect(await post(sender, '~tasks/create', input)).toEqual(result)
    expect(await post(worker, '~tasks/complete', finish)).toEqual(result)
    expect(verify).toHaveBeenCalledTimes(3)
  })

  it('checks the sender and the whole batch before committing, then replays from the receipt alone', async () => {
    const { post, sender, worker, write, create } = await fixture()
    const inputs = [await write('inputs', 'a'), await write('inputs', 'b')]
    const input = { ...create, inputs }
    const verify = vi.spyOn(materials, 'verifyTaskMaterials')
    await post(worker, '~tasks/create', input, 404)
    await post(sender, '~tasks/create', { ...input, to: 'session://reviewer/' + crypto.randomUUID() }, 404)
    expect(verify).not.toHaveBeenCalled()
    const latest = await write('inputs', 'b', 'Updated')
    await post(sender, '~tasks/create', input, 409)
    await post(sender, '~tasks/create', { ...create, inputs: [await write('results', 'private')] }, 404)
    expect(await post(sender, '~tasks/list', { box: 'sent' })).toEqual({ items: [] })
    const current = [inputs[0]!, latest]
    const receipt = taskResults.create.parse(await post(sender, '~tasks/create', { ...create, inputs: current }))
    expect(receipt.inputs).toEqual(current)
    expect(JSON.stringify(receipt)).not.toContain('Private fixture text')
    expect(await post(worker, '~tasks/get', { id: receipt.id })).toEqual(receipt)
    await post(worker, '~workspace/materials/open', latest, 404)
    await write('inputs', 'b', 'Changed again')
    verify.mockClear()
    expect(await post(sender, '~tasks/create', { ...create, inputs: current })).toEqual(receipt)
    for (const refs of [undefined, inputs, current.slice(1), [...current].reverse(), [current[0], { ...latest, sourceId: 'a'.repeat(64) }]]) {
      await post(sender, '~tasks/create', { ...create, inputs: refs }, 409)
    }
    expect(verify).not.toHaveBeenCalled()
  })

  it('checks only first delivery by the claimant and never changes the report or artifacts on retry', async () => {
    const { post, sender, worker, write, create, open } = await fixture()
    const inputs = [await write('inputs', 'a')]
    const { id } = taskResults.create.parse(await post(sender, '~tasks/create', { ...create, inputs }))
    const session = await open()
    await post(worker, '~tasks/claim', { id, session })
    const artifacts = [await write('results', 'a'), await write('results', 'b')]
    const finish = { id, session, report: 'Reviewed', artifacts }
    const verify = vi.spyOn(materials, 'verifyTaskMaterials')
    await post(worker, '~tasks/decline', finish, 400)
    await post(worker, '~tasks/complete', { ...finish, session: await open() }, 409)
    await post(worker, '~tasks/complete', { ...finish, session: { ...session, token: 'x'.repeat(43) } }, 403)
    expect(verify).not.toHaveBeenCalled()
    await post(worker, '~tasks/complete', { ...finish, artifacts: inputs }, 404)
    const latest = await write('results', 'b', 'Updated')
    await post(worker, '~tasks/complete', finish, 409)
    expect(await post(sender, '~tasks/get', { id })).toMatchObject({ state: 'claimed', inputs })
    const current = [artifacts[0]!, latest]
    const delivered = await post(worker, '~tasks/complete', { ...finish, artifacts: current })
    expect(delivered).toMatchObject({ state: 'completed', inputs, artifacts: current, report: finish.report })
    expect(JSON.stringify(delivered)).not.toContain(session.token)
    expect(await post(sender, '~tasks/get', { id })).toEqual(delivered)
    await write('results', 'b', 'Changed again')
    verify.mockClear()
    expect(await post(worker, '~tasks/complete', { ...finish, artifacts: current })).toEqual(delivered)
    for (const refs of [undefined, artifacts, current.slice(1), [...current].reverse(), [current[0], { ...latest, path: 'other/results' }]]) {
      await post(worker, '~tasks/complete', { ...finish, artifacts: refs }, 409)
    }
    await post(worker, '~tasks/complete', { ...finish, artifacts: current, report: 'Changed' }, 409)
    expect(verify).not.toHaveBeenCalled()
  })
})
