import {
  agentInputs,
  type AgentListInput,
  type AgentProfile,
  type AgentRegisterInput,
  agentResults,
  type AgentSession,
  type AgentTask,
  type DeviceInviteInput,
  type DeviceInviteResult,
  deviceOperationDetailSchema,
  deviceOperationIdentityRequestSchema,
  deviceOperationListRequestSchema,
  deviceOperationListResponseSchema,
  type DiscoverInput,
  discoverInputSchema,
  type DiscoverResult,
  discoverResultSchema,
  type EventPublishInput,
  eventPublishSchema,
  type EventReadInput,
  type EventReadResult,
  eventReadResultSchema,
  eventReadSchema,
  type EventReceipt,
  eventReceiptSchema,
  feedbackDetailSchema,
  feedbackListSchema,
  feedbackRemoveResponseSchema,
  feedbackSubmitRequestSchema,
  feedbackSubmitResponseSchema,
  feedbackViewSchema,
  feedbackVoteRequestSchema,
  healthResponseSchema,
  helpJsonSchema,
  livenessResponseSchema,
  matchesTaskReview,
  matchesWorkspaceMaterial,
  matchesWorkspacePage,
  matchesWorkspaceRead,
  matchesWorkspaceSelection,
  type NameSuggestion,
  type NameSuggestionInput,
  nameSuggestionInputSchema,
  nameSuggestionSchema,
  nodeInputSchema,
  oauthAuthorizeRequestSchema,
  oauthAuthorizeResponseSchema,
  type PairingDecisionInput,
  type PairingDenialInput,
  pairingInputs,
  type PairingInspectInput,
  type PairingPollInput,
  type PairingPollResult,
  pairingResults,
  type PairingReview,
  type PairingStartInput,
  type PairingStartResult,
  parseAgentTarget,
  parseResourceUri,
  type ProjectReview,
  projectReviewSchema,
  readinessResponseSchema,
  registryNodeSchema,
  type SessionProof,
  type TaskCreateInput,
  taskInputs,
  type TaskListInput,
  taskMaterialsSchema,
  taskResults,
  type TaskReviewInput,
  type TaskReviewResult,
  type TaskWatchInput,
  type TaskWatchResult,
  tbErrorBodySchema,
  toolSearchPageSchema,
  toolSearchRequestSchema,
  treeJsonSchema,
  type WireDeviceOperationDetail,
  type WireDeviceOperationListRequest,
  type WireDeviceOperationSummary,
  type WireFeedbackDetail,
  type WireFeedbackList,
  type WireFeedbackSubmitRequest,
  type WireFeedbackSubmitResponse,
  type WireFeedbackView,
  type WireFeedbackVote,
  type WireHealthResponse,
  type WireHelpJson,
  type WireLivenessResponse,
  type WireNodeInput,
  type WireOAuthAuthorizeRequest,
  type WireOAuthAuthorizeResponse,
  type WirePage,
  type WireReadinessResponse,
  type WireRegistryNode,
  type WireTBErrorCode,
  type WireToolSearchPage,
  type WireToolSearchRequest,
  type WireTreeJson, type WorkChange, type WorkSnapshot,
  type WorkspaceCommand, type WorkspaceDocument, workspaceDocumentSchema, type WorkspaceInput,
  workspaceInputs, type WorkspaceLinkChange, workspaceLinkChangeSchema, type WorkspaceLinks,
  workspaceLinksInput, workspaceLinksSchema, type WorkspaceMaterial,
  workspaceMaterialSchema, workspaceMaterialTarget, type WorkspaceResult, workspaceResults, type WorkspaceSelection,
  type WorkspaceTarget,
  workspaceTarget,
  type WorkspaceToolCall,
  type WorkspaceToolInfo,
  workspaceToolInputs,
  type WorkspaceToolOutput,
  workspaceToolResults,
} from '@tool-bridge/core/protocol'
import { statusFallback, validTimeout } from '../shared/transport'

export type ClientErrorKind = 'http' | 'invalid' | 'network' | 'protocol' | 'timeout'

/** SDK client 的稳定错误面；消息不会拼入 URL、SK 或底层 fetch error。 */
export class ToolBridgeClientError extends Error {
  readonly code: WireTBErrorCode | 'network'
  readonly kind: ClientErrorKind
  /** 仅保留形如 ECONNREFUSED 的安全 transport code；绝不保留原始 error/URL。 */
  readonly networkCode?: string
  /** An in-flight edit may have been saved. Fetch a fresh view before making another decision. */
  readonly outcome?: 'unknown'
  readonly retryable: boolean
  readonly status: number

  constructor(
    code: ToolBridgeClientError['code'],
    status: number,
    message: string,
    retryable = false,
    kind: ClientErrorKind = 'http',
    networkCode?: string,
    outcome?: 'unknown',
  ) {
    super(message)
    this.name = 'ToolBridgeClientError'
    this.code = code
    this.kind = kind
    this.networkCode = networkCode
    this.outcome = outcome
    this.retryable = retryable
    this.status = status
  }
}

export type ClientQueryPrimitive = boolean | number | string
export type ClientQueryValue = ClientQueryPrimitive | readonly ClientQueryPrimitive[] | undefined

export interface ToolBridgeClientOptions {
  /** 绝对 HTTP(S) URL、同源前缀，或 Dashboard 使用的空串。 */
  baseUrl: string
  fetcher?: typeof fetch
  /** 每次认证请求重新解析，支持轮换凭据。 */
  sk?: string | (() => Promise<string | undefined> | string | undefined)
  /** 单次请求默认超时；缺省不创建 SDK timer。 */
  timeoutMs?: number
}

export interface ClientRequestOptions {
  accept?: string
  /** false 用于 health/liveness/readiness；缺省 true。 */
  authenticated?: boolean
  body?: unknown
  /** Durable device delivery retry key; emitted only in the dedicated fixed header. */
  idempotencyKey?: string
  method?: 'DELETE' | 'GET' | 'POST'
  path: string
  query?: Record<string, ClientQueryValue>
  signal?: AbortSignal
  timeoutMs?: number
}

export interface ClientRawResponse {
  contentType: string
  headers: Headers
  ok: boolean
  status: number
  text: string
}

/** Zod 及兼容 validator 的最小结构；public 方法不把 Zod 类型绑死在签名上。 */
export interface ClientResponseSchema<T> {
  safeParse(value: unknown): { data: T, success: true } | { error: unknown, success: false }
}

export interface ClientInvokeResult {
  contentType: string
  /** 网关实际选择的设备交付通道；非设备调用缺省。 */
  delivery?: 'mailbox' | 'realtime'
  json?: unknown
  ms: number
  status: number
  text: string
}

