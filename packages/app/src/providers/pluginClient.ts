/**
 * Plugin 传输客户端:探活、契约抓取、envelope 调用。
 *
 * - plugin/v2 envelope 是独立于公开 HTBP 直连数据面的内部传输：POST {endpoint} body
 *   `{"tool":"<Method>","arguments":{...}}`；`X-TB-Context` 承载 CallContext
 *   (base64url,唯一载体)、`X-TB-Request-Id` 每次逻辑调用
 *   唯一;编解码复用 core plugin/envelope(体积守卫 ≤ 1 MiB)。
 * - Authorization 按 manifest.auth 解析:platform-token → SecretStore 保留名
 *   `plugin-token:<id>`;bearer → secretRef。
 * - 重试:仅对 retryable TBError 与网络失败重试 1 次,Request-Id 不变。
 * - 超时 30s;响应 4xx/5xx 按 TBError body 归一;`$ref` 不解引用(原样透传调用方)。
 */

import {
  assertPluginPayloadSize,
  base64urlEncode,
  type CallContext,
  encodeCallContext,
  encodePluginCall,
  HEADER_TB_CONTEXT,
  HEADER_TB_REQUEST_ID,
  HEADER_TB_UPSTREAM_AUTH,
  isTBError,
  type PluginManifest,
  type PluginProbeResult,
  pluginTokenSecretName,
  type SecretStoreImpl,
  TB_ERROR_CODES,
  TBError,
  type TBErrorCode,
} from '@tool-bridge/core'
import { readRemoteResponseBody } from './remote'

/** 单次探活/抓取/调用超时(默认 30s)。 */
const PLUGIN_TIMEOUT_MS = 30_000

/** retryable:true 仅允许在这三码上;plugin 响应的 retryable 据此消毒。 */
const RETRYABLE_CODES: ReadonlySet<TBErrorCode> = new Set<TBErrorCode>([
  'rate_limited',
  'unavailable',
  'internal',
])

/**
 * 进程内插件装配表:binding 名 → fetch handler(宿主注入,见 TbAppDeps.pluginBindings)。
 * handler 通常闭包持有插件模块与其 env(如 `req => plugin.fetch(req, env)`);
 * 懒加载放进闭包即可(首调时 import()),未挂载/未调用的插件零运行成本。
 */
export type PluginBindingHandler = (request: Request) => Response | Promise<Response>
export type PluginBindings = ReadonlyMap<string, PluginBindingHandler>

const BINDING_PREFIX = 'binding:'
/** binding 请求的合成 origin(进程内直调,不产生网络流量,仅用于构造合法 Request)。 */
const BINDING_ORIGIN = 'https://tb-plugin.internal'

function bindingNameOf(manifest: PluginManifest): string | undefined {
  return manifest.endpoint.startsWith(BINDING_PREFIX)
    ? manifest.endpoint.slice(BINDING_PREFIX.length)
    : undefined
}

/**
 * http(s) endpoint 解析(尾斜杠归一)。`binding:<name>` 不走 URL——传输在
 * {@link pluginFetch} 内直调宿主装配的 handler;直接对 binding manifest 取 URL 是编程错误。
 */
export function resolvePluginEndpoint(manifest: PluginManifest): string {
  if (manifest.endpoint.startsWith(BINDING_PREFIX)) {
    throw new TBError('internal', `plugin '${manifest.id}' 是 binding endpoint,无 URL 可解析`)
  }
  return manifest.endpoint.replace(/\/+$/, '')
}

/**
 * 传输分派:`binding:<name>` → 进程内 handler 直调(envelope 契约不变,无网络跳、
 * 无子请求);https:// → 全局 fetch。binding 未装配 → unavailable(配置错误,不重试);
 * handler 抛错与网络失败同语义(由 attempt 归一为 retryable unavailable)。
 */
async function pluginFetch(
  manifest: PluginManifest,
  bindings: PluginBindings | undefined,
  path: string,
  init: RequestInit,
): Promise<Response> {
  const name = bindingNameOf(manifest)
  if (name === undefined) {
    return await fetch(resolvePluginEndpoint(manifest) + path, {
      ...init,
      ...('distribution' in manifest ? { redirect: 'error' as const } : {}),
      signal: init.signal ?? AbortSignal.timeout(PLUGIN_TIMEOUT_MS),
    })
  }
  const handler = bindings?.get(name)
  if (handler === undefined) {
    throw new TBError('unavailable', `plugin '${manifest.id}' binding '${name}' 未在本宿主装配`, {
      retryable: false,
    })
  }
  // 进程内直调与网络分支使用同一超时，避免 handler 无上界占用请求。
  return await handler(new Request(BINDING_ORIGIN + path, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(PLUGIN_TIMEOUT_MS),
  }))
}

