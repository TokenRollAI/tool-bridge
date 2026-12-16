import {
  chmodSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { type AgentProfile, type AgentSession, type AgentTask } from '@tool-bridge/sdk/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clientForTarget, resetFetch, setFetch } from '../src/http'
import { openTaskProject } from '../src/project/client'
import { subscribeInbox } from '../src/commands/watch'
import { ProjectFiles } from '../src/project/files'
import { runMain } from '../src/main'

const origin = 'https://gateway.example'
const key = 'tbk_collaboration_fixture'
const name = 'reviewer'
const uri = 'agent://' + name
const sessionId = randomUUID()
const token = 'r'.repeat(43)
const otherToken = 'z'.repeat(43)
const sessionUri = `session://${name}/${sessionId}`
const expiresAt = new Date(Date.now() + 3600_000).toISOString()
const session = { name, sessionId, token, expiresAt } satisfies AgentSession
const proof = { name, sessionId, token }
const profile = {
  name, uri, id: randomUUID(), keyId: randomUUID(), description: '只读评审', presence: 'online',
  sessions: [{ id: sessionId, uri: sessionUri, expiresAt }],
} satisfies AgentProfile
const createdAt = new Date().toISOString()
const task: AgentTask = {
  id: randomUUID(), to: uri, recipientId: profile.id, senderId: randomUUID(),
  requestId: randomUUID(), instruction: '请核对改动', state: 'pending',
  createdAt, expiresAt, updatedAt: createdAt,
}
const claimed: AgentTask = { ...task, state: 'claimed', claimantId: sessionId }
const previousExit = process.exitCode
let home: string
let file: string

function mock(...responses: unknown[]) {
  const fetcher = vi.fn<typeof fetch>(async () => {
    const next = responses.shift()
    if (next instanceof Error) throw next
    if (next === undefined) throw new Error('Unexpected request')
    return next instanceof Response ? next : Response.json(next)
  })
  setFetch(fetcher)
  return fetcher
}

async function invoke(...args: string[]) {
  process.exitCode = 0
  const out = vi.mocked(process.stdout.write)
  const err = vi.mocked(process.stderr.write)
  out.mockClear()
  err.mockClear()
  const result = await runMain(args, { from: 'user' })
  const stdout = out.mock.calls.map(([s]) => String(s)).join('')
  const stderr = err.mock.calls.map(([s]) => String(s)).join('')
  for (const secret of [key, token, otherToken]) expect(stdout + stderr).not.toContain(secret)
  expect(process.exitCode).toBe(result.ok ? 0 : 1)
  return { ...result, stdout, stderr }
}

async function json(...args: string[]) {
  const result = await invoke(...args, '--json')
  expect(result.stderr).toBe('')
  return JSON.parse(result.stdout)
}

function requests(fetcher: ReturnType<typeof mock>) {
  return fetcher.mock.calls.map(([url, init]) => {
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + key)
    expect(String(url)).toMatch(/^https:\/\/gateway\.example\/~(agents|tasks)\/[a-z]+$/)
    return [String(url).slice(origin.length), JSON.parse(String(init?.body))]
  })
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb-collab-'))
  file = join(home, 'window.json')
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'config'))
  vi.stubEnv('TB_BASE_URL', origin)
  vi.stubEnv('TB_SK', key)
  vi.stubEnv('TB_AGENT_SESSION_FILE', undefined)
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  mock()
})

afterEach(() => {
  process.exitCode = previousExit
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  resetFetch()
  rmSync(home, { force: true, recursive: true })
})

