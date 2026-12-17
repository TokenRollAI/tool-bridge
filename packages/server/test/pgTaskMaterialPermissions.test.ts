import type { Sql } from 'postgres'
import { type AgentTaskCommit, KEY_SK_ID, type SecretKey } from '@tool-bridge/core'
import { describe, expect, it } from 'vitest'
import { PgStateStore } from '../src/pgStateStore'

const now = '2026-01-01T00:00:00.000Z'
const before = '2026-01-02T00:00:00.000Z'
const agentName = 'reviewer'
const pattern = 'system/agent/' + agentName
const senderId = crypto.randomUUID()
const recipientKeyId = crypto.randomUUID()
const input = { path: 'ctx/inputs', uri: 'context://inputs/a', version: '1', sourceId: 'a'.repeat(64) }
const artifact = { path: 'ctx/results', uri: 'context://results/b', version: '1', sourceId: 'b'.repeat(64) }
const task = {
  id: crypto.randomUUID(), requestId: crypto.randomUUID(), recipientId: crypto.randomUUID(),
  senderId, instruction: 'Read', to: 'agent://' + agentName, createdAt: now, updatedAt: now, expiresAt: before,
  inputs: [{ ...input, path: 'ctx/other', uri: 'context://other/c', sourceId: 'c'.repeat(64) }, input],
}
const create: AgentTaskCommit = {
  agentName, agentRevision: 1, before, next: { revision: 1, recipientKeyId, task: { ...task, state: 'pending' } },
}
const complete: AgentTaskCommit = {
  agentName, agentRevision: 2, before, next: { revision: 3, recipientKeyId, task: {
    ...task, state: 'completed', claimantId: crypto.randomUUID(), report: 'Reviewed', artifacts: [artifact],
  } },
}

// Drive the real PostgreSQL transaction callback with synthetic locked rows.
// Any write or notification before authorization is a test failure.
async function commit(change: AgentTaskCommit, deniedActor: string, deniedPath: string) {
  function principal(id: string): SecretKey {
    return {
      id, hash: id, owner: 'user:test', createdAt: now,
      scopes: [
        { pattern, actions: id === senderId ? ['read', 'call'] : ['register'] },
        { pattern: 'ctx/**', actions: ['read'] },
        ...(deniedActor === id ? [{ pattern: deniedPath, actions: ['read' as const], effect: 'deny' as const }] : []),
      ],
    }
  }
  const writes: string[] = []
  let locked = false
  const tx = Object.assign(async (strings: TemplateStringsArray, ...params: unknown[]) => {
    const sql = strings.join('?').trim()
    if (sql.startsWith('SELECT sk.value')) {
      expect(params).toContain(KEY_SK_ID + senderId)
      expect(params).toContain(KEY_SK_ID + recipientKeyId)
      expect(sql).toContain('FOR SHARE OF sk')
      locked = true
      return [recipientKeyId, senderId].map(id => ({ value: principal(id) }))
    }
    if (sql.startsWith('SELECT clock_timestamp()')) return [{ now: new Date(now) }]
    if (!sql.startsWith('SELECT key ')) writes.push(sql)
    return { count: 1 }
  }, { json: (value: unknown) => value })
  const store = new PgStateStore({ begin: (run: (transaction: typeof tx) => unknown) => run(tx) } as unknown as Sql)
  const result = await store.commitAgentTask(change)
  expect(locked).toBe(true)
  return { result, writes }
}

describe('PgStateStore material checks under the principal locks', () => {
  it('checks every input against the locked sender grants before creating any index', async () => {
    expect(await commit(create, senderId, input.path)).toEqual({ result: 'denied', writes: [] })
    expect((await commit(create, recipientKeyId, input.path)).result).toBe(true)
  })

  it('checks new artifacts against the recipient only and does not re-check previously committed inputs', async () => {
    expect(await commit(complete, recipientKeyId, artifact.path)).toEqual({ result: 'denied', writes: [] })
    expect((await commit(complete, senderId, 'ctx/**')).result).toBe(true)
    expect((await commit(complete, recipientKeyId, input.path)).result).toBe(true)
  })
})
