/**
 * 通用对象存储 ContextProvider(四动词 + Search/Delete)。
 *
 * 全部动词语义(幂等 Write / Update not_found / ifVersion conflict / readOnly 拒写 /
 * $ref 阈值判定 / keyword Search)集中在此——storage、s3 与 file
 * 只提供 ObjectStore 适配,不各自复刻语义。version = 对象 etag。
 */

import type {
  ContextEntry,
  ContextEntryInput,
  ContextEntryMeta,
  ContextPatch,
  ContextProvider,
  ContextUploadGrant,
  ContextUploadInput,
  SearchOptions,
} from './types'
import { type ObjectBody, type ObjectBodyStream, type ObjectMeta, type ObjectStore, readStreamBytes } from './objectStore'
import { LIST_LIMIT_DEFAULT, LIST_LIMIT_MAX, type ListOptions, type Page, type TreePath } from '../types'
import { DEFAULT_STORE_DRIVER_KEY_ROOT } from '../objectStoreService/types'
import { normalizeContentType } from './contentType'
import { normalizePath } from '../tree/path'
import { normalizeEntryPath } from './path'
import { TextDecoder } from '../webGlobals'
import { TBError } from '../errors'

/** $ref 内联阈值缺省 1 MiB(只针对"大对象")。 */
export const REF_THRESHOLD_BYTES_DEFAULT = 1024 * 1024
/** presign URL 有效期缺省 15 分钟。 */
export const PRESIGN_TTL_SEC_DEFAULT = 900
/** SigV4 query presign 的协议上限：7 天。 */
export const PRESIGN_TTL_SEC_MAX = 604_800

/**
 * 部署级 default Store 的物理 namespace。
 *
 * 对象 Context 与 Store 可能复用同一个 ObjectStore driver，但二者属于不同授权域：
 * Context provider 绝不能把 Store key 解释成 Context entry。该值须与 StoreService 的
 * driver key 约定保持一致。
 */
const DEFAULT_STORE_RESERVED_KEY_ROOT = DEFAULT_STORE_DRIVER_KEY_ROOT

/** 去掉对象 key prefix 两端的 `/`；空 prefix 仍是合法的桶根 Context。 */
function normalizeKeyPrefix(keyPrefix: string | undefined): string {
  return keyPrefix?.replace(/^\/+|\/+$/g, '') ?? ''
}

/** key 是否位于 default Store 的保留 namespace（含 namespace 根自身）。 */
function isDefaultStoreReservedKey(key: string): boolean {
  return key === DEFAULT_STORE_RESERVED_KEY_ROOT
    || key.startsWith(`${DEFAULT_STORE_RESERVED_KEY_ROOT}/`)
}

/**
 * 显式非空 Context prefix 不得包含 Store namespace，也不得落在 Store namespace 内。
 * 空 prefix 为既有合法挂载形态，按每个物理 key 的访问防火墙兼容处理。
 */
function assertContextKeyPrefixAllowed(keyPrefixBare: string): void {
  if (keyPrefixBare === '') return
  if (
    keyPrefixBare === DEFAULT_STORE_RESERVED_KEY_ROOT
    || keyPrefixBare.startsWith(`${DEFAULT_STORE_RESERVED_KEY_ROOT}/`)
    || DEFAULT_STORE_RESERVED_KEY_ROOT.startsWith(`${keyPrefixBare}/`)
  ) {
    throw new TBError('invalid_argument', '对象 Context keyPrefix 与 Store 保留 namespace 冲突')
  }
}

/** 读取侧用 not_found 隐藏对象存在性；写入侧明确拒绝跨授权域修改。 */
function assertContextKeyAllowed(key: string, path: string, writable: boolean): void {
  if (!isDefaultStoreReservedKey(key)) return
  if (!writable) throw TBError.notFound(`context entry 不存在:'${path}'`)
  throw new TBError('permission_denied', '对象 Context 不得修改 Store 保留 namespace')
}

/** 校验 SigV4 presign TTL；宿主签名器与 core grant 生成共用。 */
export function assertPresignTtlSec(ttlSec: number): number {
  if (!Number.isInteger(ttlSec) || ttlSec < 1 || ttlSec > PRESIGN_TTL_SEC_MAX) {
    throw new TBError(
      'invalid_argument',
      `presign TTL 必须是 1..${PRESIGN_TTL_SEC_MAX} 的整数秒`,
    )
  }
  return ttlSec
}