async function lifecycleJson(manifest: PluginManifest, response: Response): Promise<unknown> {
  if (!('distribution' in manifest)) return response.json().catch(() => null)
  try {
    const bytes = await readRemoteResponseBody(response, 256 * 1024, AbortSignal.timeout(PLUGIN_TIMEOUT_MS))
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
}

/** GET {endpoint}{healthPath} → { healthy: true };网络失败/binding 未装配按 unhealthy 报告。 */
export async function probePlugin(
  manifest: PluginManifest,
  bindings?: PluginBindings,
): Promise<PluginProbeResult> {
  let resp: Response
  try {
    resp = await pluginFetch(manifest, bindings, manifest.healthPath, {
      method: 'GET',
      headers: { accept: 'application/json' },
    })
  } catch (err) {
    return { healthy: false, detail: err instanceof Error ? err.message : String(err) }
  }
  if (!resp.ok) return { healthy: false, detail: `HTTP ${resp.status}` }
  const body = (await lifecycleJson(manifest, resp)) as { healthy?: unknown } | null
  if (body?.healthy !== true) return { healthy: false, detail: 'body 非 {healthy:true}' }
  return { healthy: true }
}

async function fetchLifecycle(
  manifest: PluginManifest,
  bindings: PluginBindings | undefined,
  seg: string,
): Promise<Response> {
  let resp: Response
  try {
    resp = await pluginFetch(manifest, bindings, `/${seg}`, {
      method: 'GET',
      headers: { accept: 'application/json' },
    })
  } catch (err) {
    if (isTBError(err)) throw err
    throw new TBError(
      'unavailable',
      `plugin ${seg} 抓取失败:${err instanceof Error ? err.message : String(err)}`,
      { retryable: true },
    )
  }
  if (!resp.ok) {
    throw new TBError('unavailable', `plugin ${seg} 返回 HTTP ${resp.status}`, {
      retryable: resp.status >= 500,
    })
  }
  return resp
}

/**
 * 抓取 `/~describe`(JSON)。供 core plugin write 流程做契约校验。
 */
export async function fetchPluginContract(
  manifest: PluginManifest,
  bindings?: PluginBindings,
): Promise<{ describe: unknown }> {
  const describeResp = await fetchLifecycle(manifest, bindings, '~describe')
  const describe = (await lifecycleJson(manifest, describeResp)) as unknown
  if (describe === null) {
    throw new TBError('invalid_argument', `plugin '${manifest.id}' 的 ~describe 非 JSON`)
  }
  // v2 起不再抓 ~help:export 在 describe 里自报 methods,少一次上游往返。
  return { describe }
}

// This handshake never invokes a business method or includes mount/upstream credentials.
export async function verifyReleaseAuth(manifest: PluginManifest, secrets: SecretStoreImpl): Promise<void> {
  if (manifest.auth.kind !== 'bearer') throw new TBError('invalid_argument', 'installed plugins require a bearer secret')
  const token = await secrets.resolve(manifest.auth.secretRef)
  if (!token) throw new TBError('invalid_argument', 'plugin bearer secret unavailable')
  const endpoint = resolvePluginEndpoint(manifest) + '/~auth'
  const probe = (headers: Record<string, string>) => fetch(endpoint, {
    method: 'HEAD', redirect: 'error', headers, signal: AbortSignal.timeout(PLUGIN_TIMEOUT_MS),
  })
  try {
    // The negative control also rejects a plugin configured to accept any nonempty bearer.
    const denied = await probe({ authorization: 'Bearer tb-probe-' + crypto.randomUUID() })
    if (denied.status !== 401 && denied.status !== 403) throw new Error()
    const accepted = await probe({ authorization: 'Bearer ' + token })
    if (accepted.status !== 204 || accepted.headers.get('x-tb-plugin-auth') !== 'plugin/v2') throw new Error()
  } catch {
    throw new TBError('unavailable', 'candidate failed the HEAD /~auth bearer check')
  }
}

export interface PluginCallOptions {
  /** 进程内插件装配表;manifest.endpoint 为 binding: 时按名直调。 */
  bindings?: PluginBindings
  /** 调用上下文,经 X-TB-Context 透传。 */
  ctx: CallContext
  manifest: PluginManifest
  /**
   * 覆盖上游凭证的取法(OAuth 托管:返回平台换来并按需刷新的 access token)。
   * 给出时**取代** upstreamAuthRef 的 secret 解析 —— 两条路的产物都是那个 header 的明文。
   *
   * `force` 为真时必须绕过"还没到期就直接用"的判断、强制刷新一次:上游可能在过期时刻前
   * 就作废了令牌(密钥轮换),而**不返回 `expires_in` 的 provider 根本没有过期时刻** ——
   * 那种情况只有 401 能告诉我们该刷新了(见下面 callPlugin 的 401 重试)。
   */
  resolveUpstreamAuth?: (opts?: { force?: boolean }) => Promise<string>
  secrets: SecretStoreImpl
  signal?: AbortSignal
  /** Cost-bearing assistant previews must not be retried after an ambiguous response. */
  singleAttempt?: boolean
  /**
   * 挂载 config.authRef:上游凭证引用。给出时每次调用 resolve 并经
   * X-TB-Upstream-Auth(base64url)注入——plugin 无须自持上游凭证。
   */
  upstreamAuthRef?: string
}

/**
 * 这个错误是否表示"上游认为凭证无效"。401 与 403 都收:各 provider 对失效令牌回哪个
 * 并不一致(有的 401、有的 403),而 `_runtime/upstreamError` 把两者都归成 permission_denied。
 */
function isOAuthUnauthorized(err: unknown): boolean {
  return isTBError(err) && err.code === 'permission_denied'
}

/** 从 SecretStore 解出上游凭证明文(非 OAuth 的常规路径)。 */
async function resolveSecretCredential(opts: PluginCallOptions): Promise<string> {
  const cred = await opts.secrets.resolve(opts.upstreamAuthRef!)
  if (cred === undefined) {
    throw new TBError(
      'unavailable',
      `plugin '${opts.manifest.id}' 上游凭证 '${opts.upstreamAuthRef!}' 无法解析`,
      { retryable: false },
    )
  }
  return cred
}

/**
 * Authorization 按 manifest.auth 从 SecretStore 解析;无法解析 → unavailable。
 *
 * **binding 插件的 platform-token 可以缺席**:进程内直调不校验 token(调用方就是平台
 * 自己,见 plugin-sdk 的 `TB_PLUGIN_IN_PROCESS`),而自动注册的内置插件刻意不 mint ——
 * mint 一个双方都不验的 token 只是徒增一份要轮转的凭证。此时不发 Authorization 头。
 *
 * 显式注册的 binding 插件仍会 mint(注册面的既有行为),那个 token 会照常发出去,
 * 插件侧照常忽略 —— 两条路都通,差别只在 SecretStore 里多不多一条记录。
 */
async function pluginAuthorization(
  manifest: PluginManifest,
  secrets: SecretStoreImpl,
): Promise<string | undefined> {
  const name
    = manifest.auth.kind === 'platform-token'
      ? pluginTokenSecretName(manifest.id)
      : manifest.auth.secretRef
  const token = await secrets.resolve(name)
  if (token === undefined) {
    if (manifest.auth.kind === 'platform-token' && manifest.endpoint.startsWith(BINDING_PREFIX)) {
      return undefined
    }
    throw new TBError('unavailable', `plugin '${manifest.id}' 凭证 '${name}' 无法解析`, {
      retryable: false,
    })
  }
  return `Bearer ${token}`
}

/** 4xx/5xx → TBError:body 是合法 TBError 形状则原样归一,否则按 HTTP 状态归一。 */
function tbErrorFromPluginResponse(status: number, text: string): TBError {
  interface WireError {
    code?: unknown
    message?: unknown
    retryable?: unknown
  }
  let body: WireError | null = null
  try {
    body = JSON.parse(text) as WireError
  } catch {
    body = null
  }
  const code = body?.code
  if (typeof code === 'string' && (TB_ERROR_CODES as readonly string[]).includes(code)) {
    const tbCode = code as TBErrorCode
    return new TBError(
      tbCode,
      typeof body?.message === 'string' ? body.message : `plugin error '${tbCode}'`,
      { retryable: body?.retryable === true && RETRYABLE_CODES.has(tbCode) },
    )
  }
  return new TBError('unavailable', `plugin returned HTTP ${status}`, {
    retryable: status >= 500,
  })
}

async function attempt(doFetch: () => Promise<Response>): Promise<unknown> {
  let resp: Response
  try {
    resp = await doFetch()
  } catch (err) {
    // binding 未装配等 TBError 原样透传(非重试语义);其余按网络失败归一。
    if (isTBError(err)) throw err
    throw new TBError(
      'unavailable',
      `plugin 调用网络失败:${err instanceof Error ? err.message : String(err)}`,
      { retryable: true },
    )
  }
  const text = await resp.text()
  if (resp.status < 200 || resp.status >= 300) throw tbErrorFromPluginResponse(resp.status, text)
  try {
    assertPluginPayloadSize(text)
  } catch {
    // 响应超 1 MiB 是 plugin 违约(应改走 $ref),归为 unavailable 而非调用方参数错。
    throw new TBError('unavailable', 'plugin 响应超过 1 MiB(更大内容应经 $ref)', {
      retryable: false,
    })
  }
  if (text === '') return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new TBError('unavailable', 'plugin 响应非 JSON', { retryable: false })
  }
}

