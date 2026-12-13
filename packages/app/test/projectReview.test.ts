import { KEY_DEVICE_META, NodeRegistryStore, type Scope, SKRegistryStore, TASK_PREFIX, type ToolSpec } from '@tool-bridge/core'
import { agentResults, type SessionProof, taskResults } from '@tool-bridge/core/protocol'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type DeviceChannel, processDeviceHello } from '../src/index'
import { createTestApp, type TestApp } from './harness'
import { TEST_ADMIN_SK } from './fixtures'

const name = 'reviewer'
const agent = 'system/agent/' + name
const deviceId = 'mac'
const mountPath = 'device/mac'
const relative = 'projects/bridge'
const path = mountPath + '/' + relative
const uri = 'device://mac/projects/bridge'
const summary = { revision: 'tb-project-v1:' + 'a'.repeat(64), files: 3, bytes: 241 }
const stale = 'tb-project-v1:' + 'b'.repeat(64)
const project = { uri, ...summary }
const instruction = 'Review the selected project'
const content = 'Private text from the device'
const report = 'Report for the sender'
const create = () => ({ to: 'agent://' + name, instruction, project: uri, requestId: crypto.randomUUID() })
const read = { action: 'read', path: 'src/app.ts' }
const commands: ToolSpec[] = ['info', 'revision', 'list', 'read', 'grep', 'edit', 'run']
  .map(name => ({ name, effect: ['edit', 'run'].includes(name) ? 'write' : 'read', confirm: false }))
const paging = { properties: { offset: { type: 'integer' }, limit: { type: 'integer' } } }
const pagedCommands = commands.map(cmd => ['list', 'grep'].includes(cmd.name) ? { ...cmd, inputSchema: paging } : cmd)

type Identity = Awaited<ReturnType<SKRegistryStore['write']>>
let tb: TestApp
let keys: SKRegistryStore
let sender: Identity
let reviewer: Identity
let device: Identity
let session: SessionProof
const senderGrant = crypto.randomUUID()
const receiverGrant = crypto.randomUUID()
const access: Scope = { pattern: path, actions: ['read', 'call'] }
const control: Scope = { pattern: agent, actions: ['register'] }
const send: Scope = { pattern: agent, actions: ['read', 'call'] }

const success = (value: unknown) => ({ disposition: 'completed', result: { ok: true, value } } as const)
const simulate: DeviceChannel['invoke'] = async (_id, req) => {
  const caller = req.context?.caller.keyId
  const binding = caller === sender.key.id ? senderGrant : caller === reviewer.key.id ? receiverGrant : null
  if (!binding || (req.path !== relative + '/info' && req.arguments.binding !== binding)) {
    return { disposition: 'completed', result: { ok: false, error: { code: 'permission_denied', message: 'No matching grant', retryable: false } } }
  }
  const { revision } = summary
  switch (req.path) {
    case relative + '/info': return success({ binding, deviceId, name: 'bridge' })
    case relative + '/revision': return success(summary)
    case relative + '/read': return success({ revision, content, version: 'file-v1' })
    case relative + '/list': return success({ revision, entries: [{ name: 'app.ts', kind: 'file' }], truncated: false })
    case relative + '/grep': return success({ revision, matches: [{ path: read.path, line: 1, text: content }], truncated: false })
    default: throw new Error('Unexpected device call')
  }
}
const invoke = vi.fn(simulate)

