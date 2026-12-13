import { describe, expect, it, vi } from 'vitest'
import {
  type AgentProfile, type AgentSession, type AgentTask, createToolBridgeClient, parseAgentSession,
  parseAgentTarget, parseProjectReview, type ProjectReview, type SessionProof, sessionProofOf, type TaskCreateInput,
  type TaskReviewInput, type TaskReviewResult, type TaskWatchInput, type TaskWatchResult,
} from '../../src/client/index'

const baseUrl = 'https://bridge.example'
const sk = 'fixture'
const name = 'reviewer'
const id = '32d6b0da-4e73-47ab-90cc-a1703cc18212'
const keyId = 'a92a6069-d7f7-4d58-a277-e51a2a38ea8e'
const sessionId = '7eeb7d9f-320d-4992-8561-deeac2880ad1'
const expiresAt = '2026-12-02T19:09:11Z'
const token = 't'.repeat(43)
const proof: SessionProof = { name, sessionId, token }
const session: AgentSession = { ...proof, expiresAt }
const profile: AgentProfile = {
  id, keyId, name, uri: 'agent://reviewer', presence: 'offline', description: 'review', sessions: [],
}
const task = {
  requestId: '2b6e6044-450e-4399-8e9e-ca3f6578da32', to: 'session://reviewer/' + sessionId,
  instruction: 'Review project', reference: 'context://bridge', version: 'rev-1',
} satisfies TaskCreateInput
const pending: AgentTask = {
  ...task, id, state: 'pending', senderId: keyId, recipientId: id, createdAt: expiresAt, updatedAt: expiresAt, expiresAt,
}
const claimed: AgentTask = { ...pending, state: 'claimed', claimantId: sessionId }
const report = 'Tested on one device'
const done: AgentTask = { ...claimed, state: 'completed', report }
const finish = { id, report, session: proof }
const project: ProjectReview = {
  uri: 'device://mac/projects/bridge', revision: 'tb-project-v1:' + 'ab'.repeat(32), files: 10, bytes: 512,
}

