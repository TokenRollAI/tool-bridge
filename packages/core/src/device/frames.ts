/**
 * DeviceFrame:设备 WS 帧协议的类型与编解码。
 *
 * JSON 文本帧、`type` 区分;decode 拒绝非 JSON / 未知 type / 缺字段(invalid_argument),
 * encode 产出紧凑 JSON。ping/pong 序列化为稳定字面量(PING_FRAME_JSON/PONG_FRAME_JSON)——
 * DO 的 setWebSocketAutoResponse 按字符串精确匹配,设备侧心跳帧不得有其他序列化形态。
 */

import { z } from 'zod'
import { type DeviceExpose, NODE_KINDS, type OwnerRef, type Timestamp, type TreePath } from '../types'
import { tbErrorBodySchema } from '../protocol/errorWire'
import { deviceEnvironmentSchema } from './environment'
import { TBError, type TBErrorBody } from '../errors'

// ---------- 帧类型(TS 定义为真源) ----------

/** 设备 → 网关:连接后第一帧;mountPath 缺省 device/<deviceId>。 */
export interface HelloFrame {
  deviceId: string
  expose: DeviceExpose
  mountPath?: TreePath
  type: 'hello'
}

/** 网关 → 设备:hello 确认(含挂载结果)。 */
export interface ReadyFrame {
  mountPath: string
  type: 'ready'
}

/** 网关 → 设备:拒绝帧(发送后网关 close(1008));设备侧以此区分权限拒绝与可重试断线。 */
export interface ErrorFrame {
  error: TBErrorBody
  type: 'error'
}

/**
 * 网关鉴权后为本次 call 生成的调用方来源与权威期限。
 * 全部由网关签发,不接受来自调用 arguments;设备只消费不自造,且不做授权裁决
 * (scope 判定在网关侧已完成)。故意不含 scopes / SK / 敏感参数。
 */
export interface DeviceCallContext {
  caller: {
    displayName?: string
    /** 本次调用使用的 SK id(非明文,审计用)。 */
    keyId: string
    owner: OwnerRef
  }
  /** 网关签发时刻(网关时钟,非设备本地时钟)。 */
  createdAt: Timestamp
  /** 本次调用的权威失效时刻;设备复检一律以此比对,不信任设备本地时钟。 */
  expiresAt: Timestamp
  /** 全链路观测,与 call id 同源。 */
  traceId: string
  /**
   * 本次 call 独享的 Store 上传能力。token 是短期 bearer，只由 SDK 消费并放入
   * capability-only 请求 header，设备 handler 不应把它写入结果或日志。
   */
  upload?: {
    expiresAt: Timestamp
    maxBytes: number
    maxObjects: number
    token: string
  }
}

/**
 * 网关 → 设备:调用转发。`path` 相对 mountPath 且**含命令叶子段**(如 "shell/exec"、
 * "fs/get"、"<mountRelative>/<tool>")—— 与直连调用形态一致,命令是路径的最后一段,
 * 不再单列 `tool` 字段。
 */
export interface CallFrame {
  arguments: Record<string, unknown>
  /** 网关鉴权后的调用方来源与权威期限;老网关不带,新设备须显式降级。 */
  context?: DeviceCallContext
  id: string
  path: string
  type: 'call'
}

/** 设备 → 网关:调用结果(与 call 的 id 对应)。 */
export type ResultFrame
  = | { id: string, ok: true, type: 'result', value: unknown }
    | { error: TBErrorBody, id: string, ok: false, type: 'result' }

/** 双向心跳。 */
export interface PingFrame {
  type: 'ping'
}
export interface PongFrame {
  type: 'pong'
}

/** 网关 → 设备:超时取消提示。 */
export interface CancelFrame {
  id: string
  type: 'cancel'
}

export type DeviceFrame
  = | HelloFrame
    | ReadyFrame
    | ErrorFrame
    | CallFrame
    | ResultFrame
    | PingFrame
    | PongFrame
    | CancelFrame

// ---------- 结构校验(zod;未知字段剥离,nodes 除外) ----------

/**
 * NodeInput 只做边界校验(path/kind/description),config/virtualize 等经 passthrough
 * 原样保留——注册时由 NodeRegistry 全量校验,帧层不复刻。
 * cmds:可选工具表(~help 数据源);老客户端不带则该节点 ~help 只有节点描述。
 */
const deviceNodeCmdSchema = z
  .object({
    name: z.string().min(1),
    delivery: z.enum(['realtime', 'mailbox', 'both']).optional(),
    description: z.string().optional(),
    inputSchema: z.unknown().optional(),
    outputSchema: z.unknown().optional(),
    effect: z.string().optional(),
    confirm: z.boolean().optional(),
  })
  .passthrough()