describe('registered agents and session files', () => {
  it('registers and lists with global flags at root, group and leaf, including exact names and paging', async () => {
    const page = { items: [profile], cursor: 'reviewer' }
    const fetcher = mock(profile, page, { items: [profile] })
    expect(JSON.parse((await invoke('--json', 'agent', 'register', name, '--description', profile.description)).stdout)).toEqual(profile)
    expect(JSON.parse((await invoke('agent', '--json', 'ls', '--limit', '1', '--cursor', 'docs')).stdout)).toEqual(page)
    expect(await json('agent', 'ls', '--name', name)).toEqual({ items: [profile] })
    expect(requests(fetcher)).toEqual([
      ['/~agents/register', { name, description: profile.description }],
      ['/~agents/list', { cursor: 'docs', limit: 1 }],
      ['/~agents/list', { name }],
    ])
  })

  it('keeps a distinct file per window and renews or closes only the requested session', async () => {
    const other = join(home, 'sessions', 'second.json')
    const second = { ...session, sessionId: randomUUID(), token: otherToken }
    const renewed = { ...session, expiresAt: new Date(Date.now() + 5400_000).toISOString() }
    const fetcher = mock(session, second, renewed, { closed: true })
    vi.stubEnv('TB_AGENT_SESSION_FILE', file)
    expect(await json('agent', 'open', name)).toEqual({ name, sessionId, uri: sessionUri, expiresAt })
    const first = readFileSync(file, 'utf8')
    expect(first).toContain(token)
    expect(first).not.toContain(key)
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(await json('agent', 'open', name)).toMatchObject({ ok: false, code: 'conflict' })
    expect(readFileSync(file, 'utf8')).toBe(first)
    expect(await json('agent', 'open', name, '--session-file', other)).toMatchObject({ sessionId: second.sessionId })
    expect(await json('agent', 'heartbeat')).toMatchObject({ sessionId, expiresAt: renewed.expiresAt })
    expect(readFileSync(file, 'utf8')).toContain(renewed.expiresAt)
    expect(await json('agent', 'close')).toEqual({ closed: true })
    expect(existsSync(file)).toBe(false)
    expect(readFileSync(other, 'utf8')).toContain(otherToken)
    expect(requests(fetcher)).toEqual([
      ['/~agents/open', { name }], ['/~agents/open', { name }], ['/~agents/heartbeat', proof], ['/~agents/close', proof],
    ])
  })

  it('does not send proof to another origin or from a different login, even with a matching owner', async () => {
    const fetcher = mock(session)
    vi.stubEnv('TB_AGENT_SESSION_FILE', file)
    await json('agent', 'open', name)
    vi.stubEnv('TB_BASE_URL', 'https://other.example')
    expect(await json('agent', 'heartbeat')).toMatchObject({ code: 'permission_denied' })
    vi.stubEnv('TB_BASE_URL', origin)
    vi.stubEnv('TB_SK', 'tbk_another')
    expect(await json('task', 'claim', task.id)).toMatchObject({ code: 'permission_denied' })
    expect(await json('agent', 'close')).toMatchObject({ code: 'permission_denied' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(existsSync(file)).toBe(true)
  })

  it('will not replace an unrelated file that appeared while opening a session', async () => {
    const fetcher = mock()
    fetcher.mockImplementationOnce(async () => {
      writeFileSync(file, 'unrelated', { mode: 0o600 })
      return Response.json(session)
    })
    expect(await json('agent', 'open', name, '--session-file', file)).toMatchObject({ code: 'conflict' })
    expect(readFileSync(file, 'utf8')).toBe('unrelated')
  })

  it('will not renew or close the same file while another session change is pending', async () => {
    vi.stubEnv('TB_AGENT_SESSION_FILE', file)
    const fetcher = mock(session)
    await json('agent', 'open', name)
    const started = Promise.withResolvers<void>()
    const released = Promise.withResolvers<Response>()
    fetcher.mockImplementationOnce(async () => {
      started.resolve()
      return released.promise
    })
    const pending = runMain(['agent', 'heartbeat', '--json'], { from: 'user' })
    await started.promise
    try {
      expect(await json('agent', 'close')).toMatchObject({ code: 'conflict' })
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally {
      released.resolve(Response.json(session))
      expect(await pending).toEqual({ ok: true })
    }
    expect(readFileSync(file, 'utf8')).toContain(token)
  })

  it('keeps proof after failed heartbeats, invalid session replies and uncertain close outcomes', async () => {
    const fetcher = mock(session, Response.json({ code: 'permission_denied', message: token }, { status: 403 }),
      { ...session, sessionId: randomUUID(), token: otherToken }, new Error(token))
    vi.stubEnv('TB_AGENT_SESSION_FILE', file)
    await json('agent', 'open', name)
    const before = readFileSync(file)
    expect(await json('agent', 'heartbeat')).toMatchObject({ ok: false, code: 'permission_denied' })
    expect(await json('agent', 'heartbeat')).toMatchObject({ ok: false, outcome: 'unknown' })
    expect(await json('agent', 'close')).toMatchObject({ ok: false, outcome: 'unknown' })
    expect(readFileSync(file)).toEqual(before)
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it.skipIf(process.platform === 'win32')('refuses unsafe file types, permissions and damaged session data before dispatch', async () => {
    const fetcher = mock(session)
    vi.stubEnv('TB_AGENT_SESSION_FILE', file)
    chmodSync(home, 0o755)
    expect(await json('agent', 'open', name)).toMatchObject({ code: 'permission_denied' })
    chmodSync(home, 0o700)
    await json('agent', 'open', name)
    chmodSync(file, 0o644)
    expect(await json('agent', 'heartbeat')).toMatchObject({ code: 'permission_denied' })
    chmodSync(file, 0o600)
    const alias = join(home, 'alias.json')
    symlinkSync(file, alias)
    expect(await json('agent', 'close', '--session-file', alias)).toMatchObject({ code: 'permission_denied' })
    rmSync(alias)
    linkSync(file, alias)
    expect(await json('agent', 'heartbeat')).toMatchObject({ code: 'permission_denied' })
    rmSync(alias)
    writeFileSync(file, 'broken' + token)
    expect(await json('agent', 'close')).toMatchObject({ code: 'unavailable' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('never forwards session files as instructions, reports, or shared project text', async () => {
    const fetcher = mock(session)
    vi.stubEnv('TB_AGENT_SESSION_FILE', file)
    await json('agent', 'open', name)
    expect(await json('delegate', uri, '--instruction-file', file)).toMatchObject({ code: 'invalid_argument' })
    expect(await json('task', 'complete', task.id, '--report-file', file)).toMatchObject({ code: 'invalid_argument' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const files = new ProjectFiles(home)
    await expect(files.read('window.json')).rejects.toMatchObject({ code: 'invalid_argument' })
    await expect(files.edit('window.json', 'v1', [])).rejects.toMatchObject({ code: 'invalid_argument' })
    expect((await files.grep('token', 'window.json')).matches).toEqual([])
    const publicJson = JSON.stringify({ kind: 'example', session: {} })
    writeFileSync(join(home, 'data.json'), publicJson)
    expect((await files.read('data.json')).content).toBe(publicJson)
  })
})

describe('delegation receipts and claims', () => {
  it('preserves UTF-8 file contents, a versioned reference and exact session target', async () => {
    const instruction = '核验第 1 行。\n'
    const input = { instruction, requestId: task.requestId, to: sessionUri, reference: 'context://bridge/src/App.ts', version: 'v1' }
    const fetcher = mock({ ...task, ...input })
    const path = join(home, 'review.md')
    writeFileSync(path, instruction)
    expect(await json('delegate', sessionUri, '--instruction-file', path, '--request-id', input.requestId,
      '--reference', input.reference, '--revision', input.version)).toEqual({ ...task, ...input })
    expect(requests(fetcher)).toEqual([['/~tasks/create', input]])
  })

  it('reports the generated request ID after a lost receipt and never retries on its own', async () => {
    const fetcher = mock(new Error('network unavailable'))
    const result = await json('delegate', uri, task.instruction)
    expect(result).toMatchObject({ ok: false, outcome: 'unknown', kind: 'network' })
    expect(result.requestId).toMatch(/^[a-f0-9-]{36}$/)
    expect(result.hint).toContain('--request-id ' + result.requestId)
    expect(requests(fetcher)).toEqual([['/~tasks/create', { to: uri, instruction: task.instruction, requestId: result.requestId }]])
    mock({ ...task, requestId: result.requestId })
    expect(await json('delegate', uri, task.instruction, '--request-id', result.requestId)).toEqual({ ...task, requestId: result.requestId })
  })

  it('normalizes a caller-supplied UUID in the request and the receipt recovery hint', async () => {
    const fetcher = mock(new Error('network unavailable'))
    const requestId = '4a61e699-c0ad-47f6-bdda-3654c11bd489'
    const result = await json('delegate', uri, task.instruction, '--request-id', requestId.toUpperCase())
    expect(result.requestId).toBe(requestId)
    expect(result.hint).toContain('--request-id ' + requestId)
    expect(requests(fetcher)).toEqual([['/~tasks/create', { to: uri, instruction: task.instruction, requestId }]])
  })

  it('uses the right mailbox, shows an empty page cursor and retrieves or cancels by ID', async () => {
    const fetcher = mock({ items: [task] }, { items: [], cursor: 'next' }, task, { ...task, state: 'cancelled' })
    expect(await json('task', 'ls')).toEqual({ items: [task] })
    expect((await invoke('task', 'ls', '--box', 'sent', '--cursor', 'prev', '--limit', '1')).stdout).toContain('next cursor: next')
    expect(await json('task', 'get', task.id)).toEqual(task)
    expect(await json('task', 'cancel', task.id)).toMatchObject({ state: 'cancelled' })
    expect(requests(fetcher)).toEqual([
      ['/~tasks/list', { box: 'inbox' }], ['/~tasks/list', { box: 'sent', limit: 1, cursor: 'prev' }],
      ['/~tasks/get', { id: task.id }], ['/~tasks/cancel', { id: task.id }],
    ])
  })

  it.each([['complete', 'completed'], ['decline', 'declined']])('sends the proof only in claim and %s request bodies', async (action, state) => {
    const report = '已完成核验\n'
    const fetcher = mock(session, claimed, { ...claimed, state, report })
    const path = join(home, 'report.md')
    writeFileSync(path, report)
    await json('agent', 'open', name, '--session-file', file)
    expect(await json('task', 'claim', task.id, '--session-file', file)).toEqual(claimed)
    expect(await json('task', action, task.id, '--session-file', file, '--report-file', path)).toEqual({ ...claimed, state, report })
    expect(requests(fetcher)).toEqual([
      ['/~agents/open', { name }], ['/~tasks/claim', { id: task.id, session: proof }],
      ['/~tasks/' + action, { id: task.id, report, session: proof }],
    ])
  })

  it('sanitizes terminal control sequences without changing JSON', async () => {
    const instruction = '\x1b[2Jreview\x07\nagain'
    const item = { ...claimed, instruction, state: 'needs_review' }
    mock(item, item)
    const text = (await invoke('task', 'get', task.id)).stdout
    expect(text).toContain('needs_review')
    expect(text).toContain('review')
    expect(text).not.toContain('\x1b')
    expect(text).not.toContain('\x07')
    expect(await json('task', 'get', task.id)).toEqual(item)
  })

  it('rejects invalid combinations, unsafe gateways and missing proofs without dispatch', async () => {
    const fetcher = mock()
    for (const args of [
      ['agent', 'register', 'bad/path'], ['agent', 'ls', '--cursor', 'c', '--name', name],
      ['agent', 'ls', '--limit', '101'], ['agent', 'open', name], ['agent', 'heartbeat', '--session-file', '-'],
      ['agent', 'ls', '--base-url', 'http://other.example'], ['agent', 'close', '--session-file', file],
      ['delegate', 'context://bridge', 'review'], ['delegate', uri], ['delegate', uri, ' '],
      ['delegate', uri, 'review', '--instruction-file', 'a'], ['delegate', uri, 'review', '--revision', 'v1'],
      ['delegate', uri, 'review', '--reference', 'context://bridge'], ['delegate', uri, 'review', '--request-id', 'bad'],
      ['task', 'claim', task.id], ['task', 'ls', '--limit', '101'], ['task', 'ls', '--box', 'bad'],
      ['task', 'get', 'bad'], ['task', 'complete', task.id], ['task', 'decline', task.id, 'sorry', '--report-file', 'a'],
    ]) expect(await json(...args), args.join(' ')).toMatchObject({ ok: false })
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('device-verified reviews', () => {
  const project = { uri: 'device://mac/projects/bridge', revision: 'tb-project-v1:' + 'a'.repeat(64), bytes: 42, files: 2 }
  const hit = {
    kind: 'context', name: 'bridge', uri: 'context://bridge', deviceId: 'mac',
    path: 'device/mac/projects/bridge', project: true, presence: 'online',
  }
  const check = { action: 'check', project }
  const path = 'src/a.ts'
  const read = { action: 'read', content: 'ok\u001b[2J\n', revision: project.revision, version: 'v1' }
  const list = { action: 'list', entries: [{ name: 'src', kind: 'directory' }], truncated: false, revision: project.revision }
  const grep = { action: 'grep', matches: [{ line: 1, path, text: 'ok' }], truncated: false, revision: project.revision }

  it('resolves just one online project, never sends caller-supplied versions, and can replay using the precise address', async () => {
    const fetcher = mock({ state: 'found', partial: false, items: [hit] }, { ...task, project }, { ...task, project })
    const request = ['delegate', uri, task.instruction, '--request-id', task.requestId, '--project']
    expect(await json(...request, 'bridge')).toEqual({ ...task, project })
    expect(await json(...request, project.uri)).toEqual({ ...task, project })
    expect(fetcher).toHaveBeenCalledTimes(3)
    for (const [, init] of fetcher.mock.calls.slice(1)) {
      expect(JSON.parse(String(init?.body))).toEqual({
        to: uri, instruction: task.instruction, requestId: task.requestId, project: project.uri,
      })
    }
    expect(await json(...request, 'bridge', '--reference', hit.uri, '--revision', 'abc')).toMatchObject({ code: 'invalid_argument' })
    expect(fetcher).toHaveBeenCalledTimes(3)
    const ambiguous = mock({ state: 'ambiguous', partial: false, items: [hit, { ...hit, deviceId: 'win', path: 'device/win/projects/bridge' }] })
    expect(await json(...request, 'bridge')).toMatchObject({ code: 'conflict' })
    expect(ambiguous).toHaveBeenCalledTimes(1)
  })

  it('addresses the task, never a direct device command, with the private proof for this window', async () => {
    const fetcher = mock(session, check, list, grep, read, read, { ...read, content: token })
    vi.stubEnv('TB_AGENT_SESSION_FILE', file)
    await json('agent', 'open', name)
    expect(await json('task', 'check', task.id)).toEqual(check)
    expect((await invoke('task', 'ls-files', task.id)).stdout).toBe('src/\n')
    expect(await json('task', 'grep', task.id, 'ok', 'src', '--literal', '--ignore-case', '--limit', '5', '--glob', '*.ts')).toEqual(grep)
    expect((await invoke('task', 'read', task.id, path)).stdout).toBe('ok\n')
    expect(await json('task', 'read', task.id, path)).toEqual(read)
    expect(await json('task', 'read', task.id, path)).toMatchObject({ code: 'unavailable' })
    expect(await json('task', 'grep', task.id, 'x', '--limit', '201')).toMatchObject({ code: 'invalid_argument' })
    expect(await json('task', 'read', task.id, '../other')).toMatchObject({ ok: false })
    expect(requests(fetcher).slice(1)).toEqual([
      { action: 'check' }, { action: 'list', offset: 0 },
      { action: 'grep', offset: 0, pattern: 'ok', path: 'src', literal: true, ignoreCase: true, limit: 5, glob: '*.ts' },
      ...Array.from({ length: 3 }, () => ({ action: 'read', path })),
    ].map(action => ['/~tasks/review', { ...action, id: task.id, session: proof }]))
  })

  it('continues exact directory and search requests and rejects invalid offsets before dispatch', async () => {
    const fetcher = mock(session, { ...list, truncated: true, nextOffset: 501 }, { ...grep, truncated: true, nextOffset: 124 })
    vi.stubEnv('TB_AGENT_SESSION_FILE', file)
    await json('agent', 'open', name)
    expect((await invoke('task', 'ls-files', task.id, 'src', '--offset', '500', '--limit', '1')).stdout).toContain('--offset 501')
    expect(await json('task', 'grep', task.id, 'ok', 'src', '--offset', '123', '--literal')).toMatchObject({ nextOffset: 124 })
    for (const offset of ['-1', '2.1', '1e3', '9007199254740992']) {
      expect(await json('task', 'ls-files', task.id, '--offset', offset)).toMatchObject({ code: 'invalid_argument' })
    }
    expect(await json('task', 'ls-files', task.id, '--limit', '501')).toMatchObject({ code: 'invalid_argument' })
    expect(requests(fetcher).slice(1)).toEqual([
      ['/~tasks/review', { session: proof, id: task.id, action: 'list', path: 'src', offset: 500, limit: 1 }],
      ['/~tasks/review', { session: proof, id: task.id, action: 'grep', path: 'src', offset: 123, pattern: 'ok', literal: true }],
    ])
  })

  it('refuses a changed device, stale response or write in the Pi extension with no fallback', async () => {
    const access = { id: task.id, session: proof, revision: project.revision }
    const target = { baseUrl: origin, sk: key }
    const fetcher = mock(check, check, list, read, grep, { ...read, revision: 'tb-project-v1:' + 'b'.repeat(64) })
    await expect(openTaskProject(target, access, { path: 'device/pc/projects/bridge', revision: project.revision })).rejects.toMatchObject({ code: 'conflict' })
    const client = await openTaskProject(target, access, { path: project.uri, revision: project.revision })
    expect(client.info).toMatchObject({ commands: [], editable: false })
    expect(await client.list('.')).toEqual(list)
    expect(await client.read(path)).toEqual(read)
    expect(await client.grep('ok', '.', {})).toEqual(grep)
    await expect(client.read(path)).rejects.toMatchObject({ code: 'conflict' })
    await expect(client.edit(path, 'v1', [])).rejects.toMatchObject({ code: 'permission_denied' })
    await expect(client.run('node --test')).rejects.toMatchObject({ code: 'permission_denied' })
    expect(requests(fetcher).map(([route]) => route)).toEqual(Array(6).fill('/~tasks/review'))
  })
})

describe('inbox subscription', () => {
  const cursor = 'a'.repeat(64)
  const pending = { ids: [task.id], more: false, cursor }
  it('emits one IDs-only JSON line, and can reuse an existing private window', async () => {
    const fetcher = mock(session, pending)
    await json('agent', 'open', name, '--session-file', file)
    const before = process.listenerCount('SIGINT')
    const result = await invoke('agent', 'watch', name, '--once', '--session-file', file, '--json')
    expect(result.stdout).toBe(JSON.stringify({ type: 'task.pending', ids: pending.ids, more: false }) + '\n')
    expect(process.listenerCount('SIGINT')).toBe(before)
    expect(requests(fetcher)[1]).toEqual(['/~tasks/watch', { name, session: proof, waitMs: 0 }])
  })

  it('keeps stream failures on stderr and never launches an unspecific host', async () => {
    const fetcher = mock()
    for (const args of [['--codex', 'reviewer'], ['--pi'], ['--pi', '--codex', randomUUID()]]) {
      const result = await invoke('agent', 'watch', name, ...args, '--json')
      expect(result.ok).toBe(false)
      expect(result.stdout).toBe('')
      expect(JSON.parse(result.stderr).code).toBe('invalid_argument')
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('deduplicates repeated snapshots, drains changes, and stops on cancellation', async () => {
    const second = randomUUID()
    const updated = { ...pending, cursor: 'b'.repeat(64), ids: [second, task.id] }
    const fetcher = mock(pending, pending, updated)
    const controller = new AbortController()
    const notifications: string[][] = []
    await subscribeInbox(clientForTarget({ baseUrl: origin, sk: key }), { name, waitMs: 2000 },
      controller.signal, false, async (ids) => {
        notifications.push(ids)
        if (ids[0] === second) controller.abort()
      })
    expect(notifications).toEqual([[task.id], [second]])
    expect(requests(fetcher)).toEqual([
      ['/~tasks/watch', { name, waitMs: 2000 }],
      ['/~tasks/watch', { name, waitMs: 2000, after: cursor }],
      ['/~tasks/watch', { name, waitMs: 2000, after: cursor }],
    ])
  })

  it('retries interrupted reads but never replays an unconfirmed delivery', async () => {
    const fetcher = mock(new Error('transport went away'), pending)
    const deliver = vi.fn(async () => {
      throw new Error('unknown delivery')
    })
    await expect(subscribeInbox(clientForTarget({ baseUrl: origin, sk: key }), { name, waitMs: 1000 },
      new AbortController().signal, false, deliver)).rejects.toThrow('unknown delivery')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(deliver).toHaveBeenCalledTimes(1)
  })
})

describe('personal work by goal', () => {
  const goal = 'Review deployment'
  const id = task.id
  const pending = { id, goal, to: uri, state: 'pending', decision: 'open', updatedAt: createdAt }
  const completed = { ...pending, state: 'completed' }
  const empty = { items: [], revision: 0, observedAt: expiresAt, unavailable: 0 }
  const current = { ...empty, revision: 2, items: [completed] }
  const read = ['/~tasks/work', {}]

  it('groups by goal and filters attention without counting unseen tasks or exposing detail in counts', async () => {
    const active = { ...pending, id: randomUUID(), goal: 'Draft rollout' }
    const snapshot = {
      ...current, unavailable: 1,
      items: [active, completed, { ...pending, id: randomUUID(), followAt: expiresAt }],
    }
    const fetcher = mock(snapshot, snapshot, snapshot, snapshot)
    const counts = { total: 2, attention: 1, active: 1, accepted: 0, closed: 0 }
    expect(await json('work', 'ls', '--attention')).toMatchObject({
      counts, revision: 2, unavailable: 1,
      goals: [{ goal, status: 'attention', items: [{ reason: 'due' }, { id, reason: 'review' }] }],
    })
    expect(await json('work', 'ls', '--counts-only')).toEqual({
      scope: 'account', observedAt: expiresAt, unavailable: 1, counts,
    })
    const detail = (await invoke('work', 'ls')).stdout
    expect(detail).toContain('Incomplete')
    expect(detail).toContain('tb task get ' + id)
    expect(detail).toContain(active.goal)
    expect((await invoke('work', 'ls', '--counts-only', '--attention')).stdout).not.toMatch(/Review deployment|Draft rollout|reviewer|tb task get|revision/)
    expect(requests(fetcher)).toEqual([read, read, read, read])
  })

  it('uses CAS for tracking, normalizes offset times and distinguishes preserve, clear and untrack', async () => {
    const ids = [id, randomUUID()]
    const items = ids.map(id => ({ ...pending, id }))
    const first = { ...empty, revision: 1, items: items.map(item => ({ ...item, followAt: '2026-07-01T02:00:00.000Z' })) }
    const second = { ...first, revision: 2 }
    const third = { ...empty, revision: 3, items }
    const hidden = { ...third, items: [pending], unavailable: 1 }
    const fetcher = mock(empty, first, first, second, second, third, hidden, { ...empty, revision: 4 })
    const track = { action: 'track', ids, goal }
    expect(await json('work', 'track', goal, ...ids, '--follow-at', '2026-07-01T10:00:00+08:00', '--if-revision', '0')).toMatchObject({ revision: 1 })
    expect(await json('work', 'track', goal, ...ids)).toMatchObject({ revision: 2 })
    expect(await json('work', 'track', goal, ...ids, '--clear-follow')).toMatchObject({ revision: 3 })
    expect(await json('work', 'untrack', ...ids)).toMatchObject({ revision: 4, goals: [] })
    expect(requests(fetcher)).toEqual([
      read, ['/~tasks/organize', { ...track, revision: 0, followAt: '2026-07-01T02:00:00.000Z' }],
      read, ['/~tasks/organize', { ...track, revision: 1 }],
      read, ['/~tasks/organize', { ...track, revision: 2, followAt: null }],
      read, ['/~tasks/organize', { action: 'untrack', revision: 3, ids }],
    ])
  })

  it('binds the verdict to the visible task state and update, with no write on stale or missing observations', async () => {
    const accepted = { ...completed, decision: 'accepted', decidedAt: expiresAt }
    const fetcher = mock(current, { ...current, items: [accepted], revision: 3 }, current, empty, current)
    const args = ['work', 'review', id, 'accepted']
    expect(await json(...args, '--if-revision', '2')).toMatchObject({ counts: { accepted: 1 } })
    expect(await json(...args, '--if-revision', '0')).toMatchObject({ code: 'conflict', hint: expect.stringContaining('tb work ls') })
    expect(await json(...args)).toMatchObject({ code: 'not_found' })
    expect(await json('work', 'review', id, 'checked')).toMatchObject({ code: 'invalid_argument' })
    expect(requests(fetcher)).toEqual([
      read, ['/~tasks/organize', { action: 'review', revision: 2, id, state: 'completed', updatedAt: createdAt, decision: 'accepted' }],
      read, read, read,
    ])
  })

  it('requires manual verification after concurrent changes or missing receipts and never retries a write', async () => {
    const conflict = Response.json({ code: 'conflict', message: 'private error', retryable: false }, { status: 409 })
    const timeout = Response.json({ code: 'unavailable', message: 'private error', retryable: true }, { status: 504 })
    for (const reply of [conflict, timeout, new Error('private error'), current]) {
      const fetcher = mock(current, reply)
      const result = await json('work', 'review', id, 'changes')
      expect(result).toMatchObject(reply === conflict ? { code: 'conflict' } : { outcome: 'unknown' })
      expect(result.retryable).not.toBe(true)
      expect(result.hint).toContain('tb work ls')
      expect(result.hint).toContain('tb task get ' + id)
      expect(JSON.stringify(result)).not.toContain('private error')
      expect(fetcher).toHaveBeenCalledTimes(2)
    }
  })

  it('requires confirmation of the exact visible set before forgetting hidden follow-ups', async () => {
    const listed = { ...current, unavailable: 1 }
    const swapped = { ...listed, items: [{ ...completed, id: randomUUID() }] }
    const fetcher = mock(listed, listed, swapped, listed, { ...current, revision: 3 })
    const args = ['work', 'clear-unavailable', '--if-revision', '2']
    expect(await json(...args, '--confirm', '0')).toMatchObject({ code: 'invalid_argument' })
    expect(await json('work', 'ls', '--counts-only')).not.toHaveProperty('clearApproval')
    const { clearApproval } = await json('work', 'ls')
    expect(clearApproval).toMatch(/^[a-f0-9]{64}$/)
    expect(await json(...args, '--confirm', clearApproval)).toMatchObject({ code: 'conflict' })
    expect(await json(...args, '--confirm', clearApproval)).toMatchObject({ revision: 3, unavailable: 0 })
    expect(requests(fetcher)).toEqual([read, read, read, read, ['/~tasks/organize', {
      action: 'clearUnavailable', revision: 2, keep: [id],
    }]])
  })

  it('distinguishes failed reads from lost receipts and can reopen a decision without printing other goals', async () => {
    const accepted = { ...completed, decision: 'accepted', decidedAt: expiresAt }
    const fetcher = mock(new Error('private failure'), { ...current, items: [accepted] }, { ...current, revision: 3 })
    const args = ['work', 'review', id, 'open']
    const failure = await json(...args)
    expect(failure.error).toContain('No change was sent')
    expect(failure.outcome).toBeUndefined()
    const receipt = await invoke(...args)
    expect(receipt.stdout).toContain('Decision saved · open')
    expect(receipt.stdout).not.toContain(goal)
    expect(requests(fetcher)).toEqual([read, read, ['/~tasks/organize', {
      action: 'review', revision: 2, id, state: 'completed', updatedAt: createdAt, decision: 'open',
    }]])
  })

  it('rejects conflicting flags, missing zones, bad revisions, duplicate IDs and sensitive labels before fetching', async () => {
    const fetcher = mock()
    const track = ['work', 'track', goal, id]
    for (const args of [
      [...track, '--follow-at', expiresAt, '--clear-follow'], [...track, '--follow-at', '2026-07-01T10:00:00'],
      [...track, '--if-revision', '-1'], [...track, '--if-revision', '1e2'], [...track, '--if-revision', '9007199254740992'],
      [...track, id], ['work', 'track', key, id], ['work', 'track', 'https://example.org', id],
      ['work', 'review', id, 'completed'], ['work', 'untrack', 'bad-id'],
    ]) expect(await json(...args)).toMatchObject({ ok: false })
    expect(fetcher).not.toHaveBeenCalled()
  })
})
