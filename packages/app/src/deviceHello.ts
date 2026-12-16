import {
  assertNoCollision,
  assertSecretRefUse,
  type CallContext,
  check,
  checkRegisterPath,
  deviceEnvironmentSchema,
  type DeviceExpose,
  type DeviceNodeInput,
  type IdentifiedCaller,
  identify,
  type MutableSearchIndex,
  type NodeInput,
  NodeRegistryStore,
  normalizePath,
  parseNodeInput,
  type StateStore,
  TBError,
  type TreePath,
  validatePath,
} from '@tool-bridge/core'
import { pairingAccessSchema } from '@tool-bridge/core/protocol'
import { type SearchDirtyMarker, SearchSynchronizer } from './search/synchronizer'
import { pairedOwner, pairingAccessHash } from './devicePairing'

export { SearchSynchronizer } from './search/synchronizer'

/**
 * 设备 hello 帧的验证与落库(宿主中立):deviceId 一致性 → identify 认证 →
 * mountPath 校验 → register 判定 → fs roots 校验 → 逐节点 checkRegisterPath →
 * registry.write(mount 根带 online:true)。CF DeviceSession DO 与 Node DeviceHub
 * 共用本模块,保证两宿主的树形态与权限判定序不漂移;连接生命周期(meta 持久化、
 * 断线回收)属宿主形态,各自实现。
 */

export interface DeviceHello {
  deviceId: string
  expose: DeviceExpose
  mountPath?: TreePath
}

export interface HelloAcceptance {
  keyId: string
  mountPath: TreePath
  paired?: true
  /**
   * 设备节点是否已进入工具搜索索引。false 表示 canonical audit 容量
   * (`TOOL_SEARCH_AUDIT_NODE_LIMIT`)已被 registry 撑满,索引保留 last-known-good,
   * 本设备的工具**暂不可被全局搜索命中**(调用与 `~help` 不受影响)。宿主据此告警,
   * 避免"新增设备后搜不到且无任何提示"。未注入 search 时恒为 true(该宿主无搜索面)。
   */
  searchIndexed: boolean
}

export function assertDeviceId(deviceId: string): void {
  if (!/^[A-Za-z0-9._-]+$/.test(deviceId)) {
    throw new TBError('invalid_argument', 'deviceId 只能包含字母、数字、\'.\'、\'_\'、\'-\'(DO 路由约束)')
  }
}

