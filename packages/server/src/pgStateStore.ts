/**
 * PgStateStore:postgres.js 实现的 StateStore(自托管 Node 宿主的 PG 后端)。
 *
 * 通用状态以单表 kv(key text primary key, value jsonb)保存,值以
 * JSON 存取,强一致。list 用 key 范围扫描(>= prefix AND < successor(prefix)),
 * 不用 LIKE——key 里的路径段可含 '_'/'%',通配符转义是坑。
 *
 * 关键差异——排序 collation:PG 默认按 libc locale 排序,`<` 与 `ORDER BY` 的
 * 顺序会和 JS(UTF-16 code unit)不一致,直接让前缀范围扫描和
 * cursor 分页错行漏行。故 key 列显式 `COLLATE "C"`(纯字节序),与 core
 * MemoryStateStore 的 cursor 语义对齐。防御性地对返回行再做
 * startsWith 过滤。
 */

import type { ISql, Sql } from 'postgres'
import {
  AGENT_PREFIX, agentPrincipalActive, type AgentProfileCommit, type AgentTaskCommit, canIssueDeviceKey, inboxSignal, KEY_DEVICE_META, KEY_DEVICE_OWNER,
  KEY_NODE, KEY_PAIRINGS, KEY_SK_HASH, KEY_SK_ID, type PairingCommit, type PendingTaskQuery, prefixUpperBound, type SecretKey,
  type StateStore, TASK_PREFIX, taskIndexKeys, taskPrincipalsActive, TBError, type TreeNode,
} from '@tool-bridge/core'
import { notifySubscribers } from './pgEventRepository'

const DEFAULT_LIST_LIMIT = 1000

export async function readPgValues(sql: ISql, keys: readonly string[]): Promise<Map<string, unknown>> {
  const unique = [...new Set(keys)]
  if (unique.length === 0) return new Map()
  const rows = await sql<{ key: string, value: unknown }[]>`
    SELECT key, value FROM tb_kv WHERE key = ANY(${sql.array(unique)})
  `
  // `= ANY` 行序不保证;按输入 key 首次出现顺序构建 Map,与 MemoryStateStore 对齐。
  const byKey = new Map(rows.map(row => [row.key, row.value]))
  const out = new Map<string, unknown>()
  for (const key of unique) {
    if (byKey.has(key)) out.set(key, byKey.get(key))
  }
  return out
}

export class PgStateStore implements StateStore {
  private contextRefsEnabled = false
  constructor(private readonly sql: Sql) {}

  /** 建表(幂等)。key COLLATE "C" 是字节序正确性的前提,不能省。 */
  async ensureSchema(): Promise<void> {
    await this.sql`
      CREATE TABLE IF NOT EXISTS tb_kv (
        key text COLLATE "C" PRIMARY KEY,
        value jsonb NOT NULL
      )
    `
    // Index the authoritative row directly. Existing pending tasks and writes
    // from older replicas participate without a backfill or dual-write window.
    await this.sql`
      CREATE INDEX IF NOT EXISTS tb_pending_tasks ON tb_kv (
        (value->>'recipientKeyId'), (value#>>'{task,recipientId}'), (value#>>'{task,to}'),
        (value#>>'{task,expiresAt}') COLLATE "C" DESC, key
      ) WHERE starts_with(key, 'agent:task:') AND value#>>'{task,state}' = 'pending'
    `
  }

  async ensureContextReferencesSchema(): Promise<void> {
    await this.sql`CREATE TABLE IF NOT EXISTS tb_context_storage_refs (
      node_key text COLLATE "C" PRIMARY KEY REFERENCES tb_kv(key) ON DELETE CASCADE,
      backend_id text NOT NULL REFERENCES tb_storage_backends(id)
    )`
    await this.sql`CREATE INDEX IF NOT EXISTS tb_context_storage_backend ON tb_context_storage_refs(backend_id)`
    this.contextRefsEnabled = true
  }

  async get(key: string): Promise<unknown | null> {
    const rows = await this.sql<{ value: unknown }[]>`
      SELECT value FROM tb_kv WHERE key = ${key}
    `
    const row = rows[0]
    return row === undefined ? null : row.value
  }