async function request(sk: string, route: string, body: object, status = 200) {
  const response = await tb.request('https://tb.test/~' + route, {
    method: 'POST', headers: { 'authorization': 'Bearer ' + sk, 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const data = await response.json()
  expect(response.status, JSON.stringify(data)).toBe(status)
  if (status === 200) expect(response.headers.get('cache-control')).toBe('no-store')
  if (status >= 400) expect(JSON.stringify(data)).not.toContain(content)
  return data
}

const issue = (owner: string, scopes: Scope[]) => keys.write({ owner, scopes }, new Date().toISOString())
const newDevice = () => issue('device:mac', [{ pattern: 'device/**', actions: ['register'] }])
const advertise = (advertisedPaths: string[]) =>
  tb.state.put(KEY_DEVICE_META + deviceId, { deviceId, mountPath, keyId: device.key.id, advertisedPaths })

async function connect(cmds = commands) {
  await processDeviceHello({
    store: tb.state, authorization: 'Bearer ' + device.secret, deviceIdHint: deviceId,
    hello: { deviceId, expose: { nodes: [{ path: relative, kind: 'tool', description: 'Review fixture', cmds }] } },
  })
  await advertise([relative])
}

async function open() {
  const { sessionId, token } = agentResults.open.parse(await request(reviewer.secret, 'agents/open', { name }))
  return { name, sessionId, token }
}

async function pending() {
  const { id } = taskResults.create.parse(await request(sender.secret, 'tasks/create', create()))
  return { id, session }
}

async function claim() {
  const args = await pending()
  await request(reviewer.secret, 'tasks/claim', args)
  invoke.mockClear()
  return args
}

beforeEach(async () => {
  invoke.mockReset()
  tb = await createTestApp({ device: { invoke, ws: async () => new Response(null, { status: 501 }) } })
  keys = new SKRegistryStore(tb.state)
  sender = await issue('user:sender', [send, access])
  reviewer = await issue('agent:reviewer', [control, access])
  device = await newDevice()
  await connect()
  await request(reviewer.secret, 'agents/register', { name })
  session = await open()
})

describe('verified project reviews through the collaboration routes', () => {
  it('binds each principal independently, sends only scoped read arguments and replays receipts without device I/O', async () => {
    const input = create()
    const receipt = taskResults.create.parse(await request(sender.secret, 'tasks/create', input))
    const { id } = receipt
    const args = { id, session }
    expect(receipt).toMatchObject({ state: 'pending', project })
    expect(await request(sender.secret, 'tasks/create', input)).toEqual(receipt)
    await request(sender.secret, 'tasks/create', { ...input, project: 'device://other/projects/bridge' }, 409)
    const claimed = await request(reviewer.secret, 'tasks/claim', args)
    expect(await request(reviewer.secret, 'tasks/claim', args)).toEqual(claimed)
    expect(await request(reviewer.secret, 'tasks/review', { ...args, action: 'check' })).toEqual({ action: 'check', project })
    expect(await request(reviewer.secret, 'tasks/review', { ...args, action: 'list', path: 'src' }))
      .toMatchObject({ action: 'list', entries: [{ name: 'app.ts', kind: 'file' }] })
    expect(await request(reviewer.secret, 'tasks/review', { ...args, ...read })).toMatchObject({ content, version: 'file-v1' })
    const grep = { path: 'src', pattern: 'Private', literal: true, ignoreCase: false, limit: 5, glob: '*.ts' }
    expect(await request(reviewer.secret, 'tasks/review', { ...args, action: 'grep', ...grep }))
      .toMatchObject({ matches: [{ path: read.path, line: 1, text: content }] })
    const completed = await request(reviewer.secret, 'tasks/complete', { ...args, report })
    expect(completed).toMatchObject({ state: 'completed', report, project })
    expect(await request(reviewer.secret, 'tasks/complete', { ...args, report })).toEqual(completed)
    expect(await request(sender.secret, 'tasks/create', input)).toEqual(completed)
    await request(reviewer.secret, 'tasks/complete', { ...args, report: 'changed' }, 409)
    await request(reviewer.secret, 'tasks/review', { ...args, ...read }, 409)

    const frame = ({ key }: Identity, command: string, params: object) => [deviceId, {
      path: relative + '/' + command, id: expect.any(String), arguments: params,
      expectedRegistration: { keyId: device.key.id, mountPath },
      context: { caller: { keyId: key.id, owner: key.owner }, createdAt: expect.any(String), expiresAt: expect.any(String), traceId: expect.any(String) },
    }]
    const pinned = { binding: receiverGrant, revision: summary.revision }
    // Strict projection also excludes upload capabilities, session proof and the task body.
    expect(invoke.mock.calls).toStrictEqual([
      frame(sender, 'info', {}), frame(sender, 'revision', { binding: senderGrant }),
      frame(reviewer, 'info', {}), frame(reviewer, 'revision', { binding: receiverGrant }),
      frame(reviewer, 'revision', { binding: receiverGrant }),
      frame(reviewer, 'list', { ...pinned, path: 'src' }),
      frame(reviewer, 'read', { ...pinned, path: read.path }),
      frame(reviewer, 'grep', { ...pinned, ...grep }),
      frame(reviewer, 'revision', { binding: receiverGrant }),
    ])
    const visible = JSON.stringify([receipt, claimed, completed, await request(sender.secret, 'tasks/list', { box: 'sent' })])
    for (const value of [senderGrant, receiverGrant, session.token, content, device.key.id]) expect(visible).not.toContain(value)
    const stored = JSON.stringify(await tb.state.get(TASK_PREFIX + id))
    expect(stored).toContain(receiverGrant)
    for (const value of [senderGrant, session.token, content]) expect(stored).not.toContain(value)
  })

  it('passes explicit pagination only to the claimed project and checks access on every page', async () => {
    await connect(pagedCommands)
    const args = await claim()
    const { revision } = summary
    const pinned = { binding: receiverGrant, revision }
    const list = { ...args, action: 'list', offset: 0, limit: 1 }
    const grep = { ...args, action: 'grep', offset: 7, limit: 2, pattern: 'Private' }
    const first = { revision, entries: [{ name: 'a', kind: 'file' }], truncated: true, nextOffset: 1 }
    const last = { revision, matches: [{ path: read.path, line: 2, text: 'Private' }], truncated: true }
    invoke.mockResolvedValueOnce(success(first)).mockResolvedValueOnce(success(last))
    expect(await request(reviewer.secret, 'tasks/review', list)).toEqual({ ...first, action: 'list' })
    expect(await request(reviewer.secret, 'tasks/review', grep)).toEqual({ ...last, action: 'grep' })
    await request(reviewer.secret, 'tasks/review', { ...args, action: 'list' })
    await request(reviewer.secret, 'tasks/review', { ...args, action: 'grep', pattern: 'a' })
    expect(invoke.mock.calls.map(([, frame]) => frame.arguments)).toStrictEqual([
      { ...pinned, offset: 0, limit: 1 }, { ...pinned, offset: 7, limit: 2, pattern: 'Private' },
      pinned, { ...pinned, pattern: 'a' },
    ])
    invoke.mockClear()
    const next = { ...list, offset: 1 }
    await request(sender.secret, 'tasks/review', next, 403)
    await request(reviewer.secret, 'tasks/review', { ...next, session: await open() }, 409)
    await request(reviewer.secret, 'tasks/review', { ...next, binding: senderGrant }, 400)
    await request(reviewer.secret, 'tasks/review', { ...next, nextOffset: 2 }, 400)
    await request(reviewer.secret, 'tasks/review', { ...next, offset: -1 }, 400)
    await keys.update(reviewer.key.id, { scopes: [control] })
    await request(reviewer.secret, 'tasks/review', next, 404)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('does not request pages from a legacy device that may silently restart the query', async () => {
    const args = await claim()
    for (const action of [{ action: 'list', offset: 0 }, { action: 'list', limit: 2 },
      { action: 'grep', pattern: 'a', offset: 3 }]) {
      await request(reviewer.secret, 'tasks/review', { ...args, ...action }, 503)
    }
    expect(invoke).not.toHaveBeenCalled()
    const legacy = { ...args, action: 'grep', pattern: 'a', limit: 10 }
    expect(await request(reviewer.secret, 'tasks/review', legacy)).not.toHaveProperty('nextOffset')
    expect(invoke.mock.calls[0]![1].arguments).toStrictEqual({
      binding: receiverGrant, revision: summary.revision, pattern: 'a', limit: 10,
    })
    // Reconnecting the older client with the same device key can also happen during a read.
    await connect(pagedCommands)
    invoke.mockImplementationOnce(async (...params) => {
      await connect(commands)
      return simulate(...params)
    })
    await request(reviewer.secret, 'tasks/review', { ...legacy, offset: 10 }, 503)
  })

  it('withholds malformed, skipped, repeated, stale and unsolicited pages', async () => {
    await connect(pagedCommands)
    const args = await claim()
    const list = { ...args, action: 'list', offset: 1, limit: 1 }
    const entry = { name: 'a', kind: 'file' }
    const page = { revision: summary.revision, entries: [entry], truncated: true, nextOffset: 2 }
    for (const patch of [{ nextOffset: 1 }, { nextOffset: 3 }, { nextOffset: undefined }, { truncated: false },
      { entries: [] }, { entries: [entry, entry], nextOffset: 3 }]) {
      invoke.mockResolvedValueOnce(success({ ...page, ...patch }))
      await request(reviewer.secret, 'tasks/review', list, 503)
    }
    invoke.mockResolvedValueOnce(success(page))
    await request(reviewer.secret, 'tasks/review', { ...args, action: 'list' }, 503)
    invoke.mockResolvedValueOnce(success({ ...page, revision: stale }))
    await request(reviewer.secret, 'tasks/review', list, 409)
    invoke.mockResolvedValueOnce(success({
      revision: summary.revision, matches: [{ path: 'a', line: 1, text: content }], truncated: true, nextOffset: 1,
    }))
    await request(reviewer.secret, 'tasks/review', { ...args, action: 'grep', pattern: 'a', offset: 2 }, 503)
  })

  it('rejects unclaimed, foreign, forged and closed windows before calling the device', async () => {
    const args = await pending()
    const input = { ...args, ...read }
    const other = await open()
    await request(reviewer.secret, 'tasks/review', input, 409)
    await request(reviewer.secret, 'tasks/claim', args)
    invoke.mockClear()
    await request(sender.secret, 'tasks/review', input, 403)
    await request(TEST_ADMIN_SK, 'tasks/review', input, 404)
    await request(reviewer.secret, 'tasks/review', { ...input, session: other }, 409)
    await request(reviewer.secret, 'tasks/review', { ...input, session: { ...session, token: other.token } }, 403)
    await request(reviewer.secret, 'agents/close', session)
    await request(reviewer.secret, 'tasks/review', input, 409)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('does not promote a manual reference, client-supplied bindings or write commands into a review', async () => {
    for (const patch of [
      { project }, { project: 'context://bridge' }, { project: uri + '/read' }, { reference: uri, version: 'manual' },
      { projectBinding: senderGrant }, { projectDeviceKeyId: device.key.id }, { revision: summary.revision },
    ]) await request(sender.secret, 'tasks/create', { ...create(), ...patch }, 400)
    const { id } = taskResults.create.parse(await request(sender.secret, 'tasks/create', {
      ...create(), project: undefined, reference: uri, version: summary.revision,
    }))
    await request(reviewer.secret, 'tasks/claim', { id, session })
    await request(reviewer.secret, 'tasks/review', { id, session, ...read }, 400)
    expect(invoke).not.toHaveBeenCalled()
    const args = await claim()
    for (const patch of [
      { action: 'run' }, { action: 'edit' }, { path: '../other' }, { path: '/root/file' }, { revision: stale },
      { binding: senderGrant }, { caller: { keyId: sender.key.id } }, { upload: true }, { project: uri },
    ]) await request(reviewer.secret, 'tasks/review', { ...args, ...read, ...patch }, 400)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('requires read and call at both ends, and never falls back to the sender grant', async () => {
    await keys.update(sender.key.id, { scopes: [send, { pattern: path, actions: ['read'] }] })
    await request(sender.secret, 'tasks/create', create(), 404)
    expect(invoke).not.toHaveBeenCalled()
    await keys.update(sender.key.id, { scopes: [send, access] })
    const args = await pending()
    invoke.mockClear()
    await keys.update(reviewer.key.id, { scopes: [control, { pattern: path, actions: ['call'] }] })
    await request(reviewer.secret, 'tasks/claim', args, 404)
    expect(invoke).not.toHaveBeenCalled()
    await keys.update(reviewer.key.id, { scopes: [control, access] })
    invoke.mockResolvedValueOnce({ disposition: 'completed', result: {
      ok: false, error: { code: 'permission_denied', message: 'Directory not shared', retryable: false },
    } })
    await request(reviewer.secret, 'tasks/claim', args, 403)
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke.mock.calls[0]![1].context?.caller.keyId).toBe(reviewer.key.id)
    expect(await request(sender.secret, 'tasks/get', { id: args.id })).toMatchObject({ state: 'pending' })
    await request(reviewer.secret, 'tasks/claim', args)
    invoke.mockClear()
    await keys.update(reviewer.key.id, { scopes: [control] })
    await request(reviewer.secret, 'tasks/review', { ...args, ...read }, 404)
    await request(reviewer.secret, 'tasks/complete', { ...args, report }, 404)
    await request(reviewer.secret, 'tasks/decline', { ...args, report: 'Access revoked' })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('rejects stale revisions at claim, read and delivery without discarding the current state', async () => {
    const args = await pending()
    invoke.mockImplementationOnce(simulate).mockResolvedValueOnce(success({ ...summary, revision: stale }))
    await request(reviewer.secret, 'tasks/claim', args, 409)
    expect(await request(sender.secret, 'tasks/get', { id: args.id })).toMatchObject({ state: 'pending' })
    await request(reviewer.secret, 'tasks/claim', args)
    invoke.mockResolvedValueOnce(success({ content, revision: stale, version: 'v1' }))
    await request(reviewer.secret, 'tasks/review', { ...args, ...read }, 409)
    invoke.mockResolvedValueOnce(success({ content, revision: summary.revision, version: 'v1', binding: receiverGrant }))
    await request(reviewer.secret, 'tasks/review', { ...args, ...read }, 503)
    for (const patch of [{ revision: stale }, { bytes: 1 }, { files: 1 }]) {
      invoke.mockResolvedValueOnce(success({ ...summary, ...patch }))
      await request(reviewer.secret, 'tasks/complete', { ...args, report }, 409)
    }
    expect(await request(sender.secret, 'tasks/get', { id: args.id })).toMatchObject({ state: 'claimed' })
    invoke.mockClear()
    expect(await request(reviewer.secret, 'tasks/decline', { ...args, report: 'Changed' })).toMatchObject({ state: 'declined' })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('refuses removed advertisements and a replacement device registered at the same URI', async () => {
    const args = await claim()
    await advertise([])
    await request(reviewer.secret, 'tasks/review', { ...args, ...read }, 404)
    await new NodeRegistryStore(tb.state).deleteSubtree(mountPath)
    device = await newDevice()
    await connect()
    await request(reviewer.secret, 'tasks/review', { ...args, ...read }, 409)
    await request(reviewer.secret, 'tasks/complete', { ...args, report }, 409)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('never routes an unverified mailbox-only or mutating command', async () => {
    const args = await claim()
    for (const patch of [{ delivery: 'mailbox' as const }, { effect: 'write' }, { confirm: true }]) {
      await connect(commands.map(cmd => cmd.name === 'read' ? { ...cmd, ...patch } : cmd))
      await request(reviewer.secret, 'tasks/review', { ...args, ...read }, 503)
    }
    expect(invoke).not.toHaveBeenCalled()
  })

  it('withholds a late read after the reviewer loses scope and rechecks scope at commit', async () => {
    const args = await claim()
    const revoke: DeviceChannel['invoke'] = async (...params) => {
      await keys.update(reviewer.key.id, { scopes: [control] })
      return simulate(...params)
    }
    invoke.mockImplementationOnce(revoke)
    await request(reviewer.secret, 'tasks/review', { ...args, ...read }, 404)
    await keys.update(reviewer.key.id, { scopes: [control, access] })
    invoke.mockImplementationOnce(revoke)
    await request(reviewer.secret, 'tasks/complete', { ...args, report }, 404)
    expect(await request(sender.secret, 'tasks/get', { id: args.id })).toMatchObject({ state: 'claimed' })
  })

  it('discards files returned after the project was withdrawn by its device', async () => {
    const args = await claim()
    invoke.mockImplementationOnce(async (...params) => {
      await advertise([])
      return simulate(...params)
    })
    await request(reviewer.secret, 'tasks/review', { ...args, ...read }, 404)
  })

  it('does not commit a report if the device withdraws the project during the revision check', async () => {
    const args = await claim()
    invoke.mockImplementationOnce(async (...params) => {
      await advertise([])
      return simulate(...params)
    })
    await request(reviewer.secret, 'tasks/complete', { ...args, report }, 404)
    expect(await request(sender.secret, 'tasks/get', { id: args.id })).toMatchObject({ state: 'claimed' })
  })

  it('discards a delayed file when its receiving session has already closed', async () => {
    const args = await claim()
    invoke.mockImplementationOnce(async (...params) => {
      await request(reviewer.secret, 'agents/close', session)
      return simulate(...params)
    })
    await request(reviewer.secret, 'tasks/review', { ...args, ...read }, 409)
    expect(await request(sender.secret, 'tasks/get', { id: args.id })).toMatchObject({ state: 'needs_review' })
  })
})
