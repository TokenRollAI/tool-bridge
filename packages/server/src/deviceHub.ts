/**
 * DeviceHub:Node 宿主的设备通道(DeviceChannel 实现,对位 CF 的 DeviceSession DO)。
 *
 * WS 升级走 http.Server 'upgrade' 事件 + ws handleUpgrade(不经 fetch handler,
 * tbApp 的认证中间件天然旁路),认证双点补齐:升级前 identify(401 早失败)+
 * 共享 processDeviceHello 内的权威判定(与 DO 同一模块,树形态/权限判定序不漂移)。
 *
 * 与 DO 的有意分叉:
 * - requestId 幂等表仅内存(session 内):进程重启 WS 必断、待决调用随进程消亡,
 *   无 DO hibernation 的跨休眠回放需求;tbApp 每次 invoke 生成新 UUID,跨连接去重无收益。
 * - 断线回收用进程内 setTimeout + StateStore 持久 meta(devicemeta:<id>),启动时
 *   sweepOrphans 扫描孤儿排程(对位 DO 的 storage+alarm)。
 * - 心跳:应用层 ping→pong 已内置于 DeviceGatewaySession.handleFrame;另加 ws 协议层
 *   探活(isAlive + 周期 ping + terminate)踢半开死连接,避免调用一律吃 60s 超时。
 */

import type { Duplex } from 'node:stream'
import type * as http from 'node:http'
import {
  canonicalizePath,
  decodeDeviceFrame,
  type DeviceCallAttempt,
  DeviceGatewaySession,
  encodeDeviceFrame,
  identify,
  isTBError,
  KEY_DEVICE_META,
  type MutableSearchIndex,
  NodeRegistryStore,
  type StateStore,
  TBError,
  type TreePath,
} from '@tool-bridge/core'
import {
  assertDeviceId,
  type DeviceInvokeRequest,
  deviceSearchCapacityWarning,
  markDeviceDisconnected,
  processDeviceHello,
  reclaimDeviceSubtree,
  reverifyDeviceAuthority,
} from '@tool-bridge/app'
import { type WebSocket, WebSocketServer } from 'ws'
import type { DeviceRouter } from './deviceRouter'

/** router 回调本副本执行设备调用的签名。 */
export type DeviceLocalCall = (
  deviceId: string,
  req: DeviceInvokeRequest,
) => Promise<DeviceCallAttempt>

export const DEVICE_WS_PATH = '/system/device/ws'
const DEFAULT_HEARTBEAT_MS = 30_000

interface DeviceMeta {
  advertisedPaths?: string[]
  connectedAt?: string
  deviceId: string
  disconnectedAt?: string
  keyId: string
  mountPath: TreePath
}

// Registration rows may outlive the connection which advertised them.
// Resolve the last command segment against this connection's hello, including an explicitly empty catalog.
function advertisedRoutes(expose: DeviceMetaExpose) {
  const routes = new Map<string, Set<string> | null>()
  if (expose.fs) routes.set('fs', null)
  if (expose.shell) routes.set('shell', new Set(['exec']))
  for (const node of expose.nodes ?? []) {
    if (node.kind !== 'tool' && node.kind !== 'context') continue
    const names = node.kind === 'tool' ? node.cmds?.map(cmd => cmd.name.toLowerCase()) : undefined
    routes.set(canonicalizePath(node.path), names ? new Set(names) : null)
  }
  return (path: string) => {
    const slash = path.lastIndexOf('/')
    const commands = routes.get(path.slice(0, slash))
    return commands === null || commands?.has(path.slice(slash + 1)) === true
  }
}

interface Conn {
  advertises?: (path: string) => boolean
  authorization: string | undefined
  deviceId: string
  isAlive: boolean
  keyId?: string
  /** hello 落库后的挂载路径;invoke 热路径复核 register 授权收紧用。 */
  mountPath?: TreePath
  paired?: boolean
  session: DeviceGatewaySession
  ws: WebSocket
}

// A mismatched route is a refusal, not an offline device. Preserve the reason
// across Redis so the HTTP side cannot turn this refusal into a mailbox enqueue.
type RoutedAttempt = DeviceCallAttempt & { registrationMismatch?: true }

function matchesRegistration(
  expected: DeviceInvokeRequest['expectedRegistration'],
  actual: Pick<Conn, 'keyId' | 'mountPath'>,
): boolean {
  return expected === undefined || (expected.keyId === actual.keyId && expected.mountPath.toLowerCase() === actual.mountPath?.toLowerCase())
}