  async getMany(keys: readonly string[]): Promise<Map<string, unknown>> {
    return readPgValues(this.sql, keys)
  }

  async listPendingTaskIds(query: PendingTaskQuery): Promise<string[]> {
    // One snapshot, one bounded index scan per exact URI. Canonical UTC expiry
    // sorts as creation time because every task has the same 24-hour lifetime.
    const rows = await this.sql<{ key: string }[]>`
      SELECT candidate.key FROM unnest(${this.sql.array(query.targets)}::text[]) AS target(uri)
      CROSS JOIN LATERAL (
        SELECT key, (value#>>'{task,expiresAt}') COLLATE "C" AS expiry
        FROM tb_kv
        WHERE starts_with(key, 'agent:task:') AND value#>>'{task,state}' = 'pending'
          AND value->>'recipientKeyId' = ${query.recipientKeyId}
          AND value#>>'{task,recipientId}' = ${query.recipientId}
          AND value#>>'{task,to}' = target.uri
          AND (value#>>'{task,expiresAt}') COLLATE "C" > ${query.now}
          AND key = 'agent:task:' || (value#>>'{task,id}')
        ORDER BY expiry DESC, key LIMIT ${query.limit}
      ) AS candidate
      ORDER BY candidate.expiry DESC, candidate.key LIMIT ${query.limit}
    `
    return rows.map(row => row.key.slice(TASK_PREFIX.length))
  }

  private async upsert(sql: ISql, key: string, value: unknown): Promise<void> {
    try {
      await sql`INSERT INTO tb_kv(key,value) VALUES(${key},${sql.json(value as never)})
        ON CONFLICT(key) DO UPDATE SET value=excluded.value`
    } catch (error) {
      // A concurrent registry writer can occupy the path after the app checked it.
      if ((error as { code?: string }).code === 'TB409') throw new TBError('conflict', 'topic path is occupied')
      throw error
    }
  }

  async put(key: string, value: unknown): Promise<void> {
    const config = (value as Partial<TreeNode>)?.config
    if (this.contextRefsEnabled && key.startsWith('node:')) {
      await this.sql.begin(async (sql) => {
        await this.upsert(sql, key, value)
        await this.syncContextReference(sql, key, config)
      })
      return
    }
    await this.upsert(this.sql, key, value)
  }

  private async syncContextReference(sql: ISql, key: string, config: TreeNode['config']): Promise<void> {
    if (config && (config.kind === 'context' || config.kind === 'skillhub') && config.provider === 'storage') {
      const backendId = config.providerConfig?.backendId
      if (typeof backendId !== 'string' || !backendId) throw new Error('storage Context requires an immutable backendId')
      await sql`INSERT INTO tb_context_storage_refs(node_key,backend_id) VALUES(${key},${backendId})
        ON CONFLICT(node_key) DO UPDATE SET backend_id=excluded.backend_id`
    } else {
      await sql`DELETE FROM tb_context_storage_refs WHERE node_key=${key}`
    }
  }

  async updateNode(key: string, edit: (current: TreeNode) => TreeNode): Promise<TreeNode | null> {
    return this.sql.begin(async (tx) => {
      const [row] = await tx<{ value: TreeNode }[]>`SELECT value FROM tb_kv WHERE key=${key} FOR UPDATE`
      if (!row) return null
      const next = edit(row.value)
      await tx`UPDATE tb_kv SET value=${tx.json(next as never)} WHERE key=${key}`
      if (this.contextRefsEnabled && next.config !== row.value.config) {
        await this.syncContextReference(tx, key, next.config)
      }
      return next
    })
  }

