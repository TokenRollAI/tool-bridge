import {
  AGENT_PREFIX, agentPath, base64urlEncode, type CallContext, check, checkScopes, isKeyActive, KEY_SK_HASH,
  KEY_SK_ID, type SecretKey, sha256Hex, type StateStore, TBError,
} from '@tool-bridge/core'
import {
  agentInputs, type AgentListInput, type AgentProfile, type AgentRegisterInput, type AgentSession, type SessionProof,
} from '@tool-bridge/core/protocol'
import { z } from 'zod/v4'
import { wakeInbox } from './inboxSignals'

const leaseMs = 60 * 60 * 1000
const sessionLimit = 16
const agentSchema = agentInputs.register.extend({
  id: z.uuid(), keyId: z.uuid(), revision: z.int().positive(), description: z.string().max(200),
  sessions: z.array(z.strictObject({
    id: z.uuid(), hash: z.string().regex(/^[a-f0-9]{64}$/), expiresAt: z.iso.datetime(),
  })).max(sessionLimit),
})
export type AgentRecord = z.infer<typeof agentSchema>

export function parseAgentRecord(raw: unknown, key: string) {
  const parsed = agentSchema.safeParse(raw)
  return parsed.success && AGENT_PREFIX + parsed.data.name === key ? parsed.data : null
}

function parseRecord(raw: unknown, key: string) {
  const agent = parseAgentRecord(raw, key)
  if (!agent) throw new TBError('unavailable', 'Invalid agent record')
  return agent
}

export async function readAgent(store: StateStore, name: string): Promise<AgentRecord | null> {
  const key = AGENT_PREFIX + name
  const raw = await store.get(key)
  return raw === null ? null : parseRecord(raw, key)
}

export function liveSession(agent: AgentRecord, id: string, now = Date.now()) {
  return agent.sessions.find(s => s.id === id && Date.parse(s.expiresAt) > now)
}

function profile(agent: AgentRecord, now = Date.now()): AgentProfile {
  const { id, name, keyId, description } = agent
  const sessions = agent.sessions.filter(s => Date.parse(s.expiresAt) > now).map(s => ({
    id: s.id, uri: 'session://' + name + '/' + s.id, expiresAt: s.expiresAt,
  }))
  return { id, name, keyId, description, uri: 'agent://' + name, sessions, presence: sessions.length ? 'online' : 'offline' }
}

export function controlsAgent(ctx: CallContext, agent: AgentRecord): boolean {
  return ctx.keyId === agent.keyId && check(ctx, agentPath(agent.name), 'register').allow
}

// A registration is an opt-in directory entry. A disabled key, a deleted
// principal, or loss of the register grant makes it undiscoverable.
async function visibleProfiles(store: StateStore, ctx: CallContext, records: AgentRecord[], now: number) {
  const visible = records.filter(a => controlsAgent(ctx, a) || check(ctx, agentPath(a.name), 'read').allow)
  if (!visible.length) return []
  const ids = await store.getMany(visible.map(a => KEY_SK_ID + a.keyId))
  const hashes = [...ids.values()].filter((h): h is string => typeof h === 'string')
  const keys = await store.getMany(hashes.map(hash => KEY_SK_HASH + hash))
  const timestamp = new Date(now).toISOString()
  return visible.flatMap((agent) => {
    const key = keys.get(KEY_SK_HASH + ids.get(KEY_SK_ID + agent.keyId)) as SecretKey | undefined
    return key?.id === agent.keyId && isKeyActive(key, timestamp) && checkScopes(key.scopes, agentPath(agent.name), 'register')
      ? [profile(agent, now)]
      : []
  })
}

