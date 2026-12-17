/**
 * 公共类型。
 *
 * 原样转写规范中的 TS 定义;此处仅补充实现所需的最小派生(如 ACTIONS 常量表)。
 */

/** 资源 URI。 */
export type URI = string
/** 树上路径,'/' 分隔,不含保留段;如 "docs/context7"。 */
export type TreePath = string
/** ISO 8601, UTC。 */
export type Timestamp = string

export interface Page<T> {
  /** 存在则表示还有下一页;传回 List 继续。 */
  cursor?: string
  items: T[]
}

export interface ListOptions {
  cursor?: string
  /** 键集合由各接口 ~help 声明;未声明的键 → invalid_argument。 */
  filter?: Record<string, string>
  /** 规范默认 50、上限 200,超上限静默钳制。 */
  limit?: number
}

/** List limit 的规范默认与上限。 */
export const LIST_LIMIT_DEFAULT = 50
export const LIST_LIMIT_MAX = 200

/** "user:alice" | "agent:researcher" | "device:build-01"。 */
export type OwnerRef = string

export interface CallContext {
  /** 平台→Plugin envelope 专用:本次调用命中该 plugin 的哪个 export(v2 多 export 路由)。 */
  exportId?: string
  /** 本次调用使用的 SK 的 id(非明文)。 */
  keyId: string
  /** 平台→Plugin envelope 专用:挂载节点 config.providerConfig 透传(每挂载非敏感配置)。 */
  mountConfig?: Record<string, unknown>
  /** 平台→Plugin envelope 专用:本次调用来自哪个挂载节点(同一 plugin 可多路径挂载)。 */
  mountPath?: TreePath
  owner: OwnerRef
  /** 反向注册路径收紧规则;缺省按非保留根放行。 */
  registerPaths?: TreePath[]
  scopes: Scope[]
  /** 全链路观测。 */
  traceId: string
}

// ---------- Auth ----------

export type Action = 'read' | 'write' | 'call' | 'register' | 'admin'

export const ACTIONS: readonly Action[] = ['read', 'write', 'call', 'register', 'admin']

export interface Scope {
  actions: Action[]
  /** 默认 allow;deny 优先于一切 allow。 */
  effect?: 'allow' | 'deny'
  /** 树路径 glob:"**" | "docs/**" | "device/build-01/**"。 */
  pattern: string
}

export interface SecretKey {
  createdAt: Timestamp
  description?: string
  /** 吊销 = Update{disabled:true} 或 Delete。 */
  disabled?: boolean
  /** 过期视同 disabled。 */
  expiresAt?: Timestamp
  /** sha256(明文);明文仅在签发响应中出现一次。 */
  hash: string
  /** key id(可公开,审计用)。 */
  id: string
  owner: OwnerRef
  /** Digest of the exact access approved by an administrator, never a client field. */
  pairedAccessHash?: string
  /** Immutable device identity on a paired credential. Never accepted as user input. */
  pairedDeviceId?: string
  /** 反向注册路径约束;缺省见规则 b。 */
  registerPaths?: TreePath[]
  /** 空数组 = 无任何权限。 */
  scopes: Scope[]
}

export interface SecretKeyInput {
  description?: string
  expiresAt?: Timestamp
  owner: OwnerRef
  registerPaths?: TreePath[]
  scopes: Scope[]
}

// ---------- Tree ----------

export type NodeKind
  = | 'topic'
    | 'directory'
    | 'mcp'
    | 'http'
    | 'builtin'
    | 'context'
    | 'device'
    | 'remote'
    | 'tool'
    | 'skillhub'

export const NODE_KINDS: readonly NodeKind[] = [
  'topic',
  'directory',
  'mcp',
  'http',
  'builtin',
  'context',
  'device',
  'remote',
  'tool',
  'skillhub',
]