const nodeInputSchema = z
  .object({
    path: z.string().min(1),
    kind: z.enum(NODE_KINDS),
    description: z.string(),
    cmds: z.array(deviceNodeCmdSchema).optional(),
  })
  .passthrough()

const deviceExposeSchema = z.object({
  environment: deviceEnvironmentSchema.optional(),
  runAs: z.enum(['root', 'user']).optional(),
  shell: z
    .object({
      description: z.string().optional(),
      allow: z.array(z.string()).optional(),
    })
    .optional(),
  fs: z
    .object({
      roots: z.array(z.string().min(1)).min(1),
      readOnly: z.boolean().optional(),
    })
    .optional(),
  nodes: z.array(nodeInputSchema).optional(),
})

const idSchema = z.string().min(1)

/**
 * call 上下文:未知字段 passthrough(向前兼容后续 A/B 扩展),已知字段严格校验。
 * displayName 可选;keyId/owner/traceId/时间戳必填。
 */
const deviceCallContextSchema = z
  .object({
    caller: z
      .object({
        keyId: z.string().min(1),
        owner: z.string().min(1),
        displayName: z.string().optional(),
      })
      .passthrough(),
    traceId: z.string().min(1),
    createdAt: z.string().min(1),
    expiresAt: z.string().min(1),
    upload: z
      .object({
        token: z.string().min(1),
        expiresAt: z.iso.datetime({ offset: true }),
        maxBytes: z.number().int().positive(),
        maxObjects: z.number().int().positive(),
      })
      .strict()
      .optional(),
  })
  .passthrough()

const schemaByType = {
  hello: z.object({
    type: z.literal('hello'),
    deviceId: z.string().min(1),
    mountPath: z.string().min(1).optional(),
    expose: deviceExposeSchema,
  }),
  ready: z.object({ type: z.literal('ready'), mountPath: z.string().min(1) }),
  error: z.object({ type: z.literal('error'), error: tbErrorBodySchema }),
  call: z.object({
    type: z.literal('call'),
    id: idSchema,
    path: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()),
    context: deviceCallContextSchema.optional(),
  }),
  result: z.discriminatedUnion('ok', [
    z.object({ type: z.literal('result'), id: idSchema, ok: z.literal(true), value: z.unknown() }),
    z.object({
      type: z.literal('result'),
      id: idSchema,
      ok: z.literal(false),
      error: tbErrorBodySchema,
    }),
  ]),
  ping: z.object({ type: z.literal('ping') }),
  pong: z.object({ type: z.literal('pong') }),
  cancel: z.object({ type: z.literal('cancel'), id: idSchema }),
} as const

// ---------- 编解码 ----------

/** ping/pong 的稳定序列化字面量(DO setWebSocketAutoResponse 按此串精确匹配)。 */
export const PING_FRAME_JSON = '{"type":"ping"}'
export const PONG_FRAME_JSON = '{"type":"pong"}'

function invalidFrame(reason: string): TBError {
  return new TBError('invalid_argument', `非法 DeviceFrame:${reason}`)
}

/** 文本帧 → DeviceFrame;非 JSON / 未知 type / 缺字段 → invalid_argument。 */
export function decodeDeviceFrame(text: string): DeviceFrame {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw invalidFrame('非 JSON')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw invalidFrame('必须是 JSON 对象')
  }
  const type = (raw as { type?: unknown }).type
  if (typeof type !== 'string' || !(type in schemaByType)) {
    throw invalidFrame(`未知 type:${JSON.stringify(type)}`)
  }
  const parsed = schemaByType[type as keyof typeof schemaByType].safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw invalidFrame(`${type} 帧字段非法:${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`)
  }
  // 结构已由 schema 校验;zod 推导形状(passthrough 索引签名)与手写接口不完全同型,收窄到真源类型。
  return parsed.data as unknown as DeviceFrame
}

/** DeviceFrame → 紧凑 JSON 文本;ping/pong 恒等于稳定字面量。 */
export function encodeDeviceFrame(frame: DeviceFrame): string {
  if (frame.type === 'ping') return PING_FRAME_JSON
  if (frame.type === 'pong') return PONG_FRAME_JSON
  return JSON.stringify(frame)
}

/** TBError → 拒绝帧(发送后网关 close(1008))。 */
export function deviceErrorFrame(error: TBError): ErrorFrame {
  return { type: 'error', error: error.toJSON() }
}