function basenameLike(path: string): string {
  const trimmed = path.replace(/[\\/]+$/g, '')
  const parts = trimmed.split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

export function assertFsRoots(roots: readonly string[]): void {
  const seen = new Set<string>()
  for (const root of roots) {
    const base = basenameLike(root)
    if (!base) throw new TBError('invalid_argument', `fs root 非法:'${root}'`)
    if (seen.has(base)) {
      throw new TBError('invalid_argument', `fs roots basename 冲突:'${base}'`)
    }
    seen.add(base)
  }
}

function joinTreePath(base: TreePath, rel: string): TreePath {
  return normalizePath(`${base}/${rel.replace(/^\/+|\/+$/g, '')}`)
}

/**
 * expose.nodes 自定义节点:路径挂到 mountPath 下,并对可调用
 * kind(tool/context)注入 providerConfig 转发标记 { deviceId, mountPath, cmds? }
 * (与 device-fs 同构)——网关据此把调用经帧协议 call 转发回设备;cmds(SDK 随
 * NodeInput 上送的工具表)是节点 ~help 的数据源。标记为网关权威,覆盖设备侧同名字段。
 */
function customNodeInput(mountPath: TreePath, deviceId: string, raw: DeviceNodeInput): NodeInput {
  const { cmds, ...rest } = raw
  const input = parseNodeInput({ ...rest, path: joinTreePath(mountPath, raw.path) })
  if (input.kind === 'topic') throw new TBError('invalid_argument', 'devices cannot register event topics')
  const marker = { deviceId, mountPath, ...(cmds !== undefined ? { cmds } : {}) }
  if (input.kind === 'tool') {
    const base
      = input.config?.kind === 'tool' ? input.config : { kind: 'tool' as const, provider: '@local' }
    input.config = { ...base, providerConfig: { ...(base.providerConfig ?? {}), ...marker } }
  } else if (input.kind === 'context') {
    const base
      = input.config?.kind === 'context'
        ? input.config
        : { kind: 'context' as const, provider: '@local' }
    input.config = { ...base, providerConfig: { ...(base.providerConfig ?? {}), ...marker } }
  }
  return input
}

function nodesForHello(mountPath: TreePath, deviceId: string, expose: DeviceExpose): NodeInput[] {
  // 冲突集必须取**折叠前**的原始拼接路径:parseNodeInput 已把路径折成小写,折叠产物上
  // 检测不到 'Foo' 与 'foo' 的差异——不设门则同一 hello 里后写者静默胜出(含自定义节点
  // 撞内置 shell/fs)。相同拼写重复仍放行(天然折叠到同一节点,后写胜出与现状一致)。
  const rawTargets: string[] = [mountPath]
  const nodes: NodeInput[] = [
    {
      path: mountPath,
      kind: 'directory',
      description: `设备 ${deviceId}`,
    },
  ]
  if (expose.shell !== undefined) {
    rawTargets.push(joinTreePath(mountPath, 'shell'))
    nodes.push({
      path: joinTreePath(mountPath, 'shell'),
      kind: 'device',
      description: expose.shell.description ?? '设备 shell(远程命令执行)',
      config: { kind: 'device', deviceId, expose: { shell: expose.shell } },
    })
  }
  if (expose.fs !== undefined) {
    rawTargets.push(joinTreePath(mountPath, 'fs'))
    nodes.push({
      path: joinTreePath(mountPath, 'fs'),
      kind: 'context',
      description: '设备文件系统',
      config: {
        kind: 'context',
        provider: 'device-fs',
        readOnly: expose.fs.readOnly ?? false,
        providerConfig: { deviceId, mountPath, roots: expose.fs.roots },
      },
    })
  }
  for (const raw of expose.nodes ?? []) {
    rawTargets.push(joinTreePath(mountPath, raw.path))
    nodes.push(customNodeInput(mountPath, deviceId, raw))
  }
  assertNoCollision(rawTargets, `设备 '${deviceId}' 的 expose 路径`)
  return nodes
}

async function assertRegisterPath(
  registry: NodeRegistryStore,
  ctx: CallContext,
  targetPath: TreePath,
  reservedRoots: string[] | undefined,
): Promise<void> {
  if (!check(ctx, targetPath, 'register').allow) {
    throw new TBError('permission_denied', `no scope grants 'register' on '${targetPath}'`)
  }
  let existing: { registeredBy: string } | null = null
  try {
    existing = await registry.get(targetPath)
  } catch {
    existing = null
  }
  const res = checkRegisterPath({
    sk: {
      scopes: ctx.scopes,
      id: ctx.keyId,
      ...(ctx.registerPaths !== undefined ? { registerPaths: ctx.registerPaths } : {}),
    },
    targetPath,
    action: 'write',
    existing,
    ...(reservedRoots !== undefined ? { reservedRoots } : {}),
  })
  if (!res.allow) throw res.error
}

const projectCommands = new Set(['info', 'revision', 'list', 'read', 'grep', 'edit', 'run'])

async function assertPairedIdentity(store: StateStore, ctx: IdentifiedCaller, hello: DeviceHello, mount: string) {
  const owner = await pairedOwner(store, hello.deviceId.toLowerCase())
  if (owner && owner !== ctx.keyId) {
    throw new TBError('conflict', 'Device ID belongs to an existing pairing')
  }
  if (ctx.pairedDeviceId === undefined) return
  if (owner !== ctx.keyId || ctx.pairedDeviceId !== hello.deviceId || mount !== 'device/' + hello.deviceId) {
    throw new TBError('permission_denied', 'Paired device ID and mount cannot be changed')
  }
  const { shell, fs, nodes, runAs } = hello.expose
  if (ctx.pairedAccessHash !== undefined) {
    // Reconnect without sharing is always safe. A new or changed grant needs
    // explicit approval, including any move from an ordinary account to root.
    if (!shell && !fs && !nodes?.length && !runAs) return
    const access = pairingAccessSchema.safeParse({ shell, fs, runAs })
    if (nodes?.length || !access.success || await pairingAccessHash(access.data) !== ctx.pairedAccessHash) {
      throw new TBError('permission_denied', 'Device access differs from the approved pairing')
    }
    return
  }
  if (runAs || shell || fs || nodes?.some(node => node.kind !== 'tool' || node.config !== undefined
    || !/^projects\/[a-z0-9][a-z0-9._-]{0,62}$/.test(node.path)
    || !node.cmds?.length || node.cmds.some(cmd => !projectCommands.has(cmd.name)
      || (cmd.delivery !== undefined && cmd.delivery !== 'realtime')))) {
    throw new TBError('permission_denied', 'Paired devices can only advertise project tools')
  }
}

export async function processDeviceHello(opts: {
  authorization: string | undefined
  deviceIdHint: string
  hello: DeviceHello
  now?: string
  /**
   * 部署配置追加的保留根(TbAppDeps.reservedRoots)。设备 hello 是第三条 NodeConfig
   * 写入口,须与 `~register` / system/registry 同权:缺省即仅内置 RESERVED_ROOTS。
   */
  reservedRoots?: string[]
  search?: MutableSearchIndex
  store: StateStore
}): Promise<HelloAcceptance> {
  const { store, hello } = opts
  if (hello.deviceId !== opts.deviceIdHint) {
    throw new TBError('invalid_argument', 'hello.deviceId 必须与 deviceId 查询参数一致')
  }
  const authCtx = await identify(store, opts.authorization, new Date().toISOString())
  if (authCtx === null) throw TBError.unauthenticated()

  const mountPath = normalizePath(hello.mountPath ?? `device/${hello.deviceId}`)
  await assertPairedIdentity(store, authCtx, hello, mountPath)
  const invalid = validatePath(mountPath)
  if (invalid) throw invalid
  if (!check(authCtx, mountPath, 'register').allow) {
    throw new TBError('permission_denied', `no scope grants 'register' on '${mountPath}'`)
  }
  if (hello.expose.fs !== undefined) assertFsRoots(hello.expose.fs.roots)

  const environment = hello.expose.environment === undefined
    ? undefined
    : deviceEnvironmentSchema.safeParse(hello.expose.environment)
  if (environment !== undefined && !environment.success) {
    throw new TBError('invalid_argument', 'device environment contains invalid or unsupported fields')
  }
  const inputs = nodesForHello(mountPath, hello.deviceId, hello.expose)
  const registry = new NodeRegistryStore(store)
  for (const input of inputs) {
    await assertRegisterPath(registry, authCtx, input.path, opts.reservedRoots)
    // Secret Reference 使用授权:设备 hello 是第三条 NodeConfig 写入口,`expose.nodes` 的
    // config 由设备端提供且帧 schema 是 passthrough——不设门则持 register 的设备 SK 可挂
    // 带 authRef/skRef 的节点(如 provider:'s3' + 他人 authRef、kind:'remote' + 他人 skRef),
    // 调用时平台会代解析该凭证,形成与注册面同样的 confused-deputy。与 `~register` /
    // system/registry 两条通道同权:绑定引用须持 system/secret admin。
    assertSecretRefUse(authCtx.scopes, input.config)
  }

  const now = opts.now ?? new Date().toISOString()
  const searchSync = opts.search === undefined
    ? undefined
    : new SearchSynchronizer(store, opts.search)
  await searchSync?.ensureSeeded()
  const searchMarkers: SearchDirtyMarker[] = []
  for (const input of inputs) {
    const marker = await searchSync?.markNode(input.path)
    if (marker !== undefined) searchMarkers.push(marker)
    try {
      await registry.write(
        input,
        authCtx.keyId,
        now,
        input.path === mountPath
          ? {
              deviceId: hello.deviceId,
              online: true,
              lastSeenAt: now,
              ...(environment === undefined ? {} : { deviceEnvironment: environment.data, deviceReportedAt: now }),
            }
          : {},
      )
    } catch (error) {
      await searchSync?.abort(marker)
      await searchSync?.rebuildAll(
        searchMarkers.filter(candidate => candidate !== marker),
      )
      throw error
    }
  }
  // rebuildAll 在 registry 超出 canonical audit 容量时返回 false(保留 last-known-good),
  // 此时新设备节点不进索引——透出给宿主告警,不阻断 hello(设备仍可调用)。
  // 未注入 search 时视为已索引(该宿主无搜索面,不产生误导告警)。
  const searchIndexed = searchSync === undefined
    ? true
    : await searchSync.rebuildAll(searchMarkers)
  return { mountPath, keyId: authCtx.keyId, searchIndexed, ...(authCtx.pairedDeviceId ? { paired: true } : {}) }
}