export type InvokeDelivery = 'fallback' | 'mailbox' | 'realtime'

export type ClientDeliveryResult<T>
  = | { delivery: 'mailbox', operation: WireDeviceOperationDetail }
    | { delivery: 'realtime', result: T }

export interface InvokeDeliveryOptions {
  delivery: InvokeDelivery
  idempotencyKey?: string
  signal?: AbortSignal
  ttlSeconds?: number
}

export interface GetHelpOptions {
  schemas?: boolean
  signal?: AbortSignal
}

export interface GetHelpTextOptions extends GetHelpOptions {
  representation?: 'dsl' | 'markdown'
}

export interface ToolBridgeClient {
  agents: {
    close(input: SessionProof, opts?: { signal?: AbortSignal }): Promise<{ closed: true }>
    heartbeat(input: SessionProof, opts?: { signal?: AbortSignal }): Promise<AgentSession>
    list(input?: AgentListInput, opts?: { signal?: AbortSignal }): Promise<WirePage<AgentProfile>>
    open(input: { name: string }, opts?: { signal?: AbortSignal }): Promise<AgentSession>
    register(input: AgentRegisterInput, opts?: { signal?: AbortSignal }): Promise<AgentProfile>
  }
  deviceOperations: {
    cancel(
      deviceId: string,
      operationId: string,
      opts?: { signal?: AbortSignal },
    ): Promise<WireDeviceOperationDetail>
    get(
      deviceId: string,
      operationId: string,
      opts?: { signal?: AbortSignal },
    ): Promise<WireDeviceOperationDetail>
    list(
      input: WireDeviceOperationListRequest,
      opts?: { signal?: AbortSignal },
    ): Promise<{ cursor?: string, items: WireDeviceOperationSummary[] }>
  }
  /** Lists accessible local resources. Never infer uniqueness from a partial response. */
  discover(input?: DiscoverInput, opts?: { signal?: AbortSignal }): Promise<DiscoverResult>
  events: {
    create(path: string, description?: string, opts?: { signal?: AbortSignal }): Promise<WireRegistryNode>
    publish(path: string, input: EventPublishInput, opts?: { signal?: AbortSignal }): Promise<EventReceipt>
    read(path: string, input?: EventReadInput, opts?: { signal?: AbortSignal }): Promise<EventReadResult>
  }
  feedback: {
    get(path: string, id: string, opts?: { signal?: AbortSignal }): Promise<WireFeedbackDetail>
    list(
      path: string,
      opts?: { hidden?: boolean, signal?: AbortSignal },
    ): Promise<WireFeedbackList>
    remove(path: string, id: string, opts?: { signal?: AbortSignal }): Promise<void>
    submit(
      path: string,
      input: WireFeedbackSubmitRequest,
      opts?: { signal?: AbortSignal },
    ): Promise<WireFeedbackSubmitResponse>
    vote(
      path: string,
      id: string,
      vote: WireFeedbackVote,
      opts?: { signal?: AbortSignal },
    ): Promise<WireFeedbackView>
  }
  getHealth(opts?: { signal?: AbortSignal }): Promise<WireHealthResponse>
  getHelp(path?: string, opts?: GetHelpOptions): Promise<WireHelpJson>
  getHelpText(path?: string, opts?: GetHelpTextOptions): Promise<string>
  getLiveness(opts?: { signal?: AbortSignal }): Promise<WireLivenessResponse>
  getReadiness(opts?: { signal?: AbortSignal }): Promise<WireReadinessResponse>
  getTree(path?: string, opts?: { depth?: number, signal?: AbortSignal }): Promise<WireTreeJson>
  invoke(
    commandPath: string,
    args?: unknown,
    opts?: {
      accept?: 'json' | 'markdown'
      delivery?: InvokeDelivery
      idempotencyKey?: string
      signal?: AbortSignal
      ttlSeconds?: number
    },
  ): Promise<ClientInvokeResult>
  invokeJson<T = unknown>(
    commandPath: string,
    args: unknown,
    opts: InvokeDeliveryOptions & { schema?: ClientResponseSchema<T> },
  ): Promise<ClientDeliveryResult<T>>
  invokeJson<T = unknown>(
    commandPath: string,
    args?: unknown,
    opts?: { schema?: ClientResponseSchema<T>, signal?: AbortSignal },
  ): Promise<T>
  json<T = unknown>(
    opts: ClientRequestOptions,
    schema?: ClientResponseSchema<T>,
  ): Promise<T>
  pairApprove(input: PairingDecisionInput, opts?: { signal?: AbortSignal }): Promise<PairingReview>
  pairDeny(input: PairingDenialInput, opts?: { signal?: AbortSignal }): Promise<PairingReview>
  pairInspect(input: PairingInspectInput, opts?: { signal?: AbortSignal }): Promise<PairingReview>
  /** Authorize a single-use registration. Never cache the returned invitation. */
  pairInvite(input: DeviceInviteInput, opts?: { expectedOrigin?: string, signal?: AbortSignal }): Promise<DeviceInviteResult>
  /** One poll only. The caller owns the waiting interval and cancellation. */
  pairPoll(input: PairingPollInput, opts?: { signal?: AbortSignal }): Promise<PairingPollResult>
  /** Starts a device-only flow without resolving or forwarding the client's credential. */
  pairStart(input: PairingStartInput, opts?: { signal?: AbortSignal }): Promise<PairingStartResult>
  raw(opts: ClientRequestOptions): Promise<ClientRawResponse>
  registerNode(
    input: WireNodeInput,
    opts?: { signal?: AbortSignal },
  ): Promise<WireRegistryNode>
  search(input: WireToolSearchRequest, opts?: { signal?: AbortSignal }): Promise<WireToolSearchPage>
  startOAuthAuthorization(
    path: string,
    input?: WireOAuthAuthorizeRequest,
    opts?: { signal?: AbortSignal },
  ): Promise<WireOAuthAuthorizeResponse>
  /** Preview a name. Externally assisted suggestions require an explicit mount and consent. */
  suggestName(input: NameSuggestionInput, opts?: { signal?: AbortSignal }): Promise<NameSuggestion>
  tasks: {
    cancel(input: { id: string }, opts?: { signal?: AbortSignal }): Promise<AgentTask>
    claim(input: { id: string, session: SessionProof }, opts?: { signal?: AbortSignal }): Promise<AgentTask>
    complete(input: { artifacts?: WorkspaceMaterial[], id: string, report: string, session: SessionProof }, opts?: { signal?: AbortSignal }): Promise<AgentTask>
    create(input: TaskCreateInput, opts?: { signal?: AbortSignal }): Promise<AgentTask>
    decline(input: { id: string, report: string, session: SessionProof }, opts?: { signal?: AbortSignal }): Promise<AgentTask>
    get(input: { id: string }, opts?: { signal?: AbortSignal }): Promise<AgentTask>
    list(input: TaskListInput, opts?: { signal?: AbortSignal }): Promise<WirePage<AgentTask>>
    organize(input: WorkChange, opts?: { signal?: AbortSignal }): Promise<WorkSnapshot>
    /** Read the project bound to this claim without a device credential. */
    review<T extends TaskReviewInput>(
      input: T, opts?: { signal?: AbortSignal },
    ): Promise<Extract<TaskReviewResult, { action: T['action'] }>>
    /** One read or long poll. Pass the previous cursor as after to wait for a changed inbox. */
    watch(input: TaskWatchInput, opts?: { signal?: AbortSignal }): Promise<TaskWatchResult>
    work(input: Record<string, never>, opts?: { signal?: AbortSignal }): Promise<WorkSnapshot>
  }
  text(opts: ClientRequestOptions): Promise<string>
  validateConnection(opts?: { signal?: AbortSignal }): Promise<void>
  /** Read a pinned live device project without falling back to generic tool dispatch. */
  workspace: {
    [K in WorkspaceCommand]: (
      target: WorkspaceTarget, body: WorkspaceInput<K>, opts?: { signal?: AbortSignal },
    ) => Promise<WorkspaceResult<K>>
  } & {
    callTool(input: WorkspaceToolCall, opts?: { signal?: AbortSignal }): Promise<WorkspaceToolOutput>
    changeLink(input: WorkspaceLinkChange, opts?: { signal?: AbortSignal }): Promise<WorkspaceLinks>
    links(input: Record<string, never>, opts?: { signal?: AbortSignal }): Promise<WorkspaceLinks>
    material(input: WorkspaceSelection, opts?: { signal?: AbortSignal }): Promise<WorkspaceMaterial>
    open(input: WorkspaceMaterial, opts?: { signal?: AbortSignal }): Promise<WorkspaceDocument>
    resolveTool(input: WorkspaceSelection, opts?: { signal?: AbortSignal }): Promise<WorkspaceToolInfo>
  }
}

