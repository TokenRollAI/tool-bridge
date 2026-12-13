import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod/v4'
import {
  agentInputs, type AgentListInput, type AgentProfile, type AgentRegisterInput, agentResults, type AgentSession,
  type AgentTask, fixedControlPlaneOpenApi, parseAgentTarget, type SessionProof, type TaskCreateInput,
  taskInputs, type TaskListInput, taskResults, type TaskWatchInput, type TaskWatchResult,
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
  })
})