/**
 * Search 单次调用经 head 补取 metadata 的次数上限(keyword 须匹配
 * metadata 值,但 S3 ListObjectsV2 不返回用户 metadata,须逐对象 HEAD 补取)。
 * Workers 付费计划子请求上限 ~1000/请求(guides/workers-kv-pitfalls.md),取 200 留余量;
 * 预算耗尽后剩余候选只按路径名匹配(边界:超大 namespace 下 metadata 召回不保证完备)。
 */
export const SEARCH_METADATA_HEAD_MAX = 200

/** List 目录条目的 contentType(目录无内容,version 恒空串)。 */
export const DIRECTORY_CONTENT_TYPE = 'application/x-directory'

export interface ObjectContextProviderOptions {
  /** 对象 key 前缀(多 namespace 共桶隔离);不参与 uri 与 entry 路径。 */
  keyPrefix?: string
  /** namespace 节点树路径,uri 前缀 node://<nsPath>/。 */
  nsPath: TreePath
  /** presign URL 有效期(秒);缺省 900。 */
  presignTtlSec?: number
  /** readOnly 挂载:Write/Update/Delete → permission_denied。 */
  readOnly?: boolean
  /** 内联上限(字节):超过或非文本 contentType 走 $ref;缺省 1 MiB。 */
  refThresholdBytes?: number
  /** presign 缺失时的中转 URL 工厂(可异步:网关需 HMAC 签 token);两者都缺则大对象 Get → unavailable。 */
  relayRefUrl?: (key: string) => string | Promise<string>
}

export interface ObjectContextUploadGrantOptions {
  /** 对象 key 前缀(多 namespace 共桶隔离);不参与 uri 与 entry 路径。 */
  keyPrefix?: string
  /** namespace 节点树路径,uri 前缀 node://<nsPath>/。 */
  nsPath: TreePath
  /** readOnly 挂载拒绝签发。 */
  readOnly?: boolean
  /** 上传 grant 有效期(秒);缺省 900，与下载 $ref TTL 独立。 */
  uploadGrantTtlSec?: number
}

/**
 * 对象存储 provider 的具体形态:**六个动词全实现**。
 *
 * `ContextProvider` 本身是全可选的(作者写多少算多少),但一个具体实现可以把自己
 * 收紧成完全体 —— 消费方(网关 storage/s3 分支、单测)据此免去逐个判空。
 */
export type ObjectContextProvider = Required<ContextProvider>

/**
 * 为对象 context 的一个 entry 签发直传 PUT。
 *
 * 这里与 provider 共用 path/keyPrefix/uri 规则，确保签名目标不会逃出挂载前缀。
 * `url` 是短期 bearer secret；调用方应只持久化返回的稳定 `uri`。
 */
export async function createObjectContextUploadGrant(
  store: ObjectStore,
  opts: ObjectContextUploadGrantOptions,
  input: ContextUploadInput,
): Promise<ContextUploadGrant> {
  const keyPrefixBare = normalizeKeyPrefix(opts.keyPrefix)
  assertContextKeyPrefixAllowed(keyPrefixBare)
  if (opts.readOnly === true) {
    throw new TBError('permission_denied', 'readOnly 挂载拒绝 create_upload')
  }
  if (typeof input?.path !== 'string') {
    throw new TBError('invalid_argument', 'create_upload 需要字符串 \'path\'')
  }
  if (input.overwrite !== undefined && typeof input.overwrite !== 'boolean') {
    throw new TBError('invalid_argument', 'create_upload 的 \'overwrite\' 必须是 boolean')
  }
  const unknownKeys = Object.keys(input).filter(
    key => key !== 'path' && key !== 'contentType' && key !== 'overwrite',
  )
  if (unknownKeys.length > 0) {
    throw new TBError('invalid_argument', `create_upload 含未知字段:${unknownKeys.join(',')}`)
  }
  const contentType = normalizeContentType(
    input?.contentType,
    'create_upload 需要合法的 \'contentType\'',
  )
  const nsPath = normalizePath(opts.nsPath)
  const entryPath = normalizeEntryPath(input.path)
  const key = `${keyPrefixBare === '' ? '' : `${keyPrefixBare}/`}${entryPath}`
  assertContextKeyAllowed(key, entryPath, true)
  if (store.presignPut === undefined) {
    throw new TBError('unavailable', '对象存储未配置直传签名能力', { retryable: false })
  }
  const ttlSec = assertPresignTtlSec(opts.uploadGrantTtlSec ?? PRESIGN_TTL_SEC_DEFAULT)
  // 先取时间再签名：对外宣告的期限宁可略早，绝不晚于底层签名的真实期限。
  const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString()
  const signed = await store.presignPut(key, ttlSec, {
    contentType,
    ...(input.overwrite === true ? {} : { ifNoneMatch: '*' }),
  })
  return {
    uri: `node://${nsPath}/${entryPath}`,
    method: 'PUT',
    url: signed.url,
    headers: signed.headers,
    expiresAt,
  }
}