  async commitAgentProfile(change: AgentProfileCommit): Promise<boolean | 'denied'> {
    const { before, next } = change
    const key = AGENT_PREFIX + next.name
    return this.sql.begin(async (tx) => {
      const [owner] = await tx<{ value: SecretKey }[]>`
        SELECT sk.value FROM tb_kv idx
        JOIN tb_kv sk ON sk.key = ${KEY_SK_HASH} || (idx.value #>> '{}')
        WHERE idx.key = ${KEY_SK_ID + next.keyId} FOR SHARE OF sk
      `
      if (next.revision > 1) {
        const row = await tx`SELECT key FROM tb_kv WHERE key = ${key}
          AND value->>'revision' = ${String(next.revision - 1)} FOR UPDATE`
        if (!row.count) return false
      }
      const [clock] = await tx<{ now: Date }[]>`SELECT clock_timestamp() AS now`
      if (!clock || (before && clock.now.getTime() >= Date.parse(before))) return false
      if (!agentPrincipalActive(change, owner?.value, clock.now.toISOString())) return 'denied' as const
      if (next.revision === 1) {
        const result = await tx`INSERT INTO tb_kv(key,value) VALUES (${key}, ${tx.json(next as never)}) ON CONFLICT DO NOTHING`
        return result.count === 1
      }
      await tx`UPDATE tb_kv SET value=${tx.json(next as never)} WHERE key=${key}`
      await notifySubscribers(tx, inboxSignal(next.id))
      return true
    })
  }

  async commitAgentTask(change: AgentTaskCommit): Promise<boolean | 'denied'> {
    const { agentName, agentRevision, before, next } = change
    const { task, recipientKeyId, revision } = next
    return this.sql.begin(async (tx) => {
      const keys = await tx<{ value: SecretKey }[]>`
        SELECT sk.value FROM tb_kv idx
        JOIN tb_kv sk ON sk.key = ${KEY_SK_HASH} || (idx.value #>> '{}')
        WHERE idx.key IN (${KEY_SK_ID + task.senderId}, ${KEY_SK_ID + recipientKeyId})
        ORDER BY sk.key FOR SHARE OF sk
      `
      const agent = await tx`SELECT key FROM tb_kv WHERE key = ${AGENT_PREFIX + agentName}
        AND value->>'revision' = ${String(agentRevision)} FOR SHARE`
      if (!agent.count) return false
      const key = TASK_PREFIX + task.id
      // Wait before testing the lease. On concurrent transitions the loser must
      // inspect the committed row, never write using an obsolete decision.
      if (revision > 1) {
        const row = await tx`SELECT key FROM tb_kv WHERE key = ${key}
          AND value->>'revision' = ${String(revision - 1)} FOR UPDATE`
        if (!row.count) return false
      }
      const [clock] = await tx<{ now: Date }[]>`SELECT clock_timestamp() AS now`
      if (!clock || clock.now.getTime() >= Date.parse(before)) return false
      if (!taskPrincipalsActive(change, keys.map(row => row.value), clock.now.toISOString())) return 'denied' as const
      if (revision === 1) {
        const [request, sent, inbox] = taskIndexKeys(next)
        const id = tx.json(task.id)
        const result = await tx`INSERT INTO tb_kv(key,value) VALUES (${request}, ${id}) ON CONFLICT DO NOTHING`
        if (!result.count) return false
        await tx`INSERT INTO tb_kv(key,value) VALUES
          (${key}, ${tx.json(next as never)}), (${sent}, ${id}), (${inbox}, ${id})`
      } else {
        await tx`UPDATE tb_kv SET value = ${tx.json(next as never)} WHERE key = ${key}`
      }
      await notifySubscribers(tx, inboxSignal(task.recipientId))
      return true
    })
  }