/**
 * envelope 调用:`tool` 是**方法名**(如 "List"/"Call"),arguments 按名传递。
 * 重试 1 次(retryable TBError / 网络失败),X-TB-Request-Id 不变;响应 `$ref` 原样透传。
 * upstreamAuthRef 给出时 resolve 并经 X-TB-Upstream-Auth(base64url)注入;
 * 引用无法解析 → unavailable(与 pluginToken 同语义:配置错误即快速失败)。
 */
export async function callPlugin(
  opts: PluginCallOptions,
  method: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const body = encodePluginCall({ tool: method, arguments: args })
  // binding + 自动注册的插件没有 platform-token(双方都不验它),此时不发这个头。
  const authorization = await pluginAuthorization(opts.manifest, opts.secrets)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'accept': 'application/json',
    ...(authorization !== undefined ? { authorization } : {}),
    [HEADER_TB_CONTEXT]: encodeCallContext(opts.ctx),
    [HEADER_TB_REQUEST_ID]: crypto.randomUUID(),
  }
  // OAuth 托管的挂载:注入的是平台换来并按需刷新的 access token,而不是 secret 本身
  // (那里存的是 client 凭证)。插件侧看到的仍是同一个 header,不知道也不需要知道来源。
  const upstream = opts.resolveUpstreamAuth !== undefined
    ? await opts.resolveUpstreamAuth()
    : opts.upstreamAuthRef === undefined
      ? undefined
      : await resolveSecretCredential(opts)
  if (upstream !== undefined) {
    headers[HEADER_TB_UPSTREAM_AUTH] = base64urlEncode(new TextEncoder().encode(upstream))
  }
  const doFetch = (): Promise<Response> => {
    opts.signal?.throwIfAborted()
    return pluginFetch(opts.manifest, opts.bindings, '', { method: 'POST', headers, body, signal: opts.signal })
  }
  try {
    return await attempt(doFetch)
  } catch (err) {
    if (opts.singleAttempt) throw err
    if (isTBError(err) && err.retryable) return await attempt(doFetch)
    // OAuth 托管:401 是"该刷新了"的唯一信号。核心 `shouldRefresh` 对没有 expiresAt 的
    // 令牌(上游不返回 expires_in,规范里那是 RECOMMENDED 而非 REQUIRED)不主动刷新,
    // 全靠这里 —— 没有这一段,那类 provider 的令牌一失效就永久 403,refresh token 明明
    // 就在库里却永不使用,必须人工重新授权。
    //
    // 只重试一次、且只在 force 刷新真拿到新令牌时:刷新本身失败(refresh token 也废了)
    // 就把原始的 permission_denied 抛出去 —— 那确实需要人重新授权。
    if (isOAuthUnauthorized(err) && opts.resolveUpstreamAuth !== undefined) {
      let refreshed: string
      try {
        refreshed = await opts.resolveUpstreamAuth({ force: true })
      } catch {
        throw err
      }
      headers[HEADER_TB_UPSTREAM_AUTH] = base64urlEncode(new TextEncoder().encode(refreshed))
      return await attempt(doFetch)
    }
    throw err
  }
}