/** Pairing can return a long-lived key. Require an unambiguous HTTPS origin, except on loopback. */
export function pairingOrigin(baseUrl: string): string | null {
  const value = baseUrl === ''
    ? (globalThis as { location?: { origin?: string } }).location?.origin
    : baseUrl
  // Check the literal authority first: URL alone normalizes dot segments, extra slashes and IPv4 aliases.
  if (!value || !/^https?:\/\/[^/\\@?#\s]+\/?$/i.test(value)) return null
  try {
    const url = new URL(value)
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null
    if (!/^[a-z0-9._-]+$/.test(url.hostname) && !url.hostname.startsWith('[')) return null
    if (url.protocol === 'https:') return url.origin
    return /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i.test(value) ? url.origin : null
  } catch {
    return null
  }
}

function normalizeBaseUrl(value: string): string {
  const baseUrl = value.replace(/\/+$/, '')
  if (/\r|\n|\?|#/.test(baseUrl) || baseUrl.startsWith('//')) {
    throw new ToolBridgeClientError(
      'invalid_argument',
      0,
      'Tool Bridge base URL is invalid',
      false,
      'invalid',
    )
  }
  const hasScheme = /^[A-Za-z][A-Za-z\d+.-]*:/.test(baseUrl)
  if (hasScheme || baseUrl.includes('://')) {
    try {
      const url = new URL(baseUrl)
      if (
        (url.protocol !== 'https:' && url.protocol !== 'http:')
        || url.username !== ''
        || url.password !== ''
      ) throw new Error('invalid')
    } catch {
      throw new ToolBridgeClientError(
        'invalid_argument',
        0,
        'Tool Bridge base URL is invalid',
        false,
        'invalid',
      )
    }
  } else if (baseUrl !== '' && !baseUrl.startsWith('/')) {
    throw new ToolBridgeClientError(
      'invalid_argument',
      0,
      'Tool Bridge base URL is invalid',
      false,
      'invalid',
    )
  }
  return baseUrl
}

/** URL parser/server decoder 都不能把一个逻辑段重解释成导航或分隔符。 */
function unsafeEncodedPathSegment(segment: string): boolean {
  let decoded: string
  try {
    decoded = decodeURIComponent(segment)
  } catch {
    return true
  }
  return decoded === '.'
    || decoded === '..'
    || decoded.includes('/')
    || decoded.includes('\\')
    || [...decoded].some((character) => {
      const code = character.charCodeAt(0)
      return code <= 31 || code === 127
    })
}

function unsafeGeneratedPathSegment(segment: string): boolean {
  let decoded: string
  try {
    decoded = decodeURIComponent(segment)
  } catch {
    return true
  }
  return decoded === '.'
    || decoded === '..'
    || [...decoded].some((character) => {
      const code = character.charCodeAt(0)
      return code <= 31 || code === 127
    })
}

function normalizeRequestPath(value: string, generatedPath = false): string {
  const withoutLeadingSlash = value.replace(/^\/+/, '')
  const segments = withoutLeadingSlash === '' ? [] : withoutLeadingSlash.split('/')
  if (
    /\r|\n|\?|#|\\/.test(withoutLeadingSlash)
    || segments.some(segment => segment === '' || (
      generatedPath ? unsafeGeneratedPathSegment(segment) : unsafeEncodedPathSegment(segment)
    ))
  ) {
    throw new ToolBridgeClientError(
      'invalid_argument',
      0,
      'Tool Bridge request path is invalid',
      false,
      'invalid',
    )
  }
  return `/${withoutLeadingSlash}`
}

function invalidRequest(): ToolBridgeClientError {
  return new ToolBridgeClientError(
    'invalid_argument',
    400,
    'invalid fixed control-plane request',
    false,
    'invalid',
  )
}

function argumentsWithDelivery(args: unknown, delivery: InvokeDelivery | undefined): unknown {
  if (delivery === undefined) return args ?? {}
  const value = args ?? {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalidRequest()
  if (Object.prototype.hasOwnProperty.call(value, '~delivery')) throw invalidRequest()
  return { ...(value as Record<string, unknown>), '~delivery': delivery }
}

function validateInvokeDeliveryOptions(opts: {
  delivery?: InvokeDelivery
  idempotencyKey?: string
  ttlSeconds?: number
}): void {
  if (
    (opts.idempotencyKey !== undefined || opts.ttlSeconds !== undefined)
    && opts.delivery !== 'mailbox'
    && opts.delivery !== 'fallback'
  ) throw invalidRequest()
  if (
    opts.ttlSeconds !== undefined
    && (!Number.isSafeInteger(opts.ttlSeconds) || opts.ttlSeconds < 1)
  ) throw invalidRequest()
}

function encodeTreePath(path: string): string {
  const normalized = path
    .trim()
    .replace(/^\/+|\/+$/g, '')
  if (normalized === '') return ''
  const segments = normalized.split('/')
  // 这是逻辑 TreePath：除真实 dot/空段外，先逐段编码。字面 `%2F`、`\\` 等
  // 是 core 允许的标识符内容；编码后不会再被 URL parser 当成导航或分隔符。
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw invalidRequest()
  }
  return segments.map(segment => encodeURIComponent(segment)).join('/')
}

function reservedPath(path: string, reserved: string, id?: string): string {
  const encoded = encodeTreePath(path)
  const base = encoded === '' ? `/${reserved}` : `/${encoded}/${reserved}`
  if (id === undefined) return base
  if (id === '' || id === '.' || id === '..') throw invalidRequest()
  return `${base}/${encodeURIComponent(id)}`
}

function queryString(query?: ClientRequestOptions['query']): string {
  if (query === undefined) return ''
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const entry of value) params.append(name, String(entry))
    } else {
      params.append(name, String(value))
    }
  }
  const value = params.toString()
  return value === '' ? '' : value
}