describe('neutral collaboration client', () => {
  it('registers, opens, renews and closes a private session via authenticated, non-redirecting POSTs', async () => {
    const responses = [profile, { items: [profile] }, session, session, { closed: true }]
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()))
    const client = createToolBridgeClient({ baseUrl, sk, fetcher })
    const { signal } = new AbortController()
    expect(await client.agents.register({ name, description: 'review' })).toEqual(profile)
    expect(await client.agents.list()).toEqual({ items: [profile] })
    const opened = await client.agents.open({ name }, { signal })
    expect(opened).toEqual(session)
    const stored = parseAgentSession(JSON.parse(JSON.stringify(opened)))
    expect(sessionProofOf(stored)).toEqual(proof)
    const renewed = await client.agents.heartbeat(stored)
    expect(await client.agents.close(sessionProofOf(renewed))).toEqual({ closed: true })
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(
      ['register', 'list', 'open', 'heartbeat', 'close'].map(action => baseUrl + '/~agents/' + action),
    )
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { name, description: 'review' }, {}, { name }, proof, proof,
    ])
    expect(fetcher.mock.calls[2]?.[1]?.signal).toBe(signal)
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' })
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + sk)
    }
  })

  it('uses the given request ID and sends a session proof only for recipient actions', async () => {
    const responses = [
      pending, { items: [pending], cursor: 'next' }, pending, claimed, done,
      { ...done, state: 'declined' }, { ...pending, state: 'cancelled' },
    ]
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()))
    const { tasks } = createToolBridgeClient({ baseUrl: 'http://127.0.0.1:8081', sk, fetcher })
    expect(parseAgentTarget(task.to)).toEqual({ name, sessionId })
    expect(await tasks.create(task)).toEqual(pending)
    expect(await tasks.list({ box: 'inbox', limit: 1 })).toEqual({ items: [pending], cursor: 'next' })
    expect(await tasks.get({ id })).toEqual(pending)
    expect(await tasks.claim({ id, session })).toEqual(claimed)
    expect(await tasks.complete(finish)).toEqual(done)
    expect((await tasks.decline(finish)).state).toBe('declined')
    expect((await tasks.cancel({ id })).state).toBe('cancelled')
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(
      ['create', 'list', 'get', 'claim', 'complete', 'decline', 'cancel'].map(action => 'http://127.0.0.1:8081/~tasks/' + action),
    )
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      task, { box: 'inbox', limit: 1 }, { id }, { id, session: proof }, finish, finish, { id },
    ])
  })

  it('requires an exact device project receipt and rejects substitution in either direction', async () => {
    const { to, instruction, requestId } = task
    const input = { to, instruction, requestId, project: project.uri }
    const bare = { ...pending, reference: undefined, version: undefined }
    const bound = { ...bare, project }
    const responses = [
      bound, bare, { ...bare, reference: project.uri, version: project.revision },
      { ...bare, project: { ...project, uri: project.uri + '-other' } }, bound,
    ]
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()))
    const { tasks } = createToolBridgeClient({ baseUrl, sk, fetcher })
    expect(parseProjectReview(project)).toEqual(project)
    expect(() => parseProjectReview({ ...project, token })).toThrowError(expect.objectContaining({
      code: 'invalid_argument', message: expect.not.stringContaining(token),
    }))
    expect((await tasks.create(input)).project).toEqual(project)
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual(input)
    for (const request of [input, input, input, { to, instruction, requestId }]) {
      await expect(tasks.create(request)).rejects.toMatchObject({ kind: 'protocol' })
    }
    await expect(tasks.create({ ...task, project: project.uri })).rejects.toMatchObject({ kind: 'invalid' })
    expect(fetcher).toHaveBeenCalledTimes(5)
  })

  it('sends only the claim proof for a review and verifies the requested action and revision format', async () => {
    const check: TaskReviewInput = { id, session, action: 'check' }
    const read: TaskReviewInput = { id, session, action: 'read', path: 'README.md' }
    const checked: TaskReviewResult = { action: 'check', project }
    const result: TaskReviewResult = { action: 'read', revision: project.revision, content: 'text', version: 'file-1' }
    const responses = [checked, result, checked, { ...result, revision: undefined }]
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()))
    const { tasks } = createToolBridgeClient({ baseUrl, sk, fetcher })
    expect((await tasks.review(check)).project).toEqual(project)
    expect((await tasks.review(read)).content).toBe(result.content)
    const [url, init] = fetcher.mock.calls[1]!
    expect(url).toBe(baseUrl + '/~tasks/review')
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' })
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + sk)
    expect(JSON.parse(String(init?.body))).toEqual({ ...read, session: proof })
    await expect(tasks.review(read)).rejects.toMatchObject({ kind: 'protocol' })
    await expect(tasks.review(read)).rejects.toMatchObject({ kind: 'protocol' })
    await expect(tasks.review({ ...read, path: '../outside' })).rejects.toMatchObject({ kind: 'invalid' })
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it('checks review pages against the explicit offset and limit, including shortened final matches', async () => {
    const { revision } = project
    const list: TaskReviewInput = { id, session, action: 'list', offset: 0, limit: 1 }
    const grep: TaskReviewInput = { id, session, action: 'grep', pattern: 'a', offset: 5, limit: 2 }
    const page = { action: 'list', entries: [{ name: 'a', kind: 'file' }], revision, truncated: true, nextOffset: 1 }
    const last = { action: 'grep', matches: [{ path: 'a', line: 1, text: 'a' }], revision, truncated: true }
    const responses = [page, { ...last, nextOffset: 6 }, last, { ...page, nextOffset: undefined }]
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()))
    const { tasks } = createToolBridgeClient({ baseUrl, sk, fetcher })
    expect((await tasks.review(list)).nextOffset).toBe(1)
    expect((await tasks.review(grep)).nextOffset).toBe(6)
    expect(await tasks.review({ ...grep, offset: 6 })).toEqual(last)
    expect((await tasks.review({ id, session, action: 'list' })).truncated).toBe(true)
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { ...list, session: proof }, { ...grep, session: proof }, { ...grep, offset: 6, session: proof },
      { id, action: 'list', session: proof },
    ])
    for (const [input, wrongPage] of [
      [{ ...list, offset: 1 }, page],
      [{ ...list, offset: undefined }, page],
      [grep, { ...last, nextOffset: 5 }],
      [list, { ...page, nextOffset: undefined }],
      [list, { ...page, nextOffset: 2, entries: [...page.entries, { name: 'b', kind: 'file' }] }],
    ] as const) {
      fetcher.mockResolvedValueOnce(Response.json(wrongPage))
      await expect(tasks.review(input)).rejects.toMatchObject({ kind: 'protocol' })
    }
    await expect(tasks.review({ ...grep, limit: 201 })).rejects.toMatchObject({ kind: 'invalid' })
    expect(fetcher).toHaveBeenCalledTimes(9)
  })

  it('reads ID-only inbox snapshots with optional proof and validates each response', async () => {
    const cursor = 'a'.repeat(64)
    const page: TaskWatchResult = { ids: [id], more: false, cursor }
    const input: TaskWatchInput = { name, session, after: cursor, waitMs: 2000 }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(Response.json({ ...page, token }))
    const { tasks } = createToolBridgeClient({ baseUrl, sk, fetcher })
    expect(await tasks.watch({ name })).toEqual(page)
    expect(await tasks.watch(input)).toEqual(page)
    const [url, init] = fetcher.mock.calls[1]!
    expect(url).toBe(baseUrl + '/~tasks/watch')
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' })
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + sk)
    expect(JSON.parse(String(init?.body))).toEqual({ ...input, session: proof })
    await expect(tasks.watch(input)).rejects.toMatchObject({ kind: 'protocol', message: expect.not.stringContaining(token) })
    await expect(tasks.watch({ ...input, name: 'other' })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(createToolBridgeClient({ baseUrl: 'http://untrusted.test', sk, fetcher }).tasks.watch(input))
      .rejects.toMatchObject({ kind: 'invalid' })
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('cancels a pending inbox wait without retrying it', async () => {
    const controller = new AbortController()
    const fetcher = vi.fn<typeof fetch>(async (_, init) => {
      controller.abort()
      init?.signal?.throwIfAborted()
      throw new Error('Signal was not forwarded')
    })
    const { tasks } = createToolBridgeClient({ baseUrl, sk, fetcher })
    await expect(tasks.watch({ name, after: 'a'.repeat(64), waitMs: 30_000 }, { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('validates identity, origin and request shape before touching the network', async () => {
    const fetcher = vi.fn()
    const resolve = vi.fn(() => sk)
    const client = createToolBridgeClient({ baseUrl, sk: resolve, fetcher })
    expect(() => parseAgentSession({ ...session, keyId })).toThrowError(expect.objectContaining({
      code: 'invalid_argument', message: expect.not.stringContaining(token),
    }))
    const unrelated = { ...session, keyId }
    await expect(client.agents.heartbeat(unrelated)).rejects.toMatchObject({ kind: 'invalid' })
    await expect(client.tasks.claim({ id, session: { ...proof, token: '' } })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(client.tasks.create({ ...task, version: undefined })).rejects.toMatchObject({ kind: 'invalid' })
    for (const badOrigin of ['http://example.test', 'https://example.test/path', 'http://127.1']) {
      const blocked = createToolBridgeClient({ baseUrl: badOrigin, sk: resolve, fetcher })
      await expect(blocked.tasks.complete(finish)).rejects.toMatchObject({ kind: 'invalid' })
      await expect(blocked.agents.open({ name })).rejects.toMatchObject({ kind: 'invalid' })
    }
    expect(resolve).not.toHaveBeenCalled()
    await expect(createToolBridgeClient({ baseUrl, fetcher }).agents.list()).rejects.toMatchObject({ status: 401 })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('can recover a lost receipt with the same UUIDs in another spelling', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('lost receipt'))
      .mockResolvedValueOnce(Response.json(done))
    const { tasks } = createToolBridgeClient({ baseUrl, sk, fetcher })
    await expect(tasks.create(task)).rejects.toMatchObject({ kind: 'network' })
    const result = await tasks.create({
      ...task, requestId: task.requestId.toUpperCase(), to: 'session://reviewer/' + sessionId.toUpperCase(),
    })
    expect(result).toEqual(done)
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([task, task])
  })

  it('rejects unrelated profiles, sessions, tasks and receipts before they are used', async () => {
    const responses = [
      { ...profile, name: 'other', uri: 'agent://other' }, { ...session, sessionId: id }, { ...pending, id: keyId },
      { ...pending, requestId: keyId }, { ...pending, version: 'wrong' }, { ...done, report: 'wrong' }, { ...done, token },
      { ...done, state: 'declined' }, pending,
    ]
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()))
    const { agents, tasks } = createToolBridgeClient({ baseUrl, sk, fetcher })
    await expect(agents.register({ name })).rejects.toMatchObject({ kind: 'protocol' })
    await expect(agents.heartbeat(proof)).rejects.toMatchObject({ kind: 'protocol' })
    await expect(tasks.get({ id })).rejects.toMatchObject({ kind: 'protocol' })
    await expect(tasks.create(task)).rejects.toMatchObject({ kind: 'protocol' })
    await expect(tasks.create(task)).rejects.toMatchObject({ kind: 'protocol' })
    await expect(tasks.complete(finish)).rejects.toMatchObject({ kind: 'protocol' })
    await expect(tasks.get({ id })).rejects.toMatchObject({ kind: 'protocol', message: expect.not.stringContaining(token) })
    await expect(tasks.complete(finish)).rejects.toMatchObject({ kind: 'protocol' })
    await expect(tasks.cancel({ id })).rejects.toMatchObject({ kind: 'protocol' })
  })

  it('does not retry a lost delivery or return server diagnostics containing private material', async () => {
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new TypeError(token))
      .mockResolvedValueOnce(Response.json({ code: 'conflict', message: token, retryable: false }, { status: 409 }))
    const { tasks } = createToolBridgeClient({ baseUrl, sk, fetcher })
    await expect(tasks.complete(finish)).rejects.toMatchObject({ kind: 'network', message: expect.not.stringContaining(token) })
    await expect(tasks.complete(finish)).rejects.toMatchObject({
      code: 'conflict', status: 409, message: expect.not.stringContaining(token),
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