/** limit 缺省 50、超上限 200 静默钳制;非正整数拒绝。 */
function clampLimit(limit: number | undefined): number {
  if (limit === undefined) return LIST_LIMIT_DEFAULT
  if (!Number.isInteger(limit) || limit < 1) {
    throw new TBError('invalid_argument', `limit 非法:${limit}`)
  }
  return Math.min(limit, LIST_LIMIT_MAX)
}

/** List/Search 未声明任何 filter 键(未声明的键 → invalid_argument)。 */
function rejectFilter(opts: ListOptions | undefined): void {
  if (opts?.filter && Object.keys(opts.filter).length > 0) {
    throw new TBError('invalid_argument', 'List/Search 未声明任何 filter 键')
  }
}

/** contentType 的 mime 主体(去参数、小写)。 */
function mimeOf(contentType: string | undefined): string {
  const ct = contentType ?? ''
  const idx = ct.indexOf(';')
  return (idx >= 0 ? ct.slice(0, idx) : ct).trim().toLowerCase()
}

async function discardBody(body: ObjectBodyStream) {
  try {
    if (body.cancel) {
      await body.cancel()
      return
    }
    const reader = body.getReader()
    try {
      await reader.cancel?.()
    } finally {
      reader.releaseLock()
    }
  } catch {
    // 清理失败不应掩盖版本冲突或把底层流错误返回给调用方。
  }
}

/** Write 入参 → 落盘 body 与 contentType(非 string content 序列化为 JSON)。 */
function serializeInput(entry: ContextEntryInput): { body: string, contentType: string } {
  if (entry.content === undefined) {
    throw new TBError('invalid_argument', 'entry 缺少 \'content\'')
  }
  if (typeof entry.content === 'string') {
    if (!entry.contentType) {
      throw new TBError('invalid_argument', '字符串 content 必须携带 \'contentType\'')
    }
    return { body: entry.content, contentType: entry.contentType }
  }
  return {
    body: JSON.stringify(entry.content),
    contentType: entry.contentType || 'application/json',
  }
}