function redacted(value: string, secrets: readonly string[]): string {
  let result = value
  for (const secret of secrets) {
    if (secret !== '') result = result.split(secret).join('[REDACTED]')
  }
  return result
}

function sameMaterials(a?: WorkspaceMaterial[], b?: WorkspaceMaterial[]) {
  if (!a || !b) return a === b
  return a.length === b.length && a.every((ref, index) => matchesWorkspaceMaterial(ref, b[index]!))
}

function matchesWorkChange(change: WorkChange, result: WorkSnapshot) {
  if (result.revision !== change.revision + 1) return false
  const byId = new Map(result.items.map(item => [item.id, item]))
  switch (change.action) {
    case 'review': {
      const item = byId.get(change.id)
      return item && item.decision === change.decision && item.state === change.state && item.updatedAt === change.updatedAt
    }
    case 'track':
      return change.ids.every((id) => {
        const item = byId.get(id)
        if (!item || item.goal !== change.goal) return false
        if (change.followAt === undefined) return true
        if (change.followAt === null) return item.followAt === undefined
        return item.followAt !== undefined && Date.parse(item.followAt) === Date.parse(change.followAt)
      })
    case 'untrack':
      return change.ids.every(id => !byId.has(id))
    case 'clearUnavailable':
      return result.items.length + result.unavailable === change.keep.length
        && result.items.every(item => change.keep.includes(item.id))
  }
}

function protocolError(message: string): ToolBridgeClientError {
  return new ToolBridgeClientError('internal', 502, message, true, 'protocol')
}

function parseJson(text: string): unknown {
  if (text === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw protocolError('gateway returned invalid JSON')
  }
}

function parsed<T>(value: unknown, schema: ClientResponseSchema<T>): T {
  const result = schema.safeParse(value)
  if (!result.success) throw protocolError('gateway returned an invalid fixed control-plane response')
  return result.data
}

function parseRequest<T>(value: unknown, schema: ClientResponseSchema<T>): T {
  const result = schema.safeParse(value)
  if (!result.success) throw invalidRequest()
  return result.data
}

/** Validate the operation names before showing an approval prompt or sending a request. */
export function parseNameSuggestionInput(value: unknown): NameSuggestionInput {
  return parseRequest(value, nameSuggestionInputSchema)
}

/** Validate a locally stored session without echoing its secret on failure. */
export function parseAgentSession(value: unknown): AgentSession {
  return parseRequest(value, agentResults.open)
}

/** Validate a device project review without accepting a manual version declaration. */
export function parseProjectReview(value: unknown): ProjectReview {
  return parseRequest(value, projectReviewSchema)
}

/** Validate the reference shape locally. Opening the material still checks its source and version. */
export function parseWorkspaceMaterial(value: unknown): WorkspaceMaterial {
  return parseRequest(value, workspaceMaterialSchema)
}

/** Apply the same size and uniqueness limits as the task endpoints. */
export function parseTaskMaterials(value: unknown): WorkspaceMaterial[] {
  return parseRequest(value, taskMaterialsSchema)
}

/** Keep local session metadata out of requests carrying proof of possession. */
export function sessionProofOf(value: SessionProof): SessionProof {
  const full = agentResults.open.safeParse(value)
  if (!full.success) return parseRequest(value, agentInputs.heartbeat)
  const { name, sessionId, token } = full.data
  return { name, sessionId, token }
}

function responseError(
  response: ClientRawResponse,
  secrets: readonly string[],
): ToolBridgeClientError {
  let body: unknown
  try {
    body = response.text === '' ? undefined : JSON.parse(response.text)
  } catch {
    body = undefined
  }
  const known = tbErrorBodySchema.safeParse(body)
  if (known.success) {
    return new ToolBridgeClientError(
      known.data.code,
      response.status,
      redacted(known.data.message, secrets),
      known.data.retryable,
      'http',
    )
  }
  const fallback = statusFallback(response.status)
  return new ToolBridgeClientError(
    fallback.code,
    response.status,
    `gateway returned HTTP ${response.status}`,
    fallback.retryable,
    'http',
  )
}

