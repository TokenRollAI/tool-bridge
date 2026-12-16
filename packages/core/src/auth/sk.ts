/**
 * SecretKey 签发 / 认证 / SKRegistry。
 *
 * 纯逻辑内核:不 import 任何 Workers / Node 专属 API。WebCrypto 全局(`crypto`、
 * `TextEncoder`)经 webGlobals.ts 统一承接(core 不引宿主类型)。
 */

import { z } from 'zod'
import {
  type CallContext,
  LIST_LIMIT_DEFAULT,
  LIST_LIMIT_MAX,
  type ListOptions,
  type Page,
  type SecretKey,
  type SecretKeyInput,
  type Timestamp,
} from '../types'
import { KEY_SK_HASH, KEY_SK_ID, type StateStore } from '../store'
import { base64urlEncode } from '../encoding/base64url'
import { crypto, TextEncoder } from '../webGlobals'
import { isKeyActive } from './keyValidity'
import { TBError } from '../errors'
import { omit } from '../omit'

export { isKeyActive }

const SECRET_PREFIX = 'tbk_'
const BEARER_PREFIX = 'Bearer '
const ISO_TIMESTAMP = z.iso.datetime({ offset: true })

/** sha256 十六进制摘要(WebCrypto)。 */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

/** 生成明文 secret:`tbk_` 前缀 + 128 位熵 base64url。 */
export function generateSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return `${SECRET_PREFIX}${base64urlEncode(bytes)}`
}

/** 校验并规范化 SK 过期时间；只接受带时区的 ISO 8601 timestamp。 */
export function normalizeExpiresAt(value: unknown): Timestamp {
  const parsed = ISO_TIMESTAMP.safeParse(value)
  if (!parsed.success) {
    throw new TBError(
      'invalid_argument',
      'field \'expiresAt\' must be a valid ISO 8601 timestamp with timezone',
    )
  }
  const timestamp = Date.parse(parsed.data)
  if (!Number.isFinite(timestamp)) {
    throw new TBError(
      'invalid_argument',
      'field \'expiresAt\' must be a valid ISO 8601 timestamp with timezone',
    )
  }
  return new Date(timestamp).toISOString()
}

/** 签发一把 SK:hash = sha256(明文);明文 secret 随返回,仅此一次。 */
export async function mintKey(
  input: SecretKeyInput,
  now: Timestamp,
): Promise<{ key: SecretKey, secret: string }> {
  const secret = generateSecret()
  const key: SecretKey = {
    id: crypto.randomUUID(),
    hash: await sha256Hex(secret),
    owner: input.owner,
    scopes: input.scopes,
    createdAt: now,
    ...(input.description !== undefined && { description: input.description }),
    ...(input.registerPaths !== undefined && { registerPaths: input.registerPaths }),
    ...(input.expiresAt !== undefined && { expiresAt: normalizeExpiresAt(input.expiresAt) }),
  }
  return { key, secret }
}

/**
 * SK 对外投影(hash 永不出网关)。SKRegistry List/Get/Update 与 write 返回的 key
 * 都是这个形状;CLI/Dashboard 经 SDK 消费同一命名,不再各自手抄。
 */
export type SecretKeyView = Omit<SecretKey, 'hash' | 'pairedDeviceId' | 'pairedAccessHash'>

/** SKRegistry.Write 返回:密钥投影 + 明文(仅此一次)。 */
export interface SecretKeyCreated {
  key: SecretKeyView
  secret: string
}

/** 投影:剥离 hash(hash 永不出网关)。 */
export function projectKey(key: SecretKey): SecretKeyView {
  return omit(key, 'hash', 'pairedDeviceId', 'pairedAccessHash')
}

/** Admin SK 引导输入(Case 1):owner user:admin,全动作 ** scope。 */
export function adminBootstrapInput(): SecretKeyInput {
  return {
    owner: 'user:admin',
    scopes: [{ pattern: '**', actions: ['read', 'write', 'call', 'register', 'admin'] }],
  }
}

function clampLimit(limit?: number): number {
  if (limit === undefined) return LIST_LIMIT_DEFAULT
  return Math.min(Math.max(1, limit), LIST_LIMIT_MAX)
}

/** SKRegistry 更新补丁:SecretKeyInput 的部分字段 + 认证层 disabled。 */
export type SKUpdatePatch = Partial<SecretKeyInput> & { disabled?: boolean }

/**
 * SKRegistry 存储实现(挂载为 builtin 节点 system/sk,需 admin 动作)。
 * KV 布局(store.ts):sk:h:<sha256hex> → SecretKey(认证热路径);
 * sk:i:<id> → sha256hex(管理面二级索引)。
 */
export class SKRegistryStore {
  private readonly store: StateStore

  constructor(store: StateStore) {
    this.store = store
  }

  private async recordById(id: string): Promise<SecretKey | null> {
    const hash = await this.store.get(KEY_SK_ID + id)
    if (typeof hash !== 'string') return null
    const rec = await this.store.get(KEY_SK_HASH + hash)
    return rec ? (rec as SecretKey) : null
  }