function isDeviceMeta(value: unknown): value is DeviceMeta {
  return (
    typeof value === 'object'
    && value !== null
    && typeof (value as { deviceId?: unknown }).deviceId === 'string'
    && typeof (value as { mountPath?: unknown }).mountPath === 'string'
  )
}

/** 升级握手失败时的原始 HTTP 应答(不经 Hono;与 tbApp 的 TBError JSON 同形)。 */
function rejectUpgrade(socket: Duplex, error: TBError): void {
  const body = JSON.stringify(error.toJSON())
  const status = error.httpStatus
  const reason = status === 401 ? 'Unauthorized' : status === 404 ? 'Not Found' : 'Bad Request'
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\n`
    + 'content-type: application/json; charset=utf-8\r\n'
    + `content-length: ${Buffer.byteLength(body)}\r\n`
    + 'connection: close\r\n\r\n'
    + body,
  )
  socket.destroy()
}

export class DeviceHub {
  private attachedServer: http.Server | undefined
  private readonly upgradeHandler = (req: http.IncomingMessage, socket: Duplex, head: Buffer): void => {
    this.handleUpgrade(req, socket, head).catch((err) => {
      rejectUpgrade(socket, isTBError(err) ? err : new TBError('internal', 'upgrade failed'))
    })
  }

  private readonly store: StateStore
  private readonly search: MutableSearchIndex | undefined
  private readonly publishedReclaimSec?: () => Promise<number>
  private resweepRequired = false
  private reclaimSec: number
  private readonly wss = new WebSocketServer({ noServer: true })
  private readonly activeByDevice = new Map<string, Conn>()
  private readonly connections = new Set<Conn>()
  private readonly reclaimTimers = new Map<string, NodeJS.Timeout>()
  private heartbeat: NodeJS.Timeout | undefined
  /** 多副本路由;缺省(单副本)时所有跨副本逻辑短路,行为与之前完全一致。 */
  private router: DeviceRouter | undefined

  constructor(opts: {
    heartbeatMs?: number
    publishedReclaimSec?: () => Promise<number>
    reclaimSec: number
    /** 多副本部署的调用路由工厂;拿到 onLocalCall 回调后构造(避免循环依赖)。 */
    router?: (onLocalCall: DeviceLocalCall) => DeviceRouter
    search?: MutableSearchIndex
    store: StateStore
  }) {
    this.store = opts.store
    this.search = opts.search
    this.publishedReclaimSec = opts.publishedReclaimSec
    this.reclaimSec = opts.reclaimSec
    this.router = opts.router?.(
      async (deviceId, req) => await this.invokeLocal(deviceId, req),
    )
    const heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS
    this.heartbeat = setInterval(() => this.pingConnections(), heartbeatMs)
    this.heartbeat.unref?.()
  }

  async setReclaimSec(value: number): Promise<void> {
    if (value === this.reclaimSec && !this.resweepRequired) return
    this.resweepRequired = true
    this.reclaimSec = value
    for (const timer of this.reclaimTimers.values()) clearTimeout(timer)
    this.reclaimTimers.clear()
    await this.sweepOrphans()
    this.resweepRequired = false
  }

  /**
   * 启动多副本路由(订阅本副本频道 + 路由续期)。单副本时是 no-op。
   * 必须在开始服务前完成:订阅没建好时转发进来的调用会丢。
   */
  async startRouter(): Promise<void> {
    await this.router?.start()
  }

  /** 挂到 http.Server 的 'upgrade' 事件(仅处理 DEVICE_WS_PATH,其余 404)。 */
  attach(server: http.Server): void {
    this.attachedServer?.off('upgrade', this.upgradeHandler)
    this.attachedServer = server
    server.on('upgrade', this.upgradeHandler)
  }

  /**
   * DeviceChannel.invoke:HTTP→WS 调用转发。
   *
   * 本副本持有该设备 → 直接走本地 socket(单副本部署恒走这条,零额外开销)。
   * 本地没有但配了 router → 问路由表并转发给持有者副本(socket 不可序列化,
   * 只能把调用送到 socket 所在进程)。都没有 → deviceOffline。
   */
  async invoke(deviceId: string, req: DeviceInvokeRequest): Promise<DeviceCallAttempt> {
    const attempt: RoutedAttempt | null | undefined = this.activeByDevice.has(deviceId)
      ? await this.invokeLocal(deviceId, req)
      : await this.router?.forward(deviceId, req)
    if (req.expectedRegistration && (!attempt || attempt.disposition === 'not_dispatched')) {
      // A disconnected replacement may have left a different mount in the
      // shared store. Its key must not get a fallback for the old mount either.
      const meta = await this.store.get(KEY_DEVICE_META + deviceId)
      if (attempt?.registrationMismatch || (isDeviceMeta(meta) && !matchesRegistration(req.expectedRegistration, meta))) {
        throw new TBError('conflict', 'Device registration changed. Refresh the target before calling it again.')
      }
    }
    return attempt ?? {
      disposition: 'not_dispatched',
      result: { ok: false, error: TBError.deviceOffline().toJSON() },
    }
  }

  /**
   * 只走本副本 socket 的调用执行。
   *
   * router 收到转发来的调用时回调这里 —— **不能**回调 `invoke`:本地连接刚断时
   * 那会再次查路由并转发,在两个副本间弹来弹去。这里没有连接就直接 offline。
   */
  private async invokeLocal(deviceId: string, req: DeviceInvokeRequest): Promise<RoutedAttempt> {
    const offline: DeviceCallAttempt = {
      disposition: 'not_dispatched',
      result: { ok: false, error: TBError.deviceOffline().toJSON() },
    }
    const conn = this.activeByDevice.get(deviceId)
    if (conn === undefined) return offline
    // 重验走宿主中立 reverifyDeviceAuthority(凭据有效 + keyId 一致 + hello 落库同一个
    // checkRegisterPath 复核该 SK 现在仍能注册 mountPath,scope 与 registerPaths 事后收紧
    // 都失效)。keyId/mountPath 未设 = hello 未完成,按未授权拒绝(安全判定默认分支必须
    // 是拒)。identify 是异步 I/O,期间可能有新连接顶替本设备,故重验后复核 activeByDevice
    // 仍是本连接,避免调用发给已被取代的旧连接。
    const authorized = conn.keyId !== undefined
      && conn.mountPath !== undefined
      && await reverifyDeviceAuthority({
        store: this.store,
        authorization: conn.authorization,
        keyId: conn.keyId,
        mountPath: conn.mountPath,
      })
    if (!authorized) {
      conn.session.reject(TBError.unauthenticated())
      return offline
    }
    const active = this.activeByDevice.get(deviceId)
    if (active && req.expectedRegistration
      && (!matchesRegistration(req.expectedRegistration, active) || !active.advertises?.(req.path))) {
      return { ...offline, registrationMismatch: true }
    }
    if (active !== conn) return offline
    return await new Promise<DeviceCallAttempt>(resolve => conn.session.call(
      req,
      (result, disposition) => resolve({ disposition, result }),
    ))
  }

  /** DeviceChannel.ws:Node 宿主的升级在 http 层处理,永不应命中此路由。 */
  async ws(): Promise<Response> {
    throw new TBError('invalid_argument', 'device ws upgrade 由 Node http 层处理(DeviceHub.attach)')
  }

  /**
   * 启动孤儿扫描:devicemeta: 里无活连接的设备补排回收 timer。
   * 崩溃时仍在线(无 disconnectedAt)按"此刻断线"起算;已过期立即回收。
   */
  async sweepOrphans(): Promise<void> {
    let cursor: string | undefined
    do {
      const page = await this.store.list(KEY_DEVICE_META, cursor !== undefined ? { cursor } : {})
      for (const item of page.items) {
        if (!isDeviceMeta(item.value)) continue
        const meta = item.value
        if (this.activeByDevice.has(meta.deviceId)) continue
        // 多副本下别的副本可能正持有该设备:那不是孤儿,别把它标记下线或排回收。
        if (this.router !== undefined && await this.router.isOnlineAnywhere(meta.deviceId)) {
          continue
        }
        if (meta.disconnectedAt === undefined) {
          // 崩溃态:进程重启后无活连接却 meta 无 disconnectedAt,说明上次没走 onClose。
          // 按"此刻断线"起算回收,并同步把 registry 的 online 翻 false——否则树会一直谎报
          // online 直到 24h reclaim 删子树。
          const now = new Date().toISOString()
          await markDeviceDisconnected({
            mountPath: meta.mountPath,
            now,
            registry: new NodeRegistryStore(this.store),
          })
          await this.store.put(KEY_DEVICE_META + meta.deviceId, { ...meta, disconnectedAt: now })
          this.scheduleReclaim(meta.deviceId, this.reclaimSec * 1000)
        } else {
          const dueMs = Date.parse(meta.disconnectedAt) + this.reclaimSec * 1000 - Date.now()
          if (dueMs <= 0) await this.reclaim(meta.deviceId)
          else this.scheduleReclaim(meta.deviceId, dueMs)
        }
      }
      cursor = page.cursor
    } while (cursor !== undefined)
  }

  async close(): Promise<void> {
    this.attachedServer?.off('upgrade', this.upgradeHandler)
    this.attachedServer = undefined
    if (this.heartbeat !== undefined) clearInterval(this.heartbeat)
    this.heartbeat = undefined
    for (const timer of this.reclaimTimers.values()) clearTimeout(timer)
    this.reclaimTimers.clear()
    for (const conn of this.connections) conn.ws.terminate()
    this.connections.clear()
    this.activeByDevice.clear()
    // 主动释放路由条目并断开 Redis:不等 TTL 过期,让别的副本立刻知道这些设备已不在此。
    const router = this.router
    this.router = undefined
    await router?.close().catch(() => {})
    await new Promise<void>(resolve => this.wss.close(() => resolve()))
  }

  private async handleUpgrade(
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname !== DEVICE_WS_PATH) {
      rejectUpgrade(socket, TBError.notFound('not found'))
      return
    }
    const deviceId = url.searchParams.get('deviceId') ?? ''
    if (deviceId === '') {
      rejectUpgrade(socket, new TBError('invalid_argument', 'deviceId query is required'))
      return
    }
    assertDeviceId(deviceId)
    const authorization = req.headers.authorization
    // 早失败(对位 tbApp 认证中间件);权威判定仍在 processDeviceHello(hello 时)。
    const authCtx = await identify(this.store, authorization, new Date().toISOString())
    if (authCtx === null) {
      rejectUpgrade(socket, TBError.unauthenticated())
      return
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.acceptConnection(ws, deviceId, authorization)
    })
  }

  private acceptConnection(
    ws: WebSocket,
    deviceId: string,
    authorization: string | undefined,
  ): void {
    const conn: Conn = { deviceId, authorization, ws, session: new DeviceGatewaySession(
      {
        send: frame => ws.send(encodeDeviceFrame(frame)),
        close: code => ws.close(code),
        onHello: (hello) => {
          this.acceptHello(conn, hello).catch((err) => {
            conn.session.reject(isTBError(err) ? err : new TBError('internal', 'hello 失败'))
          })
        },
      },
      {
        setTimer: (cb, ms) => {
          const id = setTimeout(cb, ms)
          return () => clearTimeout(id)
        },
      },
    ), isAlive: true }
    this.connections.add(conn)
    ws.on('pong', () => {
      conn.isAlive = true
      // 心跳即一次存活观察:刷新 presence 的 lastSeenAt,让 ~tree 能把长时间无心跳的
      // "online" 降级为 stale。仅在 hello 完成(mountPath 已知)后有意义;失败不影响连接。
      if (conn.mountPath !== undefined) {
        void new NodeRegistryStore(this.store)
          .touchSeen(conn.mountPath, new Date().toISOString())
          .catch(() => {})
      }
    })
    ws.on('message', (data) => {
      try {
        conn.session.handleFrame(decodeDeviceFrame(data.toString()))
      } catch (err) {
        conn.session.reject(isTBError(err) ? err : new TBError('invalid_argument', '非法帧'))
      }
    })
    ws.on('close', () => {
      this.onClose(conn).catch(() => {})
    })
    ws.on('error', () => ws.terminate())
  }

  private async acceptHello(
    conn: Conn,
    hello: { deviceId: string, expose: DeviceMetaExpose, mountPath?: TreePath },
  ): Promise<void> {
    const now = new Date().toISOString()
    const { mountPath, keyId, searchIndexed, paired } = await processDeviceHello({
      store: this.store,
      authorization: conn.authorization,
      deviceIdHint: conn.deviceId,
      hello,
      now,
      ...(this.search === undefined ? {} : { search: this.search }),
    })
    if (!searchIndexed) {
      console.warn(deviceSearchCapacityWarning(conn.deviceId, mountPath))
    }
    // A previous hello's registry rows can outlive its connection. Publish the
    // current relative paths for readers on other replicas, never FS roots or arguments.
    const advertisedPaths = [
      ...(hello.expose.fs ? ['fs'] : []),
      ...(hello.expose.shell ? ['shell'] : []),
      ...(hello.expose.nodes ?? []).map(node => canonicalizePath(node.path)),
    ]
    const meta: DeviceMeta = { deviceId: conn.deviceId, mountPath, keyId, connectedAt: now, advertisedPaths }
    await this.store.put(KEY_DEVICE_META + conn.deviceId, meta)
    conn.advertises = advertisedRoutes(hello.expose)
    conn.paired = paired
    conn.keyId = keyId
    conn.mountPath = mountPath
    this.cancelReclaim(conn.deviceId)
    const prev = this.activeByDevice.get(conn.deviceId)
    if (prev !== undefined && prev !== conn) prev.ws.close(1000, 'replaced')
    this.activeByDevice.set(conn.deviceId, conn)
    // 声明所有权要在 accept 之前:accept 一发,调用随时可能从任意副本打进来。
    // 路由不可用不阻断设备接入 —— 本副本直连仍可用,只是别的副本转发不过来。
    await this.router?.claim(conn.deviceId).catch(() => {})
    conn.session.accept(mountPath)
  }

  /** 连接失效收尾(对位 DO markDisconnected):registry 下线 + meta 记断线 + 排回收。 */
  private async onClose(conn: Conn): Promise<void> {
    conn.session.dispose()
    this.connections.delete(conn)
    if (this.activeByDevice.get(conn.deviceId) !== conn) return
    this.activeByDevice.delete(conn.deviceId)
    // 释放路由所有权(值匹配才删,不会误删顶替者刚写的条目)。
    await this.router?.release(conn.deviceId).catch(() => {})

    const raw = await this.store.get(KEY_DEVICE_META + conn.deviceId)
    if (!isDeviceMeta(raw)) return
    const now = new Date().toISOString()
    await markDeviceDisconnected({
      mountPath: raw.mountPath,
      now,
      registry: new NodeRegistryStore(this.store),
    })
    await this.store.put(KEY_DEVICE_META + conn.deviceId, { ...raw, disconnectedAt: now })
    this.scheduleReclaim(conn.deviceId, this.reclaimSec * 1000)
  }

  private scheduleReclaim(deviceId: string, delayMs: number): void {
    this.cancelReclaim(deviceId)
    const timer = setTimeout(() => {
      this.reclaim(deviceId).catch(() => {})
    }, delayMs)
    timer.unref?.()
    this.reclaimTimers.set(deviceId, timer)
  }

  private cancelReclaim(deviceId: string): void {
    const timer = this.reclaimTimers.get(deviceId)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.reclaimTimers.delete(deviceId)
    }
  }

  /** 回收执行(对位 DO alarm):仍无活连接才删子树 + meta。 */
  private async reclaim(deviceId: string): Promise<void> {
    this.reclaimTimers.delete(deviceId)
    if (this.activeByDevice.has(deviceId)) return
    // 多副本下"本副本没有"不等于"设备离线":设备可能已重连到别的副本。
    // 只看本地 Map 会误删一个仍在线设备的整棵子树 —— 这是删数据的操作,必须查全局路由。
    if (this.router !== undefined) {
      try {
        if (await this.router.isOnlineAnywhere(deviceId)) return
      } catch {
        // 路由查不通时保守跳过本次回收:宁可晚删,不可错删。
        return
      }
    }
    const raw = await this.store.get(KEY_DEVICE_META + deviceId)
    if (!isDeviceMeta(raw) || !raw.disconnectedAt) return
    const retentionSec = await (this.publishedReclaimSec?.() ?? this.reclaimSec)
    const remaining = Date.parse(raw.disconnectedAt) + retentionSec * 1000 - Date.now()
    if (remaining > 0) {
      this.scheduleReclaim(deviceId, remaining)
      return
    }
    if (this.activeByDevice.has(deviceId)) return
    await reclaimDeviceSubtree({
      mountPath: raw.mountPath,
      registry: new NodeRegistryStore(this.store),
      ...(this.search === undefined ? {} : { search: this.search }),
      state: this.store,
    })
    await this.store.delete(KEY_DEVICE_META + deviceId)
  }

  /** ws 协议层探活:上一轮未回 pong → terminate(触发 close → markDisconnected)。 */
  private pingConnections(): void {
    for (const conn of this.connections) {
      if (!conn.isAlive) {
        conn.ws.terminate()
        continue
      }
      conn.isAlive = false
      conn.ws.ping()
      // A paired device with zero shared projects may never receive a call.
      // Do not let an expired or revoked credential keep reporting as online.
      if (conn.paired && conn.keyId && conn.mountPath) {
        void reverifyDeviceAuthority({
          store: this.store, keyId: conn.keyId, mountPath: conn.mountPath, authorization: conn.authorization,
        }).then((valid) => {
          if (!valid && this.activeByDevice.get(conn.deviceId) === conn) conn.session.reject(TBError.unauthenticated())
        }).catch(() => conn.ws.terminate())
      }
    }
  }
}

/** hello.expose 的结构由 core 帧 schema 校验;此处仅透传给 processDeviceHello。 */
type DeviceMetaExpose = Parameters<typeof processDeviceHello>[0]['hello']['expose']
