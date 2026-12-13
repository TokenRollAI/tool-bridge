import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod/v4'
import {
  agentInputs, type AgentListInput, type AgentProfile, type AgentRegisterInput, agentResults, type AgentSession,
  type AgentTask, fixedControlPlaneOpenApi, parseAgentTarget, type ProjectReview, projectReviewSchema,
  projectUriSchema, type SessionProof, type TaskCreateInput, taskInputs, type TaskListInput, taskResults,
  type TaskReviewInput, type TaskReviewResult, type TaskWatchInput, type TaskWatchResult,
} from '../../src/protocol/public'

const name = 'reviewer'
const id = 'e13040fe-336e-40b0-ae12-3fe82977bb72'
const sessionId = 'f808597e-cf7d-4c94-a5cf-42401130710c'
const token = 's'.repeat(43)
const expiresAt = '2026-12-23T10:19:28Z'
const uri = 'session://reviewer/' + sessionId
const publicSession = { id: sessionId, uri, expiresAt }
const proof = { name, sessionId, token }
const to = 'agent://reviewer'
const profile: AgentProfile = { id, name, keyId: sessionId, uri: to, description: '', presence: 'online', sessions: [publicSession] }
const input = { to, requestId: id, instruction: '评审 project\n只读检查 📘' }
const receipt = { ...input, id, recipientId: id, senderId: sessionId, createdAt: expiresAt, updatedAt: expiresAt, expiresAt }
const revision = 'tb-project-v1:' + 'ab'.repeat(32)
const project: ProjectReview = { uri: 'device://work_mac/projects/bridge-v2', revision, files: 1, bytes: 8 }