  async list(opts?: ListOptions): Promise<Page<SecretKeyView>> {
    const listOpts: { cursor?: string, limit: number } = { limit: clampLimit(opts?.limit) }
    if (opts?.cursor !== undefined) listOpts.cursor = opts.cursor
    const page = await this.store.list(KEY_SK_ID, listOpts)
    const hashes = page.items
      .map(({ value }) => value)
      .filter((value): value is string => typeof value === 'string')
    // getMany 单次上限 100 keys(store.ts 契约),一页最多 LIST_LIMIT_MAX=200 → 分块批量读。
    const records = new Map<string, unknown>()
    for (let i = 0; i < hashes.length; i += 100) {
      const chunk = await this.store.getMany(
        hashes.slice(i, i + 100).map(hash => KEY_SK_HASH + hash),
      )
      for (const [key, value] of chunk) records.set(key, value)
    }
    const items: Array<SecretKeyView> = []
    for (const hash of hashes) {
      const rec = records.get(KEY_SK_HASH + hash)
      if (rec) items.push(projectKey(rec as SecretKey))
    }
    return page.cursor !== undefined ? { items, cursor: page.cursor } : { items }
  }

  async get(id: string): Promise<SecretKeyView> {
    const rec = await this.recordById(id)
    if (!rec) throw TBError.notFound(`secret key '${id}' not found`)
    return projectKey(rec)
  }

  /** 签发:写入 sk:h 与 sk:i 两条,返回无 hash 的 key + 一次性明文 secret。 */
  async write(
    input: SecretKeyInput,
    now: Timestamp,
  ): Promise<{ key: SecretKeyView, secret: string }> {
    const { key, secret } = await mintKey(input, now)
    await this.store.put(KEY_SK_HASH + key.hash, key)
    await this.store.put(KEY_SK_ID + key.id, key.hash)
    return { key: projectKey(key), secret }
  }

  /** 部分更新(patch);hash / id / createdAt 不可变。不存在 → not_found。 */
  async update(id: string, patch: SKUpdatePatch): Promise<SecretKeyView> {
    const rec = await this.recordById(id)
    if (!rec) throw TBError.notFound(`secret key '${id}' not found`)
    if (rec.pairedDeviceId && (patch.owner !== undefined || patch.scopes !== undefined
      || patch.registerPaths !== undefined || patch.expiresAt !== undefined)) {
      throw new TBError('permission_denied', 'Device identity, registration scope and lifetime are fixed at pairing')
    }
    const updated: SecretKey = { ...rec }
    if (patch.owner !== undefined) updated.owner = patch.owner
    if (patch.description !== undefined) updated.description = patch.description
    if (patch.scopes !== undefined) updated.scopes = patch.scopes
    if (patch.registerPaths !== undefined) updated.registerPaths = patch.registerPaths
    if (patch.expiresAt !== undefined) updated.expiresAt = normalizeExpiresAt(patch.expiresAt)
    if (patch.disabled !== undefined) updated.disabled = patch.disabled
    await this.store.put(KEY_SK_HASH + rec.hash, updated)
    return projectKey(updated)
  }

  /** 吊销:删除 sk:h 与 sk:i 两条(不存在则幂等静默)。 */
  async delete(id: string): Promise<void> {
    const hash = await this.store.get(KEY_SK_ID + id)
    if (typeof hash === 'string') await this.store.delete(KEY_SK_HASH + hash)
    await this.store.delete(KEY_SK_ID + id)
  }
}

/** Keep the pairing restriction in the authentication layer, outside the plugin caller contract. */
export type IdentifiedCaller = CallContext & Pick<SecretKey, 'pairedDeviceId' | 'pairedAccessHash'>

/**
 * 认证:Bearer 明文 → sha256 → 查 SK → 构造 CallContext。
 * 缺失 / 查无 / disabled / 过期一律返回 null(网关据此回 401)。
 */
export async function identify(
  store: StateStore,
  bearer: string | undefined,
  now: Timestamp,
): Promise<IdentifiedCaller | null> {
  const raw = bearer?.trim()
  if (!raw) return null
  const token = raw.startsWith(BEARER_PREFIX) ? raw.slice(BEARER_PREFIX.length).trim() : raw
  if (!token) return null
  const rec = await store.get(KEY_SK_HASH + (await sha256Hex(token)))
  if (!rec) return null
  const key = rec as SecretKey
  if (!isKeyActive(key, now)) return null
  return {
    keyId: key.id,
    ...(key.pairedDeviceId !== undefined ? { pairedDeviceId: key.pairedDeviceId } : {}),
    ...(key.pairedAccessHash !== undefined ? { pairedAccessHash: key.pairedAccessHash } : {}),
    owner: key.owner,
    scopes: key.scopes,
    ...(key.registerPaths !== undefined ? { registerPaths: key.registerPaths } : {}),
    traceId: crypto.randomUUID(),
  }
}