export interface TreeNode {
  /** 按 kind 区分。 */
  config?: NodeConfig
  createdAt: Timestamp
  /** 一句话;上级 ~help 列子节点时展示。 */
  description: string
  /** 设备最后一次 hello 的环境快照；仅网关写入，不作为权限依据。 */
  deviceEnvironment?: DeviceEnvironment
  /** 仅设备挂载根:hello 中声明的稳定设备身份。由设备注册流程写入,不接受普通 NodeInput。 */
  deviceId?: string
  deviceReportedAt?: Timestamp
  kind: NodeKind
  /** 仅 device:最近一次观察到设备存活(hello / 心跳 / 成功调用)的时刻。缺省表示从未观察或旧数据;
   *  freshness 判定见 device/presence.ts。写路径专用,不经普通注册面。 */
  lastSeenAt?: Timestamp
  /** 仅 device:连接是否已建立(hello 落库 true,连接拆除 false)。是否"可立即路由"还须看
   *  `lastSeenAt` 的新鲜度——投影时由 derivePresence 综合成三态 presence,不要直接把它当在线。 */
  online?: boolean
  /** 唯一键。 */
  path: TreePath
  /** keyId;device 节点由 Gateway 代写;自动物化 directory 为 'system:auto'。 */
  registeredBy: string
  /** Gateway-generated mount generation. Legacy rows may lack it. */
  registrationId?: string
  updatedAt: Timestamp
  /** 工具虚拟化(mcp/http 适用)。 */
  virtualize?: Virtualize
}

export interface Virtualize {
  /** description override。 */
  describe?: Record<string, string>
  /** 隐藏的工具名。 */
  hide?: string[]
  /** 工具名统一加前缀。 */
  prefix?: string
  /** 原名 → 虚拟名。 */
  rename?: Record<string, string>
}

export interface HttpToolDef {
  description: string
  /** 工具副作用词汇;缺省由 Provider 按 method/schema 派生。 */
  effect?: 'read' | 'write' | 'destructive'
  /** JSON Schema;~help 的数据源。 */
  inputSchema?: unknown
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  name: string
  /** 相对 endpoint;支持 {param} 占位。 */
  pathTemplate: string
}

/**
 * MCP 托管 OAuth 的预注册客户端。clientId 是可回显标识；机密只允许通过
 * clientSecretRef 指向 SecretStore，不能直接进入节点 config。
 */
export interface McpOAuthClientConfig {
  clientId: string
  clientSecretRef?: string
}

/** 有界的设备自报环境；禁止自动携带路径、环境变量或凭据。 */
export interface DeviceEnvironment {
  arch?: string
  platform: 'darwin' | 'linux' | 'win32' | 'android' | 'ios' | 'other'
  runtime?: 'node' | 'bun' | 'react-native' | 'other'
  runtimeId?: string
  runtimeVersion?: string
}

export interface DeviceExpose {
  /** 宿主显式提供，neutral SDK 不采集本机信息。 */
  environment?: DeviceEnvironment
  /** 挂 `<mountPath>/fs` context 节点(file provider);支持多根。 */
  fs?: { readOnly?: boolean, roots: string[] }
  /** SDK 自定义节点(路径相对 mountPath)。 */
  nodes?: DeviceNodeInput[]
  /** Device-reported process identity for an explicitly approved shell or filesystem. */
  runAs?: 'root' | 'user'
  /** 挂 `<mountPath>/shell` 工具节点;allow 白名单语义:缺省 [] = 全拒。 */
  shell?: { allow?: string[], description?: string }
}

/** 设备命令的投递声明；缺省等价 realtime，mailbox/both 才允许显式 enqueue。 */
export type DeviceCommandDelivery = 'realtime' | 'mailbox' | 'both'

/**
 * expose.nodes 元素:NodeInput + 可选工具表 `cmds`(ToolSpec 形状,
 * SDK 随注册上送;网关存入代写节点的 providerConfig 作 `~help` 数据源,不新增帧类型)。
 */