describe('collaboration wire', () => {
  it('keeps portable types aligned with runtime schemas', () => {
    expectTypeOf(agentInputs.register.parse).returns.toEqualTypeOf<AgentRegisterInput>()
    expectTypeOf(agentInputs.list.parse).returns.toEqualTypeOf<AgentListInput>()
    expectTypeOf(agentInputs.close.parse).returns.toEqualTypeOf<SessionProof>()
    expectTypeOf(agentResults.open.parse).returns.toEqualTypeOf<AgentSession>()
    expectTypeOf(agentResults.register.parse).returns.toEqualTypeOf<AgentProfile>()
    expectTypeOf(taskInputs.list.parse).returns.toEqualTypeOf<TaskListInput>()
    expectTypeOf(taskInputs.watch.parse).returns.toEqualTypeOf<TaskWatchInput>()
    expectTypeOf(taskResults.watch.parse).returns.toEqualTypeOf<TaskWatchResult>()
    expectTypeOf(taskInputs.create.parse).returns.toEqualTypeOf<TaskCreateInput>()
    expectTypeOf(taskResults.create.parse).returns.toEqualTypeOf<AgentTask>()
    expectTypeOf(projectReviewSchema.parse).returns.toEqualTypeOf<ProjectReview>()
    expectTypeOf(taskInputs.review.parse).returns.toEqualTypeOf<TaskReviewInput>()
    expectTypeOf(taskResults.review.parse).returns.toEqualTypeOf<TaskReviewResult>()
  })

  it('accepts exact role and session addresses without URL normalization', () => {
    expect(parseAgentTarget(to)).toEqual({ name })
    expect(parseAgentTarget(uri)).toEqual({ name, sessionId })
    for (const value of ['reviewer', 'agent://Reviewer', 'agent://reviewer/x', 'agent://%72eviewer',
      'agent://user@reviewer', 'agent://reviewer#one', 'session://reviewer', uri + '?secret', uri + '/', 'session://reviewer/' + '-'.repeat(36)]) {
      expect(() => parseAgentTarget(value)).toThrowError(expect.objectContaining({ code: 'invalid_argument' }))
      expect(taskInputs.create.safeParse({ ...input, to: value }).success).toBe(false)
      expect(taskResults.create.safeParse({ ...receipt, to: value, state: 'pending' }).success).toBe(false)
    }
  })

  it('normalizes UUID spelling before idempotency, lookups and session binding, while preserving case-sensitive data', () => {
    const uppercaseId = id.toUpperCase()
    const target = 'session://reviewer/' + sessionId.toUpperCase()
    const mixedProof = { ...proof, sessionId: sessionId.toUpperCase(), token: 'AbC'.repeat(14) + 'x' }
    expect(parseAgentTarget(target)).toEqual({ name, sessionId })
    expect(taskInputs.create.parse({ ...input, to: target, requestId: uppercaseId })).toEqual({ ...input, to: uri })
    expect(taskInputs.get.parse({ id: uppercaseId })).toEqual({ id })
    expect(taskInputs.claim.parse({ id: uppercaseId, session: mixedProof })).toEqual({
      id, session: { ...proof, token: mixedProof.token },
    })
    expect(taskInputs.create.safeParse({ ...input, to: target.replace('reviewer', 'Reviewer') }).success).toBe(false)
    expect(z.toJSONSchema(taskInputs.create, { io: 'input' }).properties?.requestId).toMatchObject({ format: 'uuid' })
  })

  it('never takes a public session ID as proof, or a private field as public metadata', () => {
    expect(agentInputs.open.parse({ name })).toEqual({ name })
    expect(agentInputs.register.safeParse({ name, keyId: id }).success).toBe(false)
    expect(agentResults.register.parse(profile)).toEqual(profile)
    expect(agentResults.register.parse({ ...profile, presence: 'offline', sessions: [] }).sessions).toEqual([])
    for (const change of [
      { token }, { sessions: [{ ...publicSession, token }] }, { presence: 'offline' }, { name: 'other' },
      { sessions: [publicSession, publicSession] }, { sessions: [{ ...publicSession, id }] },
    ]) expect(agentResults.register.safeParse({ ...profile, ...change }).success).toBe(false)
    expect(agentInputs.heartbeat.parse(proof)).toEqual(proof)
    expect(agentResults.heartbeat.parse({ ...proof, expiresAt })).toEqual({ ...proof, expiresAt })
    for (const value of [publicSession, { name, sessionId }, { ...proof, expiresAt }, { ...proof, token: 'abc' }]) {
      expect(taskInputs.claim.safeParse({ id, session: value }).success).toBe(false)
      expect(agentInputs.heartbeat.safeParse(value).success).toBe(false)
    }
  })

  it('requires a complete versioned resource or neither field, with no sender overrides', () => {
    expect(taskInputs.create.parse(input)).toEqual(input)
    for (const reference of ['context://bridge/src/Price.ts', 'tool://build/run', 'device://mac', to, 'skill://team/review']) {
      const request = { ...input, reference, version: 'sha-42' }
      expect(taskInputs.create.parse(request)).toEqual(request)
    }
    for (const change of [{ senderId: id }, { recipientId: id }, { requestId: '' }, { instruction: '  ' },
      { instruction: 'x'.repeat(4001) }, { version: 'v' }, { reference: to }, { reference: to, version: '' },
      { reference: uri, version: 'v' }, { reference: 'x', version: 'v' }, { reference: 'context://repo/..', version: 'v' }]) {
      expect(taskInputs.create.safeParse({ ...input, ...change }).success).toBe(false)
    }
    expect(taskInputs.list.safeParse({ box: 'all' }).success).toBe(false)
    expect(taskInputs.list.safeParse({ box: 'inbox', limit: 101 }).success).toBe(false)
    expect(agentInputs.list.safeParse({ limit: 0 }).success).toBe(false)
  })

  it('accepts canonical project URIs without normalizing aliases', () => {
    const longest = 'device://' + 'a'.repeat(512 - 'device:///projects/x'.length) + '/projects/x'
    for (const value of [project.uri, 'device://_mac.local/projects/0_1.a-b', longest]) {
      expect(projectUriSchema.parse(value)).toBe(value)
    }
    for (const value of [
      longest + 'x', 'device://./projects/x', 'device://../projects/x', 'device://mac/projects/.',
      'device://mac/projects/..', 'device://mac/projects/' + 'a'.repeat(64), 'device://mac/projects/_p',
      'device://mac/projects/X', 'device://Mac/projects/x', 'DEVICE://mac/projects/x', 'device://mac/projects/x/',
      'device://mac/projects/x/y', 'device://mac/projects/%78', 'device://mac/projects/x?a', 'device://mac/projects/x#',
      'device://u@mac/projects/x', 'device://mac:443/projects/x', 'device://mac/projects/x\ud800',
    ]) expect(taskInputs.create.safeParse({ ...input, project: value }).success).toBe(false)
  })

  it('keeps device-verified projects distinct from manual references across MCP and task receipts', () => {
    const request = { ...input, project: project.uri }
    const response = { ...receipt, state: 'pending', project }
    expect(taskInputs.create.parse(request)).toEqual(request)
    expect(taskResults.create.parse(response)).toEqual(response)
    const mcp = taskInputs.create.safeExtend({ action: z.literal('create') })
    expect(mcp.parse({ ...request, action: 'create' }).project).toBe(project.uri)
    for (const extra of [{ reference: to }, { version: revision }, { reference: to, version: revision }]) {
      expect(taskInputs.create.safeParse({ ...request, ...extra }).success).toBe(false)
      expect(taskResults.get.safeParse({ ...response, ...extra }).success).toBe(false)
      expect(mcp.safeParse({ ...request, ...extra, action: 'create' }).success).toBe(false)
    }
    expect(taskInputs.create.safeParse({ ...input, project }).success).toBe(false)
    expect(taskResults.get.safeParse({ ...response, project: project.uri }).success).toBe(false)
    for (const change of [
      { token }, { uri: to }, { files: -1 }, { files: 1.5 }, { bytes: 2 ** 53 }, { revision: revision + '0' },
      { revision: revision.slice(1) }, { revision: revision.replace('ab', 'AB') },
    ]) expect(taskResults.list.safeParse({ items: [{ ...response, project: { ...project, ...change } }] }).success).toBe(false)
  })

  it('limits a claimed task to read-only review actions with proof and no caller-supplied binding', () => {
    const claim = { id, session: proof }
    const grep = { action: 'grep', pattern: '📘', literal: true, ignoreCase: false, limit: 200, glob: '*.md' }
    for (const action of [{ action: 'check' }, { action: 'list' }, { action: 'read', path: 'README.md' }, grep]) {
      const request = { ...claim, ...action }
      expect(taskInputs.review.parse(request)).toEqual(request)
      for (const extra of [{ binding: id }, { revision }, { project }, { session: { sessionId } }]) {
        expect(taskInputs.review.safeParse({ ...request, ...extra }).success).toBe(false)
      }
    }
    for (const change of [
      { action: 'run' }, { action: 'edit' }, { action: 'check', path: '.' }, { action: 'read' },
      { action: 'list', path: '../outside' }, { action: 'read', path: '/tmp' }, { action: 'list', path: 'x'.repeat(4097) },
      { ...grep, limit: 201 }, { ...grep, pattern: '\ud800' }, { ...grep, pattern: 'x'.repeat(2049) }, { ...grep, pattern: 'x\ny' },
      { ...grep, glob: '!*.md' }, { ...grep, glob: 'x'.repeat(513) },
    ]) expect(taskInputs.review.safeParse({ ...claim, ...change }).success).toBe(false)
  })

  it('makes paging opt-in with safe offsets and operation-specific limits in OpenAPI and on the wire', () => {
    const auth = { id, session: proof }
    const schemas = fixedControlPlaneOpenApi.components.schemas
    for (const [query, maximum] of [[{ action: 'list' }, 500], [{ action: 'grep', pattern: 'a' }, 200]] as const) {
      const input = { ...auth, ...query }
      expect(taskInputs.review.parse(input)).toStrictEqual(input)
      for (const offset of [0, Number.MAX_SAFE_INTEGER]) {
        const page = { ...input, offset, limit: maximum }
        expect(taskInputs.review.parse(page)).toEqual(page)
      }
      for (const patch of [{ offset: -1 }, { offset: 1.1 }, { offset: 2 ** 53 }, { offset: '0' },
        { limit: maximum + 1 }, { limit: 1.1 }, { limit: 0 }, { nextOffset: 2 }]) {
        expect(taskInputs.review.safeParse({ ...input, ...patch }).success).toBe(false)
      }
      const action = { const: query.action }
      expect(schemas.TaskReviewInput).toMatchObject({ oneOf: expect.arrayContaining([
        expect.objectContaining({ properties: expect.objectContaining({
          action: expect.objectContaining(action),
          offset: expect.objectContaining({ type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
          limit: expect.objectContaining({ type: 'integer', minimum: 1, maximum }),
        }) }),
      ]) })
      expect(schemas.TaskReviewResult).toMatchObject({ oneOf: expect.arrayContaining([
        expect.objectContaining({ properties: expect.objectContaining({
          action: expect.objectContaining(action),
          nextOffset: expect.objectContaining({ type: 'integer', exclusiveMinimum: 0 }),
        }) }),
      ]) })
    }
    expect(taskInputs.review.safeParse({ ...auth, action: 'read', path: 'a', offset: 0 }).success).toBe(false)
    expect(taskInputs.review.safeParse({ ...auth, action: 'check', limit: 1 }).success).toBe(false)
  })

  it('only advertises a continuation after returning results and indicating more work', () => {
    for (const rows of [
      { action: 'list', entries: [{ kind: 'file', name: 'a' }] },
      { action: 'grep', matches: [{ path: 'a', line: 1, text: 'match' }] },
    ]) {
      const page = { ...rows, revision, truncated: true, nextOffset: 1 }
      expect(taskResults.review.parse(page)).toEqual(page)
      for (const patch of [{ nextOffset: 0 }, { nextOffset: 1.5 }, { nextOffset: 2 ** 53 },
        { truncated: false }, rows.action === 'list' ? { entries: [] } : { matches: [] }]) {
        expect(taskResults.review.safeParse({ ...page, ...patch }).success).toBe(false)
      }
    }
  })

  it('requires the project revision on every review result and rejects unexpected fields', () => {
    const match = { path: 'src/readme', text: '📘', line: 1 }
    const grep = { action: 'grep', revision, matches: [match], truncated: false }
    const list = { action: 'list', revision, entries: [{ kind: 'directory', name: 'src' }], truncated: true }
    const read = { action: 'read', revision, content: '', version: 'v1' }
    for (const response of [grep, list, read]) {
      expect(taskResults.review.parse(response)).toEqual(response)
      for (const change of [{ token }, { revision: undefined }, { revision: 'v1' }]) {
        expect(taskResults.review.safeParse({ ...response, ...change }).success).toBe(false)
      }
    }
    expect(taskResults.review.parse({ action: 'check', project })).toEqual({ action: 'check', project })
    for (const invalid of [
      { action: 'check', project: { ...project, token } }, { ...read, content: '\udc00' },
      { ...list, entries: [{ kind: 'file', name: '../x' }] }, { ...grep, matches: [{ ...match, line: 0 }] },
      { ...grep, matches: [{ ...match, token }] }, { ...grep, matches: Array(201).fill(match) },
    ]) expect(taskResults.review.safeParse(invalid).success).toBe(false)
  })

  it('rejects PostgreSQL-incompatible text before any state change', () => {
    for (const value of ['x\0', 'x\udc00', '\ud800x']) {
      expect(agentInputs.list.safeParse({ cursor: value }).success).toBe(false)
      expect(agentInputs.register.safeParse({ name, description: value }).success).toBe(false)
      expect(taskInputs.create.safeParse({ ...input, instruction: value }).success).toBe(false)
      expect(taskInputs.create.safeParse({ ...input, reference: to, version: value }).success).toBe(false)
      expect(taskInputs.complete.safeParse({ id, session: proof, report: value }).success).toBe(false)
    }
  })

  it('bounds inbox waits and keeps the private session out of task hints', () => {
    const cursor = 'ab'.repeat(32)
    const watch = { name, session: proof, after: cursor, waitMs: 30_000 }
    expect(taskInputs.watch.parse(watch)).toEqual(watch)
    expect(taskInputs.watch.parse({ name, waitMs: 0 })).toEqual({ name, waitMs: 0 })
    for (const change of [
      { after: cursor.toUpperCase() }, { after: 'a'.repeat(63) }, { waitMs: 30_001 }, { waitMs: -1 }, { waitMs: 0.5 },
      { name: 'other' }, { session: { sessionId } }, { session: { ...proof, expiresAt } }, { keyId: id },
    ]) expect(taskInputs.watch.safeParse({ ...watch, ...change }).success).toBe(false)
    const result = { ids: [id], more: false, cursor }
    expect(taskResults.watch.parse(result)).toEqual(result)
    expect(taskResults.watch.parse({ ...result, ids: [] }).ids).toEqual([])
    const ids = Array.from({ length: 101 }, (_, i) => id.slice(0, -3) + String(i).padStart(3, '0'))
    expect(taskResults.watch.parse({ cursor, ids: ids.slice(0, 100), more: true }).ids).toHaveLength(100)
    expect(fixedControlPlaneOpenApi.components.schemas.TaskWatchResult).toMatchObject({
      properties: { ids: { type: 'array', maxItems: 100, uniqueItems: true } },
    })
    for (const change of [
      { ids }, { ids: [id, id.toUpperCase()] }, { ids: [to] }, { token }, { instruction: 'text' },
      { more: 1 }, { cursor: 'not a digest' },
    ]) expect(taskResults.watch.safeParse({ ...result, ...change }).success).toBe(false)
  })

  it('requires consistent claimant and report fields without leaking proof', () => {
    for (const state of ['pending', 'cancelled', 'expired']) {
      expect(taskResults.get.parse({ ...receipt, state }).state).toBe(state)
      expect(taskResults.get.safeParse({ ...receipt, state, claimantId: id }).success).toBe(false)
    }
    for (const state of ['claimed', 'needs_review', 'completed', 'declined']) {
      const finished = state === 'completed' || state === 'declined'
      const task = { ...receipt, state, to: uri, claimantId: sessionId, ...(finished ? { report: 'Reviewed' } : {}) }
      expect(taskResults.get.parse(task)).toEqual(task)
      for (const change of [{ token }, { claimantId: id }, { claimantId: undefined }, { report: finished ? undefined : 'leak' }]) {
        expect(taskResults.get.safeParse({ ...task, ...change }).success).toBe(false)
      }
    }
  })

  it('publishes authenticated operations with resolvable components and a declarative MCP input', () => {
    const paths = fixedControlPlaneOpenApi.paths
    const routes = Object.entries(paths).filter(([path]) => /^\/~(agents|tasks)\//.test(path))
    expect(routes).toHaveLength(Object.keys(agentInputs).length + Object.keys(taskInputs).length)
    for (const [, route] of routes) {
      expect(route).toMatchObject({ post: { requestBody: { required: true }, security: [{ bearerAuth: [] }] } })
      for (const [ref] of JSON.stringify(route).matchAll(/#\/components\/schemas\/\w+/g)) {
        expect(fixedControlPlaneOpenApi.components.schemas).toHaveProperty(ref.split('/').at(-1)!)
      }
    }
    expect(z.toJSONSchema(taskInputs.create, { io: 'input' })).toMatchObject({
      type: 'object', additionalProperties: false, required: ['to', 'requestId', 'instruction'],
    })
    const schemas = fixedControlPlaneOpenApi.components.schemas
    for (const schema of [schemas.TaskCreateInput, schemas.AgentTask]) {
      expect(schema).toMatchObject({
        dependentRequired: { reference: ['version'], version: ['reference'] },
        not: { required: ['project', 'reference'] },
      })
    }
    expect(schemas.AgentTask).toMatchObject({ properties: { project: { $ref: '#/components/schemas/ProjectReview' } } })
  })
})