  // A lost HTTPS response must never allow a second SK to be issued on another replica.
  async commitDevicePairing(change: PairingCommit): Promise<boolean | 'denied'> {
    const { deviceId, expectedRevision, expiresAt, key, next } = change
    return this.sql.begin(async (tx) => {
      // Serialize the decision with revoking or narrowing the approving key.
      const [admin] = await tx<{ value: SecretKey }[]>`
        SELECT sk.value FROM tb_kv idx
        JOIN tb_kv sk ON sk.key = ${KEY_SK_HASH} || (idx.value #>> '{}')
        WHERE idx.key = ${KEY_SK_ID + change.approvedBy} FOR SHARE OF sk
      `
      if (!canIssueDeviceKey(admin?.value, change.approvedBy)) return 'denied' as const
      const rows = await tx`
        UPDATE tb_kv SET value = ${tx.json(next as never)}
        WHERE key = ${KEY_PAIRINGS} AND value->>'revision' = ${String(expectedRevision)}
          AND clock_timestamp() < ${expiresAt}::timestamptz
      `
      if (!rows.count) return false
      const occupied = await tx`
        SELECT 1 FROM tb_kv WHERE key IN (${KEY_NODE + 'device/' + deviceId}, ${KEY_DEVICE_META + deviceId})
      `
      if (occupied.length) throw new TBError('conflict', 'Device is registered. Choose another device ID.')
      await tx`INSERT INTO tb_kv(key,value) VALUES
        (${KEY_SK_HASH + key.hash}, ${tx.json(key as never)}),
        (${KEY_SK_ID + key.id}, ${tx.json(key.hash)})`
      await this.upsert(tx, KEY_DEVICE_OWNER + deviceId, key.id)
      return true
    })
  }

  async compareAndSwap(
    key: string,
    expectedRevision: number | null,
    value: unknown | null,
  ): Promise<boolean> {
    if (expectedRevision === null) {
      if (value === null) return false
      const result = await this.sql`
        INSERT INTO tb_kv (key, value) VALUES (${key}, ${this.sql.json(value as never)})
        ON CONFLICT (key) DO NOTHING
      `
      return result.count > 0
    }
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) return false

    // jsonb_typeof guards 住非对象与 boolean revision；比较和 mutation 在单条 SQL 内完成。
    const predicate = this.sql`
      key = ${key}
      AND jsonb_typeof(value) = 'object'
      AND jsonb_typeof(value -> 'revision') = 'number'
      AND (value ->> 'revision') ~ '^(0|[1-9][0-9]*)$'
      AND (value ->> 'revision')::numeric = ${expectedRevision}
    `
    const result = value === null
      ? await this.sql`DELETE FROM tb_kv WHERE ${predicate}`
      : await this.sql`
          UPDATE tb_kv SET value = ${this.sql.json(value as never)}
          WHERE ${predicate}
        `
    return result.count > 0
  }

  async putIfAbsent(key: string, value: unknown): Promise<boolean> {
    // ON CONFLICT DO NOTHING 原子:count=0 即已存在(输者),不覆盖。
    const result = await this.sql`
      INSERT INTO tb_kv (key, value) VALUES (${key}, ${this.sql.json(value as never)})
      ON CONFLICT (key) DO NOTHING
    `
    return result.count > 0
  }

  async delete(key: string): Promise<void> {
    await this.sql`DELETE FROM tb_kv WHERE key = ${key}`
  }

  async list(
    prefix: string,
    opts?: { cursor?: string, limit?: number },
  ): Promise<{ cursor?: string, items: Array<{ key: string, value: unknown }> }> {
    const limit = opts?.limit ?? DEFAULT_LIST_LIMIT
    // 下界:prefix 与 cursor(严格大于)取更紧者;上界:prefix 后继(空 prefix 无上界)。
    const lowerByCursor = opts?.cursor !== undefined && opts.cursor >= prefix
    const upper = prefix === '' ? undefined : prefixUpperBound(prefix)
    const rows = await this.sql<{ key: string, value: unknown }[]>`
      SELECT key, value FROM tb_kv
      WHERE ${
        lowerByCursor
          ? this.sql`key > ${opts?.cursor ?? ''}`
          : this.sql`key >= ${prefix}`
      }
      ${upper !== undefined ? this.sql`AND key < ${upper}` : this.sql``}
      ORDER BY key
      LIMIT ${limit + 1}
    `
    const matched = rows.filter(r => r.key.startsWith(prefix))
    const hasMore = matched.length > limit
    const page = hasMore ? matched.slice(0, limit) : matched
    const items = page.map(r => ({ key: r.key, value: r.value }))
    const last = page[page.length - 1]
    return hasMore && last !== undefined ? { items, cursor: last.key } : { items }
  }
}