/** 建立 Web-standard、宿主中立的 Tool Bridge 固定控制面 client。 */
export function createToolBridgeClient(options: ToolBridgeClientOptions): ToolBridgeClient {
  const configuredUrl = options.baseUrl
  const baseUrl = normalizeBaseUrl(configuredUrl)
  const fetcher = options.fetcher ?? globalThis.fetch
  const responseSecrets = new WeakMap<ClientRawResponse, readonly string[]>()
  if (typeof fetcher !== 'function') {
    throw new ToolBridgeClientError(
      'invalid_argument',
      0,
      'Tool Bridge client requires fetch',
      false,
      'invalid',
    )
  }
  if (options.timeoutMs !== undefined && !validTimeout(options.timeoutMs)) throw invalidRequest()

  const resolveSk = async (): Promise<string | undefined> => {
    const value = typeof options.sk === 'function' ? await options.sk() : options.sk
    if (value === undefined) return undefined
    if (typeof value !== 'string' || value.trim() === '' || /\r|\n/.test(value)) {
      throw new ToolBridgeClientError(
        'invalid_argument',
        0,
        'Tool Bridge credential is invalid',
        false,
        'invalid',
      )
    }
    return value
  }

  const requestRaw = async (
    request: ClientRequestOptions,
    generatedPath = false,
    policy: { requireKey?: boolean, secureOrigin?: boolean } = {},
  ): Promise<ClientRawResponse> => {
    const target = policy.secureOrigin ? pairingOrigin(configuredUrl) : baseUrl
    if (target === null) {
      throw new ToolBridgeClientError(
        'invalid_argument', 0, 'This request requires an HTTPS origin (HTTP only on loopback)', false, 'invalid',
      )
    }
    const timeoutMs = request.timeoutMs ?? options.timeoutMs
    if (timeoutMs !== undefined && !validTimeout(timeoutMs)) throw invalidRequest()
    const sk = request.authenticated === false ? undefined : await resolveSk()
    if (policy.requireKey && sk === undefined) {
      throw new ToolBridgeClientError('permission_denied', 401, 'A Tool Bridge credential is required', false, 'invalid')
    }
    const secrets = sk === undefined ? [] : [sk, `Bearer ${sk}`]
    const headers = new Headers()
    try {
      if (sk !== undefined) headers.set('authorization', `Bearer ${sk}`)
      if (request.accept !== undefined) headers.set('accept', request.accept)
      if (request.body !== undefined) headers.set('content-type', 'application/json')
      if (request.idempotencyKey !== undefined) {
        if (
          request.idempotencyKey.length < 1
          || request.idempotencyKey.length > 255
          || /[\r\n\0]/.test(request.idempotencyKey)
        ) throw invalidRequest()
        headers.set('x-tb-idempotency-key', request.idempotencyKey)
      }
    } catch {
      throw invalidRequest()
    }

    const query = queryString(request.query)
    const path = normalizeRequestPath(request.path, generatedPath)
    const url = query === '' ? `${target}${path}` : `${target}${path}?${query}`
    let body: string | undefined
    if (request.body !== undefined) {
      try {
        body = JSON.stringify(request.body)
      } catch {
        throw invalidRequest()
      }
      if (body === undefined) throw invalidRequest()
    }

    let timeoutSignal: AbortSignal | undefined
    let signal: AbortSignal | undefined
    try {
      timeoutSignal = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs)
      signal = request.signal === undefined
        ? timeoutSignal
        : timeoutSignal === undefined
          ? request.signal
          : AbortSignal.any([request.signal, timeoutSignal])
    } catch {
      throw invalidRequest()
    }

    let response: Response
    try {
      const requestHeaders = Object.fromEntries(headers.entries())
      response = await fetcher(url, {
        method: request.method ?? 'GET',
        headers: requestHeaders,
        ...(body === undefined ? {} : { body }),
        credentials: 'omit',
        // 固定控制面请求会携带 SK/capability；任何重定向都视为部署错误并 fail closed。
        redirect: 'error',
        ...(signal === undefined ? {} : { signal }),
      })
    } catch (error) {
      if (request.signal?.aborted) throw error
      if (timeoutSignal?.aborted) {
        throw new ToolBridgeClientError(
          'unavailable',
          0,
          'Tool Bridge request timed out',
          true,
          'timeout',
        )
      }
      const rawCode = (error as { cause?: { code?: unknown } }).cause?.code
      const networkCode = typeof rawCode === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(rawCode)
        ? rawCode
        : undefined
      throw new ToolBridgeClientError(
        'network',
        0,
        'Tool Bridge request failed',
        true,
        'network',
        networkCode,
      )
    }

    let text: string
    try {
      text = await response.text()
    } catch (error) {
      if (request.signal?.aborted) throw error
      if (timeoutSignal?.aborted) {
        throw new ToolBridgeClientError(
          'unavailable',
          0,
          'Tool Bridge request timed out',
          true,
          'timeout',
        )
      }
      throw new ToolBridgeClientError(
        'network',
        0,
        'Tool Bridge response stream failed',
        true,
        'network',
      )
    }
    const result: ClientRawResponse = {
      contentType: response.headers.get('content-type') ?? '',
      headers: response.headers,
      ok: response.ok,
      status: response.status,
      text,
    }
    responseSecrets.set(result, secrets)
    return result
  }

  const raw = async (request: ClientRequestOptions): Promise<ClientRawResponse> =>
    await requestRaw(request)

  const requestJson = async <T = unknown>(
    request: ClientRequestOptions,
    schema?: ClientResponseSchema<T>,
    generatedPath = false,
  ): Promise<T> => {
    const response = await requestRaw(
      { ...request, accept: request.accept ?? 'application/json' },
      generatedPath,
    )
    if (!response.ok) throw responseError(response, responseSecrets.get(response) ?? [])
    const value = parseJson(response.text)
    return schema === undefined ? value as T : parsed(value, schema)
  }

  const json = async <T = unknown>(
    request: ClientRequestOptions,
    schema?: ClientResponseSchema<T>,
  ): Promise<T> => await requestJson(request, schema)

  const requestText = async (
    request: ClientRequestOptions,
    generatedPath = false,
  ): Promise<string> => {
    const response = await requestRaw(request, generatedPath)
    if (!response.ok) throw responseError(response, responseSecrets.get(response) ?? [])
    return response.text
  }

  const text = async (request: ClientRequestOptions): Promise<string> => await requestText(request)

  const invoke = async (
    commandPath: string,
    args: unknown = {},
    opts: {
      accept?: 'json' | 'markdown'
      delivery?: InvokeDelivery
      idempotencyKey?: string
      signal?: AbortSignal
      ttlSeconds?: number
    } = {},
  ): Promise<ClientInvokeResult> => {
    validateInvokeDeliveryOptions(opts)
    const started = Date.now()
    const response = await requestRaw({
      method: 'POST',
      path: `/${encodeTreePath(commandPath)}`,
      body: argumentsWithDelivery(args, opts.delivery),
      accept: opts.accept === 'markdown' ? 'text/markdown' : 'application/json',
      ...(opts.idempotencyKey === undefined ? {} : { idempotencyKey: opts.idempotencyKey }),
      ...(opts.ttlSeconds === undefined ? {} : { query: { ttlSeconds: opts.ttlSeconds } }),
      signal: opts.signal,
    }, true)
    if (!response.ok) throw responseError(response, responseSecrets.get(response) ?? [])
    const result: ClientInvokeResult = {
      contentType: response.contentType,
      ...(response.headers.get('x-tb-delivery') === 'mailbox'
        || response.headers.get('x-tb-delivery') === 'realtime'
        ? { delivery: response.headers.get('x-tb-delivery') as 'mailbox' | 'realtime' }
        : {}),
      ms: Math.round(Date.now() - started),
      status: response.status,
      text: response.text,
    }
    if (response.contentType.includes('application/json')) {
      try {
        result.json = response.text === '' ? undefined : JSON.parse(response.text)
      } catch {
        // 动态 HTBP 仍保留原始 text；固定控制面与 invokeJson 会 fail closed。
      }
    }
    return result
  }

  const invokeJson = async <T = unknown>(
    commandPath: string,
    args: unknown = {},
    opts: {
      delivery?: InvokeDelivery
      idempotencyKey?: string
      schema?: ClientResponseSchema<T>
      signal?: AbortSignal
      ttlSeconds?: number
    } = {},
  ): Promise<ClientDeliveryResult<T> | T> => {
    validateInvokeDeliveryOptions(opts)
    const response = await requestRaw({
      method: 'POST',
      path: `/${encodeTreePath(commandPath)}`,
      body: argumentsWithDelivery(args, opts.delivery),
      ...(opts.idempotencyKey === undefined ? {} : { idempotencyKey: opts.idempotencyKey }),
      ...(opts.ttlSeconds === undefined ? {} : { query: { ttlSeconds: opts.ttlSeconds } }),
      signal: opts.signal,
      accept: 'application/json',
    }, true)
    if (!response.ok) throw responseError(response, responseSecrets.get(response) ?? [])
    const value = parseJson(response.text)
    if (opts.delivery !== undefined) {
      if (response.status === 202) {
        return {
          delivery: 'mailbox',
          operation: parsed(value, deviceOperationDetailSchema),
        }
      }
      return {
        delivery: 'realtime',
        result: opts.schema === undefined ? value as T : parsed(value, opts.schema),
      }
    }
    return opts.schema === undefined ? value as T : parsed(value, opts.schema)
  }

  // Pairing codes, session proofs, task content or resource names may be echoed in error
  // bodies. Preserve the stable error category but never forward their text.
  const privateResult = <T>(response: ClientRawResponse, schema: ClientResponseSchema<T>, operation: string): T => {
    if (!response.ok) {
      const error = responseError(response, responseSecrets.get(response) ?? [])
      throw new ToolBridgeClientError(error.code, error.status, `${operation} failed (${error.code})`, error.retryable)
    }
    return parsed(parseJson(response.text), schema)
  }

  const pair = async <T>(
    action: keyof typeof pairingInputs,
    input: unknown,
    schema: ClientResponseSchema<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    const review = action !== 'start' && action !== 'poll'
    const body = parseRequest<Record<string, unknown>>(input, pairingInputs[action])
    const response = await requestRaw({
      path: `/~device/pair/${action}`, method: 'POST', accept: 'application/json',
      body, signal, authenticated: review,
    }, false, { requireKey: review, secureOrigin: true })
    return privateResult(response, schema, 'Device pairing')
  }

  const collaborate = async <T>(
    path: `/~agents/${keyof typeof agentInputs}` | `/~tasks/${keyof typeof taskInputs}`,
    body: unknown,
    schema: ClientResponseSchema<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    const response = await requestRaw({
      path, method: 'POST', accept: 'application/json', body, signal,
    }, false, { requireKey: true, secureOrigin: true })
    return privateResult(response, schema, 'Agent collaboration')
  }

  const workspaceRequest = async <T>(
    target: WorkspaceTarget, command: WorkspaceCommand, body: unknown,
    schema: ClientResponseSchema<T>, signal?: AbortSignal,
  ) => {
    const { deviceId, name } = parseRequest(target, workspaceTarget)
    const response = await requestRaw({
      path: `/~workspace/device/${deviceId}/projects/${name}/${command}`,
      method: 'POST', accept: 'application/json', body, signal,
    }, false, { requireKey: true, secureOrigin: true })
    return privateResult(response, schema, 'Workspace access')
  }

  const transfer = async <T>(
    path: 'links/list' | 'links/change' | 'materials/open' | 'materials/resolve' | 'tools/resolve' | 'tools/call',
    body: unknown, schema: ClientResponseSchema<T>, signal?: AbortSignal,
  ) => {
    const response = await requestRaw({
      path: '/~workspace/' + path, method: 'POST', accept: 'application/json', body, signal,
    }, false, { requireKey: true, secureOrigin: true })
    return privateResult(response, schema, 'Workspace transfer')
  }

  const taskAction = async (
    action: 'cancel' | 'claim' | 'complete' | 'decline' | 'get',
    input: { artifacts?: WorkspaceMaterial[], id: string, report?: string, session?: SessionProof },
    signal?: AbortSignal,
  ): Promise<AgentTask> => {
    const projected = input?.session ? { ...input, session: sessionProofOf(input.session) } : input
    const body = parseRequest<typeof input>(projected, taskInputs[action])
    const result = await collaborate(`/~tasks/${action}`, body, taskResults[action], signal)
    if (result.id !== body.id) throw protocolError('Unexpected task ID')
    if (body.session && (result.claimantId !== body.session.sessionId
      || parseAgentTarget(result.to).name !== body.session.name)) throw protocolError('Unexpected task claimant')
    if (action === 'complete' && !sameMaterials(body.artifacts, result.artifacts)) throw protocolError('Unexpected task artifacts')
    if (body.report !== undefined && body.report !== result.report) throw protocolError('Unexpected task report')
    return result
  }

  const getReadiness = async (opts: { signal?: AbortSignal } = {}): Promise<WireReadinessResponse> => {
    const response = await raw({ path: '/readyz', authenticated: false, signal: opts.signal })
    if (response.status !== 200 && response.status !== 503) throw responseError(response, [])
    return parsed(parseJson(response.text), readinessResponseSchema)
  }

  const registerNode: ToolBridgeClient['registerNode'] = async (input, opts = {}) => {
    const body = parseRequest(input, nodeInputSchema) as WireNodeInput
    return await requestJson({
      method: 'POST',
      path: reservedPath(body.path, '~register'),
      body,
      signal: opts.signal,
    }, registryNodeSchema, true)
  }

  return {
    raw,
    json,
    text,
    invoke,
    invokeJson,
    agents: {
      async register(input, opts) {
        const body = parseRequest(input, agentInputs.register)
        const result = await collaborate('/~agents/register', body, agentResults.register, opts?.signal)
        if (result.name !== body.name) throw protocolError('Unexpected agent name')
        return result
      },
      async list(input = {}, opts) {
        const body = parseRequest(input, agentInputs.list)
        const result = await collaborate('/~agents/list', body, agentResults.list, opts?.signal)
        if (body.name && result.items.some(item => item.name !== body.name)) throw protocolError('Unexpected agent name')
        return result
      },
      async open(input, opts) {
        const body = parseRequest(input, agentInputs.open)
        const result = await collaborate('/~agents/open', body, agentResults.open, opts?.signal)
        if (result.name !== body.name) throw protocolError('Unexpected agent name')
        return result
      },
      async heartbeat(input, opts) {
        const body = sessionProofOf(input)
        const result = await collaborate('/~agents/heartbeat', body, agentResults.heartbeat, opts?.signal)
        if (result.name !== body.name || result.sessionId !== body.sessionId) throw protocolError('Unexpected agent session')
        return result
      },
      async close(input, opts) {
        return collaborate('/~agents/close', sessionProofOf(input), agentResults.close, opts?.signal)
      },
    },
    workspace: {
      async resolveTool(input, opts) {
        const body = parseRequest(input, workspaceToolInputs.resolve)
        const result = await transfer('tools/resolve', body, workspaceToolResults.resolve, opts?.signal)
        if (!matchesWorkspaceSelection(body, result) || result.command !== parseResourceUri(body.uri)?.selector) {
          throw protocolError('Unexpected workspace tool')
        }
        return result
      },
      async callTool(input, opts) {
        const body = parseRequest(input, workspaceToolInputs.call)
        const result = await transfer('tools/call', body, workspaceToolResults.call, opts?.signal)
        if (!matchesWorkspaceSelection(body, result) || result.sourceId !== body.sourceId) throw protocolError('Unexpected tool source')
        return result
      },
      links(input, opts) {
        return transfer('links/list', parseRequest(input, workspaceLinksInput), workspaceLinksSchema, opts?.signal)
      },
      async changeLink(input, opts) {
        const body = parseRequest(input, workspaceLinkChangeSchema)
        try {
          const result = await transfer('links/change', body, workspaceLinksSchema, opts?.signal)
          const match = body.action === 'propose'
            ? result.items.some(item => item.status === 'proposed'
              && matchesWorkspaceMaterial(body.left, item.left) && matchesWorkspaceMaterial(body.right, item.right))
            : body.action === 'confirm'
              ? result.items.some(item => item.id === body.id && item.status === 'confirmed')
              : !result.items.some(item => item.id === body.id) && !result.unavailable.includes(body.id)
          if (result.revision !== body.revision + 1 || !match) throw protocolError('Unexpected material link receipt')
          return result
        } catch (error) {
          if (!(error instanceof ToolBridgeClientError) || error.kind === 'invalid'
            || (error.kind === 'http' && error.status < 500 && error.status !== 408)) throw error
          throw new ToolBridgeClientError(error.code, error.status, 'Unknown link outcome. Read links before another edit.',
            false, error.kind, error.networkCode, 'unknown')
        }
      },
      async material(input, opts) {
        const body = parseRequest(input, workspaceMaterialTarget)
        const result = await transfer('materials/resolve', body, workspaceMaterialSchema, opts?.signal)
        if (!matchesWorkspaceSelection(body, result)) throw protocolError('Unexpected workspace material')
        return result
      },
      async open(input, opts) {
        const body = parseRequest(input, workspaceMaterialSchema)
        const result = await transfer('materials/open', body, workspaceDocumentSchema, opts?.signal)
        if (!matchesWorkspaceMaterial(body, result)) throw protocolError('Unexpected workspace material version')
        return result
      },
      async info(target, input, opts) {
        const body = parseRequest(input, workspaceInputs.info)
        const address = parseRequest(target, workspaceTarget)
        const result = await workspaceRequest(address, 'info', body, workspaceResults.info, opts?.signal)
        if (result.deviceId !== address.deviceId || result.name !== address.name) {
          throw new ToolBridgeClientError('conflict', 409, 'Project identity changed')
        }
        return result
      },
      async list(target, input, opts) {
        const body = parseRequest(input, workspaceInputs.list)
        const result = await workspaceRequest(target, 'list', body, workspaceResults.list, opts?.signal)
        if (body.listingVersion && body.listingVersion !== result.listingVersion) {
          throw new ToolBridgeClientError('conflict', 409, 'Directory listing changed')
        }
        if (!matchesWorkspacePage(body, result)) throw protocolError('Unexpected directory page')
        return result
      },
      async read(target, input, opts) {
        const body = parseRequest(input, workspaceInputs.read)
        const result = await workspaceRequest(target, 'read', body, workspaceResults.read, opts?.signal)
        if (!matchesWorkspaceRead(body, result)) throw protocolError('Unexpected file range')
        return result
      },
      async grep(target, input, opts) {
        const body = parseRequest(input, workspaceInputs.grep)
        const result = await workspaceRequest(target, 'grep', body, workspaceResults.grep, opts?.signal)
        if (!matchesWorkspacePage(body, result)) throw protocolError('Unexpected search page')
        return result
      },
    },
    tasks: {
      work: (input, opts) => collaborate('/~tasks/work', parseRequest(input, taskInputs.work), taskResults.work, opts?.signal),
      async organize(input, opts) {
        const body = parseRequest(input, taskInputs.organize)
        try {
          const result = await collaborate('/~tasks/organize', body, taskResults.organize, opts?.signal)
          if (!matchesWorkChange(body, result)) throw protocolError('Unexpected follow-up receipt')
          return result
        } catch (error) {
          if (!(error instanceof ToolBridgeClientError) || error.kind === 'invalid'
            || (error.kind === 'http' && (error.status === 501 || (error.status < 500 && error.status !== 408)))) throw error
          throw new ToolBridgeClientError(error.code, error.status, 'Follow-up result unknown. Read tracked work before another edit.',
            false, error.kind, error.networkCode, 'unknown')
        }
      },
      async create(input, opts) {
        const body = parseRequest(input, taskInputs.create)
        const result = await collaborate('/~tasks/create', body, taskResults.create, opts?.signal)
        if (!sameMaterials(body.inputs, result.inputs) || result.to !== body.to || result.requestId !== body.requestId || result.instruction !== body.instruction
          || result.project?.uri !== body.project || result.reference !== body.reference || result.version !== body.version) {
          throw protocolError('Unexpected task receipt')
        }
        return result
      },
      async list(input, opts) {
        return collaborate('/~tasks/list', parseRequest(input, taskInputs.list), taskResults.list, opts?.signal)
      },
      async review<T extends TaskReviewInput>(input: T, opts?: { signal?: AbortSignal }) {
        const projected = input?.session ? { ...input, session: sessionProofOf(input.session) } : input
        const body = parseRequest(projected, taskInputs.review)
        const result = await collaborate('/~tasks/review', body, taskResults.review, opts?.signal)
        if (!matchesTaskReview(body, result)) throw protocolError('Unexpected task review action or page')
        return result as Extract<TaskReviewResult, { action: T['action'] }>
      },
      async watch(input, opts) {
        const projected = input?.session ? { ...input, session: sessionProofOf(input.session) } : input
        return collaborate('/~tasks/watch', parseRequest(projected, taskInputs.watch), taskResults.watch, opts?.signal)
      },
      get: (input, opts) => taskAction('get', input, opts?.signal),
      cancel: (input, opts) => taskAction('cancel', input, opts?.signal),
      claim: (input, opts) => taskAction('claim', input, opts?.signal),
      complete: (input, opts) => taskAction('complete', input, opts?.signal),
      decline: (input, opts) => taskAction('decline', input, opts?.signal),
    },
    pairInvite: async (input, opts) => {
      if (opts?.expectedOrigin !== undefined && opts.expectedOrigin !== pairingOrigin(configuredUrl)) throw invalidRequest()
      return pair('invite', input, pairingResults.invite, opts?.signal)
    },
    pairStart: (input, opts) => pair('start', input, pairingResults.start, opts?.signal),
    pairPoll: (input, opts) => pair('poll', input, pairingResults.poll, opts?.signal),
    pairInspect: (input, opts) => pair('inspect', input, pairingResults.inspect, opts?.signal),
    pairApprove: (input, opts) => pair('approve', input, pairingResults.approve, opts?.signal),
    pairDeny: (input, opts) => pair('deny', input, pairingResults.deny, opts?.signal),
    events: {
      create: (path, description = 'Event topic', opts) => registerNode({ path: path.trim().replace(/^\/+|\/+$/g, '').toLowerCase(), kind: 'topic', description }, opts),
      publish: (path, input, opts = {}) => requestJson({
        method: 'POST', path: `/${encodeTreePath(path)}/publish`,
        body: parseRequest(input, eventPublishSchema), signal: opts.signal,
      }, eventReceiptSchema, true),
      read: (path, input = {}, opts = {}) => requestJson({
        method: 'POST', path: `/${encodeTreePath(path)}/read`,
        body: parseRequest(input, eventReadSchema), signal: opts.signal,
      }, eventReadResultSchema, true),
    },
    deviceOperations: {
      async get(deviceId, operationId, opts = {}) {
        const body = parseRequest({ deviceId, operationId }, deviceOperationIdentityRequestSchema)
        return await json({
          method: 'POST',
          path: '/~device/operations/get',
          body,
          signal: opts.signal,
        }, deviceOperationDetailSchema)
      },
      async list(input, opts = {}) {
        const body = parseRequest(input, deviceOperationListRequestSchema)
        return await json({
          method: 'POST',
          path: '/~device/operations/list',
          body,
          signal: opts.signal,
        }, deviceOperationListResponseSchema)
      },
      async cancel(deviceId, operationId, opts = {}) {
        const body = parseRequest({ deviceId, operationId }, deviceOperationIdentityRequestSchema)
        return await json({
          method: 'POST',
          path: '/~device/operations/cancel',
          body,
          signal: opts.signal,
        }, deviceOperationDetailSchema)
      },
    },
    async getHelp(path = '', opts = {}) {
      return await requestJson({
        path: reservedPath(path, '~help'),
        query: opts.schemas ? { schemas: '1' } : undefined,
        signal: opts.signal,
      }, helpJsonSchema, true)
    },
    async getHelpText(path = '', opts = {}) {
      return await requestText({
        path: reservedPath(path, '~help'),
        query: opts.schemas ? { schemas: '1' } : undefined,
        accept: opts.representation === 'dsl' ? 'text/plain' : 'text/markdown',
        signal: opts.signal,
      }, true)
    },
    async getTree(path = '', opts = {}) {
      return await requestJson({
        path: reservedPath(path, '~tree'),
        query: opts.depth === undefined ? undefined : { depth: opts.depth },
        signal: opts.signal,
      }, treeJsonSchema, true)
    },
    async discover(input = {}, opts = {}) {
      const body = parseRequest(input, discoverInputSchema)
      const response = await requestRaw({
        path: '/~discover', method: 'POST', accept: 'application/json', body, signal: opts.signal,
      }, false, { requireKey: true })
      return privateResult(response, discoverResultSchema, 'Resource discovery')
    },
    async suggestName(input, opts = {}) {
      const body = parseNameSuggestionInput(input)
      const response = await requestRaw({
        path: '/~assistant/name', method: 'POST', accept: 'application/json', body, signal: opts.signal,
      }, false, { requireKey: true, secureOrigin: body.allowExternal === true })
      const result = privateResult(response, nameSuggestionSchema, 'Name suggestion')
      if (result.source === 'deepseek' && !body.allowExternal) throw protocolError('Unexpected suggestion source')
      return result
    },
    async search(input, opts = {}) {
      const body = parseRequest(input, toolSearchRequestSchema)
      return await json({ method: 'POST', path: '/~search', body, signal: opts.signal }, toolSearchPageSchema)
    },
    registerNode,
    async startOAuthAuthorization(path, input = {}, opts = {}) {
      const body = parseRequest(input, oauthAuthorizeRequestSchema)
      return await requestJson({
        method: 'POST',
        path: reservedPath(path, '~authorize'),
        ...(Object.keys(body).length === 0 ? {} : { body }),
        signal: opts.signal,
      }, oauthAuthorizeResponseSchema, true)
    },
    async validateConnection(opts = {}) {
      await json({ path: '/~help', signal: opts.signal }, helpJsonSchema)
    },
    async getHealth(opts = {}) {
      return await json({ path: '/healthz', authenticated: false, signal: opts.signal }, healthResponseSchema)
    },
    async getLiveness(opts = {}) {
      return await json({ path: '/livez', authenticated: false, signal: opts.signal }, livenessResponseSchema)
    },
    getReadiness,
    feedback: {
      async list(path, opts = {}) {
        return await requestJson({
          path: reservedPath(path, '~feedback'),
          query: opts.hidden ? { hidden: '1' } : undefined,
          signal: opts.signal,
        }, feedbackListSchema, true)
      },
      async get(path, id, opts = {}) {
        return await requestJson({
          path: reservedPath(path, '~feedback', id),
          signal: opts.signal,
        }, feedbackDetailSchema, true)
      },
      async submit(path, input, opts = {}) {
        const body = parseRequest(input, feedbackSubmitRequestSchema)
        return await requestJson({
          method: 'POST',
          path: reservedPath(path, '~feedback'),
          body,
          signal: opts.signal,
        }, feedbackSubmitResponseSchema, true)
      },
      async vote(path, id, vote, opts = {}) {
        const body = parseRequest({ vote }, feedbackVoteRequestSchema)
        return await requestJson({
          method: 'POST',
          path: reservedPath(path, '~feedback', id),
          body,
          signal: opts.signal,
        }, feedbackViewSchema, true)
      },
      async remove(path, id, opts = {}) {
        await requestJson({
          method: 'DELETE',
          path: reservedPath(path, '~feedback', id),
          signal: opts.signal,
        }, feedbackRemoveResponseSchema, true)
      },
    },
  }
}