export async function listAgents(
  store: StateStore, ctx: CallContext, input: AgentListInput, scanLimit = Infinity,
): Promise<{ cursor?: string, items: AgentProfile[], truncated?: true }> {
  const items: AgentProfile[] = []
  const now = Date.now()
  if (input.name) {
    if (input.cursor) throw new TBError('invalid_argument', 'Use an agent name or a cursor')
    const agent = await readAgent(store, input.name)
    return { items: agent ? await visibleProfiles(store, ctx, [agent], now) : [] }
  }
  if (input.cursor && !agentInputs.open.safeParse({ name: input.cursor }).success) {
    throw new TBError('invalid_argument', 'Invalid agent cursor')
  }
  const limit = input.limit ?? 50
  let cursor = input.cursor ? AGENT_PREFIX + input.cursor : undefined
  let remaining = scanLimit
  do {
    const page = await store.list(AGENT_PREFIX, { cursor, limit: Math.min(100, remaining) })
    const records = page.items.map(row => parseRecord(row.value, row.key))
    items.push(...await visibleProfiles(store, ctx, records, now))
    // Only return a visible name as a cursor, even when hidden records follow.
    if (items.length > limit) return { items: items.slice(0, limit), cursor: items[limit - 1]!.name }
    cursor = page.cursor
    remaining -= page.items.length
  } while (cursor && remaining > 0)
  return cursor ? { items, truncated: true } : { items }
}

async function save(store: StateStore, next: AgentRecord, before?: string) {
  if (!store.commitAgentProfile) throw TBError.unimplemented('Atomic registration is unavailable')
  const ok = await store.commitAgentProfile({ next, before })
  if (ok === 'denied') throw TBError.notFound()
  if (!ok) throw new TBError('conflict', 'Agent changed. Refresh the directory before continuing.')
  wakeInbox(store, next.id)
}

export async function registerAgent(store: StateStore, ctx: CallContext, input: AgentRegisterInput) {
  const { name } = input
  if (!check(ctx, agentPath(name), 'register').allow) throw new TBError('permission_denied', 'Agent registration requires register')
  const current = await readAgent(store, name)
  if (current && current.keyId !== ctx.keyId) throw new TBError('conflict', 'Agent name is unavailable')
  if (current && (input.description === undefined || current.description === input.description)) return profile(current)
  const next: AgentRecord = {
    id: current?.id ?? crypto.randomUUID(), keyId: ctx.keyId, name, description: input.description ?? '',
    sessions: current?.sessions ?? [], revision: (current?.revision ?? 0) + 1,
  }
  await save(store, next)
  return profile(next)
}

export async function requireLease(ctx: CallContext, agent: AgentRecord, proof: SessionProof) {
  const digest = await sha256Hex(proof.token)
  const session = liveSession(agent, proof.sessionId)
  if (agent.name !== proof.name || !controlsAgent(ctx, agent) || session?.hash !== digest) {
    throw new TBError('permission_denied', 'An active session for this agent is required')
  }
  return session
}

export async function updateSession(
  store: StateStore, ctx: CallContext, name: string, proof: SessionProof | undefined, close = false,
): Promise<AgentSession | { closed: true }> {
  const agent = await readAgent(store, name)
  if (!agent || !controlsAgent(ctx, agent)) throw TBError.notFound()
  const previous = proof && await requireLease(ctx, agent, proof)
  const now = Date.now()
  const sessions = agent.sessions.filter(s => Date.parse(s.expiresAt) > now && s.id !== proof?.sessionId)
  const next = { ...agent, revision: agent.revision + 1, sessions }
  if (close) {
    await save(store, next)
    return { closed: true }
  }
  if (sessions.length >= sessionLimit) throw new TBError('rate_limited', 'Close an unused session first')
  const sessionId = proof?.sessionId ?? crypto.randomUUID()
  const token = proof?.token ?? base64urlEncode(crypto.getRandomValues(new Uint8Array(32)))
  const expiresAt = new Date(now + leaseMs).toISOString()
  sessions.push({ id: sessionId, expiresAt, hash: await sha256Hex(token) })
  await save(store, next, previous?.expiresAt ?? expiresAt)
  return { name, token, sessionId, expiresAt }
}