export function createObjectContextProvider(
  store: ObjectStore,
  opts: ObjectContextProviderOptions,
): ObjectContextProvider {
  const nsPath = normalizePath(opts.nsPath)
  const keyPrefixBare = normalizeKeyPrefix(opts.keyPrefix)
  assertContextKeyPrefixAllowed(keyPrefixBare)
  const keyPrefix = keyPrefixBare === '' ? '' : `${keyPrefixBare}/`
  const readOnly = opts.readOnly ?? false
  const refThreshold = opts.refThresholdBytes ?? REF_THRESHOLD_BYTES_DEFAULT
  const presignTtlSec = opts.presignTtlSec ?? PRESIGN_TTL_SEC_DEFAULT

  const keyFor = (path: string, writable: boolean): string => {
    const entryPath = normalizeEntryPath(path)
    const key = keyPrefix + entryPath
    assertContextKeyAllowed(key, entryPath, writable)
    return key
  }
  const entryPathOf = (key: string): string => key.slice(keyPrefix.length)
  const uriFor = (entryPath: string): string => `node://${nsPath}/${entryPath}`

  const toMeta = (m: ObjectMeta): ContextEntryMeta => ({
    uri: uriFor(entryPathOf(m.key)),
    contentType: m.contentType ?? 'application/octet-stream',
    size: m.size,
    version: m.etag,
    updatedAt: m.updatedAt,
    metadata: m.metadata ?? {},
  })

  const assertWritable = (verb: string): void => {
    if (readOnly) {
      throw new TBError('permission_denied', `readOnly 挂载拒绝 ${verb}`)
    }
  }

  const isInlineable = (m: ObjectMeta): boolean => {
    const mime = mimeOf(m.contentType)
    return (mime.startsWith('text/') || mime === 'application/json') && m.size <= refThreshold
  }

  const refUrlFor = async (key: string): Promise<string> => {
    if (store.presign) return store.presign(key, presignTtlSec)
    if (opts.relayRefUrl) return opts.relayRefUrl(key)
    throw new TBError('unavailable', '大对象需要 presign 凭证或中转下载路由,均未配置')
  }

  const notFound = (path: string): TBError => TBError.notFound(`context entry 不存在:'${path}'`)
  const changed = () => new TBError('conflict', '读取期间对象已变化，请重新核对版本')

  // HEAD 决定是否内联。GET 可能已读到新对象，校验通过前不能消费正文。
  async function readMatchingBytes(path: string, key: string, head: ObjectMeta) {
    const { etag, size, contentType } = head
    const got = await store.get(key)
    if (!got) throw notFound(path)
    if (got.meta?.key !== key || got.meta.etag !== etag || got.meta.size !== size || got.meta.contentType !== contentType) {
      await discardBody(got.body)
      throw changed()
    }
    const bytes = await readStreamBytes(got.body)
    if (bytes.byteLength !== size) throw changed()
    return bytes
  }

  return {
    async list(path: string, listOpts?: ListOptions): Promise<Page<ContextEntryMeta>> {
      rejectFilter(listOpts)
      const limit = clampLimit(listOpts?.limit)
      const rel = path === '' ? '' : `${normalizeEntryPath(path)}/`
      const full = keyPrefix + rel
      assertContextKeyAllowed(full.slice(0, -1), path, false)
      const items: ContextEntryMeta[] = []
      let storeCursor = listOpts?.cursor
      for (;;) {
        const previousCursor = storeCursor
        const res = await store.list(full, {
          delimiter: '/',
          cursor: storeCursor,
          limit: Math.max(1, limit - items.length),
        })
        for (const item of res.items) {
          const itemKey = 'prefix' in item ? item.prefix.replace(/\/$/, '') : item.key
          if (isDefaultStoreReservedKey(itemKey)) continue
          if ('prefix' in item) {
            items.push({
              uri: uriFor(entryPathOf(item.prefix)),
              contentType: DIRECTORY_CONTENT_TYPE,
              version: '',
              updatedAt: '',
              metadata: {},
            })
          } else if (item.key !== full) {
            // 跳过与 prefix 完全相等的目录占位对象
            items.push(toMeta(item))
          }
        }
        storeCursor = res.cursor
        if (items.length >= limit || storeCursor === undefined) break
        // 防御异常 driver 重复同一 cursor，避免保留项过滤后死循环。
        if (storeCursor === previousCursor) {
          throw new TBError('internal', '对象存储 list cursor 未前进')
        }
      }
      return storeCursor !== undefined ? { items, cursor: storeCursor } : { items }
    },

    async get(path: string): Promise<ContextEntry> {
      const key = keyFor(path, false)
      const head = await store.head(key)
      if (!head) throw notFound(path)
      if (head.key !== key) throw changed()
      const meta = toMeta(head)
      if (!isInlineable(head)) {
        return { ...meta, content: { $ref: await refUrlFor(key) } }
      }
      const text = new TextDecoder().decode(await readMatchingBytes(path, key, head))
      if (mimeOf(head.contentType) === 'application/json') {
        try {
          return { ...meta, content: JSON.parse(text) }
        } catch {
          // 存量非法 JSON 按原文本返回,不让读路径 500
        }
      }
      return { ...meta, content: text }
    },

    async write(path: string, entry: ContextEntryInput): Promise<ContextEntryMeta> {
      assertWritable('write')
      const key = keyFor(path, true)
      const { body, contentType } = serializeInput(entry)
      const meta = await store.put(key, body, {
        contentType,
        metadata: entry.metadata ?? {},
        ifMatchEtag: entry.ifVersion,
      })
      return toMeta(meta)
    },

    async update(path: string, patch: ContextPatch): Promise<ContextEntryMeta> {
      assertWritable('update')
      const key = keyFor(path, true)
      if (patch.content === undefined && patch.metadata === undefined) {
        throw new TBError('invalid_argument', 'patch 至少提供 content 或 metadata 之一')
      }
      const head = await store.head(key)
      if (!head) throw notFound(path)
      if (head.key !== key) throw changed()
      if (patch.ifVersion !== undefined && patch.ifVersion !== head.etag) {
        throw new TBError('conflict', `ifVersion 不匹配:期望 ${patch.ifVersion},当前 ${head.etag}`)
      }
      let body: ObjectBody
      if (patch.content === undefined) {
        body = await readMatchingBytes(path, key, head) // 二进制安全地原样回写
      } else {
        body = typeof patch.content === 'string' ? patch.content : JSON.stringify(patch.content)
      }
      const meta = await store.put(key, body, {
        contentType: head.contentType, // ContextPatch 无 contentType 字段:保持不变
        metadata: { ...head.metadata, ...patch.metadata },
        ifMatchEtag: head.etag, // read-merge-write 防竞态
      })
      return toMeta(meta)
    },

    async delete(path: string): Promise<void> {
      assertWritable('delete')
      await store.delete(keyFor(path, true))
    },

    async search(query: string, searchOpts?: SearchOptions): Promise<Page<ContextEntryMeta>> {
      const mode = searchOpts?.mode ?? 'keyword'
      if (mode === 'semantic') {
        throw new TBError('invalid_argument', 'semantic 检索未声明(\'search:semantic\' capability)')
      }
      if (mode !== 'keyword') {
        throw new TBError('invalid_argument', `未知 search mode:'${mode}'`)
      }
      if (typeof query !== 'string' || query === '') {
        throw new TBError('invalid_argument', 'query 不能为空')
      }
      rejectFilter(searchOpts)
      const limit = clampLimit(searchOpts?.limit)
      const q = query.toLowerCase()
      const after = searchOpts?.cursor
      const items: ContextEntryMeta[] = []
      let lastKey: string | undefined
      let hasMore = false
      let storeCursor: string | undefined
      let headBudget = SEARCH_METADATA_HEAD_MAX
      // 深层遍历(不带 delimiter),只看 key 与 metadata,不拉 body;
      // list 未带 metadata(undefined,区别于 {})且路径未命中时 head 补取再匹配,
      // 补取次数以 SEARCH_METADATA_HEAD_MAX 为界,超出只按路径名匹配;
      // cursor = 最后返回条目的完整 key(对象存储按字典序列举,可续接)。
      do {
        const page = await store.list(keyPrefix, { cursor: storeCursor, limit: LIST_LIMIT_MAX })
        for (const item of page.items) {
          if ('prefix' in item) continue // 无 delimiter 不应出现,防御
          if (isDefaultStoreReservedKey(item.key)) continue
          if (after !== undefined && item.key <= after) continue
          const entryPath = entryPathOf(item.key)
          let meta = item
          let matched = entryPath.toLowerCase().includes(q)
          if (!matched) {
            let metadata = item.metadata
            if (metadata === undefined && headBudget > 0) {
              headBudget--
              const head = await store.head(item.key)
              if (head) {
                meta = head // head 的 meta 更完整(含 contentType/metadata),命中时一并采用
                metadata = head.metadata
              }
            }
            matched = Object.values(metadata ?? {}).some(v => v.toLowerCase().includes(q))
          }
          if (!matched) continue
          if (items.length < limit) {
            items.push(toMeta(meta))
            lastKey = item.key
          } else {
            hasMore = true
            break
          }
        }
        if (hasMore) break
        storeCursor = page.cursor
      } while (storeCursor !== undefined)
      return hasMore && lastKey !== undefined ? { items, cursor: lastKey } : { items }
    },
  }
}