export type DeviceNodeInput = NodeInput & { cmds?: DeviceNodeCmd[] }

/** 设备自定义节点随注册上送的单条工具元数据(与 tool/types.ts 的 ToolSpec 同形)。 */
export interface DeviceNodeCmd {
  confirm?: boolean
  delivery?: DeviceCommandDelivery
  description?: string
  effect?: string
  inputSchema?: unknown
  name: string
  outputSchema?: unknown
}

export type NodeConfig
  /** auth:'oauth' 时 grant 由网关托管 OAuth 流程获取(POST /<path>/~authorize 发起),authRef 忽略。 */
  = | {
    auth?: 'oauth'
    /** authRef 凭证注入的头名(默认 Authorization)。 */
    authHeader?: string
    authRef?: string
    /** 凭证前缀;空串 = 原样注入(默认 Bearer)。 */
    authScheme?: string
    /** 静态明文请求头(非机密,如上游要求的工具白名单头);authRef 头优先。 */
    headers?: Record<string, string>
    kind: 'mcp'
    /** 缺省走 DCR；配置后使用预注册 public/confidential client，不尝试 DCR。 */
    oauthClient?: McpOAuthClientConfig
    url: string
  }
  | {
    authHeader?: string
    authRef?: string
    authScheme?: string
    endpoint: string
    kind: 'http'
    tools: HttpToolDef[]
  }
  | { authRef: string, export: string, kind: 'topic', provider: string }
  | { kind: 'builtin', module: string }
  | {
    authRef?: string
    /** 多 export plugin:挂载的 export id;单 export 可省。 */
    export?: string
    kind: 'context'
    provider: string
    providerConfig?: Record<string, unknown>
    readOnly?: boolean
    /** ttl 秒:到期整节点回收(临时 namespace)。 */
    ttl?: number
  }
  | { deviceId: string, expose: DeviceExpose, kind: 'device' }
  | { baseUrl: string, kind: 'remote', skRef?: string }
  /** tool-provider 挂载:provider = plugin id 或 SDK 内部保留 id(如 '@local')。
   *  providerConfig:设备自定义节点的转发标记(deviceId+mountPath+cmds,网关代写)。
   *  authRef:上游凭证引用,调用时平台 resolve 后经 X-TB-Upstream-Auth 注入 plugin。 */
  | {
    authRef?: string
    /** 多 export plugin:挂载的 export id;单 export 可省(见 plugin/contract resolvePluginExport)。 */
    export?: string
    kind: 'tool'
    provider: string
    providerConfig?: Record<string, unknown>
  }
  /** skillhub:与 context 同形的内容型 kind,存 Agent Skill(每 skill = <id>/SKILL.md + 若干文本文件)。
   *  底层复用 context 的对象存储(provider storage 用平台自带桶,无需外部凭证;s3 需 authRef)。 */
  | {
    authRef?: string
    kind: 'skillhub'
    provider: string
    providerConfig?: Record<string, unknown>
    readOnly?: boolean
    /** ttl 秒:到期整节点回收(临时 hub)。 */
    ttl?: number
  }

export type NodeInput = Omit<
  TreeNode,
  'registeredBy' | 'registrationId' | 'online' | 'lastSeenAt' | 'deviceId' | 'deviceEnvironment' | 'deviceReportedAt' | 'createdAt' | 'updatedAt'
>

/** 自动物化中间 directory 的 registeredBy 标记。 */
export const SYSTEM_AUTO = 'system:auto'

/** 保留段:不可作为普通路径段。 */
export const RESERVED_SEGMENTS: readonly string[] = [
  '~help',
  '~skill',
  '~tree',
  '~register',
  '~describe',
  '~authorize',
  '~feedback',
  '~mcp',
  '~search',
  '~discover',
]

/** 平台保留根路径段(基础集;部署配置可追加)。 */
export const RESERVED_ROOTS: readonly string[] = ['system', 'ui']
