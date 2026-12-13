/**
 * `POST /<nodePath>/<command>`:数据面调用总入口。唯一形态——命令是节点下的虚拟叶子,
 * body 是 arguments 本体加可选保留 `~delivery`,无 `{tool, arguments}` 信封。resolve 得到
 * {节点, 命令段};
 * 命令段必须恰一段(非空、不含 '/'),节点本身不可调用(404)。
 *
 * 一个 handler 覆盖全部可调用 kind,分支顺序即语义优先级:remote 透传 → device 自定义
 * tool 标记(provider 是设备本地保留 id,须先于 plugin 分支)→ mcp/http/tool 上游 →
 * device shell → context/skillhub 动词 → builtin。可见性(read→404)与授权统一判在**节点路径**。
 */
import {
  canonicalCatalogJson,
  check,
  contextScopeForCmd,
  dispatchContextCmd,
  dispatchContextUploadCmd,
  dispatchSkillhubCmd,
  isTBError,
  KEY_PLUGIN,
  negotiate,
  NodeRegistryStore,
  parseContextCmdArgs,
  type PluginDescribe,
  type PluginManifest,
  type PluginView,
  resolveUpstreamTool,
  skillhubScopeForCmd,
  TBError,
  type TreeNode,
  type TreePath,
} from '@tool-bridge/core'
import type { SearchDirtyMarker } from '../search/synchronizer'
import type { AppContext } from '../deps'
import type { RouteEnv } from './env'
import {
  attemptDevice,
  deviceCallContextFrom,
  deviceMarkerOf,
  deviceParentMount,
  deviceToolMarker,
  invokeDevice,
  relativeDevicePath,
  tbErrorFromBody,
} from '../deviceNodes'
import {
  assertContextAlive,
  contextProviderFor,
  createContextUploadGrant,
  deviceIdForDeviceFs,
  localContext,
  skillhubProviderFor,
} from '../contextNodes'
import {
  mountCallContext,
  providerFor,
  refreshDynamicSearchNode,
  refreshDynamicToolCache,
  requirePluginExport,
  upstreamTools,
} from '../toolNodes'
import {
  deviceOperationTtlSeconds,
  enqueueDeviceCommand,
  mailboxJsonObject,
} from './deviceMailbox'
import { assertNodeConfigMutation, invalidateNodeDerivedState } from '../registryMutation'
import { createPluginContextProvider } from '../providers/pluginContext'
import { renderResult, tbErrorResponse } from '../responses'
import { invalidateToolCache } from '../providers/toolCache'
import { isProjectRead, liveProjectRead } from './workspace'
import { rejectStoreCapabilityBodyFields } from './store'
import { remotePassthroughIfMatch } from '../federation'
import { resolveStoreRequestOrigin } from '../store'
import { decodePath, scopeForCmd } from '../paths'
import { projectOf } from '../discovery'
import { invokeEvent } from '../events'

// --- POST /<path> 数据面调用 ---
export async function handleInvoke(c: AppContext, env: RouteEnv): Promise<Response> {
  const { builtinsOf, deps, searchSync } = env
  const rawEncoded = new URL(c.req.url).pathname.replace(/^\/+|\/+$/g, '')
  if (rawEncoded === '') throw TBError.notFound('no such path')
  const raw = decodePath(rawEncoded)
  if (raw.split('/').some(s => s.startsWith('~'))) throw TBError.notFound('no such path')
  const ctx = c.get('ctx')
  const store = c.get('store')
  const registry = new NodeRegistryStore(store)

  // remote 透传:命中 remote 节点(或其后代)→ 改写 POST 打到 baseUrl(scope 恒 'call')。
  // remote 判定用完整 raw 路径(含命令段),透传时原样转发给下游。
  const remoteVisible = check(ctx, raw, 'read').allow
  if (remoteVisible) {
    const remote = await remotePassthroughIfMatch(c, ctx, registry, raw, null, deps)
    if (remote) return remote
  }

  // 唯一调用形态:`POST /<nodePath>/<command>`,body 是 arguments + 保留调用控制
  // (无 {tool,arguments} 信封)。
  // 最长前缀 resolve 得到所属节点与剩余段;剩余段即命令名,必须恰一段(不为空、不含 '/')。
  // 节点本身(rest='')不可调用——必须带命令段。可见性/授权判在**节点路径**(决策:授权只到节点)。
  const resolved = await registry.resolve(raw).catch(() => null)
  if (resolved === null || resolved.rest === '' || resolved.rest.includes('/')) {
    throw TBError.notFound('not found')
  }
  const node: TreeNode = resolved.node
  const command = resolved.rest
  // 节点不可见 → 404(隐藏存在性),判在节点路径。
  if (!check(ctx, node.path, 'read').allow) throw TBError.notFound('not found')
  if (node.kind === 'topic') return invokeEvent(c, deps.eventRepository, node.path, command)
  const toolMarker = deviceToolMarker(node)

  type InvokeDelivery = 'fallback' | 'mailbox' | 'realtime'
  interface InvokeRequest {
    arguments: Record<string, unknown>
    delivery: InvokeDelivery
    explicitDelivery: boolean
  }
  let invokeRequest: Promise<InvokeRequest> | undefined
  // body 仍是 arguments 本体；`~delivery` 是唯一保留的调用控制字段，进入 handler 前剥离。
  const readInvokeRequest = async (): Promise<InvokeRequest> => {
    if (invokeRequest !== undefined) return await invokeRequest
    invokeRequest = (async () => {
      const parsed = toolMarker === null
        ? (await c.req.json().catch(() => null)) as unknown
        : await mailboxJsonObject(c, { allowEmpty: true })
      if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))) {
        throw new TBError('invalid_argument', 'body must be a JSON object (command arguments)')
      }
      const raw = { ...((parsed ?? {}) as Record<string, unknown>) }
      const unknownControls = Object.keys(raw).filter(
        key => key.startsWith('~') && key !== '~delivery',
      )
      if (unknownControls.length > 0) {
        throw new TBError(
          'invalid_argument',
          `unknown invocation control '${unknownControls[0]}'`,
        )
      }
      const rawDelivery = raw['~delivery']
      delete raw['~delivery']
      if (
        rawDelivery !== undefined
        && rawDelivery !== 'realtime'
        && rawDelivery !== 'mailbox'
        && rawDelivery !== 'fallback'
      ) {
        throw new TBError(
          'invalid_argument',
          '\'~delivery\' must be one of realtime, mailbox, fallback',
        )
      }
      return {
        arguments: raw,
        delivery: rawDelivery ?? 'realtime',
        explicitDelivery: rawDelivery !== undefined,
      }
    })()
    return await invokeRequest
  }
  const readInvokeBody = async (): Promise<Record<string, unknown>> => {
    const request = await readInvokeRequest()
    if (request.explicitDelivery) {
      throw new TBError(
        'invalid_argument',
        '\'~delivery\' is only supported by device-backed tool commands',
      )
    }
    return request.arguments
  }

  // --- device 自定义 tool 节点:providerConfig 标记 → 帧协议 call 转发。 ---
  // 须先于 mcp/http/tool 通用分支:provider 是设备本地保留 id(如 '@local'),不是 plugin。
  if (toolMarker !== null) {
    if (!check(ctx, node.path, 'call').allow) {
      throw new TBError('permission_denied', `no scope grants 'call' on '${node.path}'`)
    }
    const declared = toolMarker.cmds?.find(item => item.name.toLowerCase() === command)
    if (toolMarker.cmds !== undefined && declared === undefined) throw TBError.notFound('not found')
    const request = await readInvokeRequest()
    if (isProjectRead(command) && projectOf(node, toolMarker)) {
      if (request.delivery !== 'realtime') {
        throw new TBError('invalid_argument', 'Project reads require realtime delivery')
      }
      const value = await liveProjectRead(c, deps, node.path, command, request.arguments, node)
      const response = renderResult(value, negotiate(c.req.header('accept')))
      response.headers.set('x-tb-delivery', 'realtime')
      response.headers.set('cache-control', 'no-store')
      return response
    }
    const capability = declared?.delivery ?? 'realtime'
    const canRealtime = capability === 'realtime' || capability === 'both'
    const canMailbox = capability === 'mailbox' || capability === 'both'
    if (request.delivery === 'realtime' && !canRealtime) {
      throw new TBError('invalid_argument', 'device command does not support realtime delivery')
    }
    if (request.delivery === 'mailbox' && !canMailbox) {
      throw new TBError('invalid_argument', 'device command does not support mailbox delivery')
    }
    if (request.delivery === 'fallback' && !canMailbox) {
      throw new TBError('invalid_argument', 'device command does not support mailbox fallback')
    }
    const ttlSeconds = request.delivery === 'realtime'
      ? undefined
      : deviceOperationTtlSeconds(new URL(c.req.url))
    const enqueue = async (): Promise<Response> => await enqueueDeviceCommand(c, env, {
      arguments: request.arguments,
      command,
      marker: toolMarker,
      node,
      ...(ttlSeconds === undefined ? {} : { ttlSeconds }),
    })
    if (request.delivery === 'mailbox' || !canRealtime) return await enqueue()
    if (request.delivery === 'fallback' && deps.device === undefined) return await enqueue()

    const attempt = await attemptDevice(deps, toolMarker.deviceId, {
      expectedRegistration: { keyId: node.registeredBy, mountPath: toolMarker.mountPath },
      // 帧 path 含命令叶子段:<mount 相对路径>/<命令>。
      path: `${relativeDevicePath(node.path, toolMarker.mountPath)}/${command}`,
      arguments: request.arguments,
      context: deviceCallContextFrom(ctx),
    })
    if (attempt.disposition === 'not_dispatched' && request.delivery === 'fallback') {
      return await enqueue()
    }
    if (attempt.result.ok) {
      const response = renderResult(attempt.result.value, negotiate(c.req.header('accept')))
      response.headers.set('x-tb-delivery', 'realtime')
      return response
    }
    throw tbErrorFromBody(attempt.result.error)
  }

  // --- mcp/http/tool 上游工具调用:scope 恒 'call';虚拟名反查上游真名再调 Provider。 ---
  if (
    (node.kind === 'mcp' || node.kind === 'http' || node.kind === 'tool')
    && node.config !== undefined
  ) {
    if (!check(ctx, node.path, 'call').allow) {
      throw new TBError('permission_denied', `no scope grants 'call' on '${node.path}'`)
    }
    const args = await readInvokeBody()
    const provider = await providerFor(node, ctx, deps)
    const tools = await upstreamTools(node, provider, deps, false, new Date().toISOString(), searchSync)
    const upstreamName = resolveUpstreamTool(node.virtualize, tools, command)
    const result = await provider.call(upstreamName, args)
    // MCP RPC 业务错误(result.isError)是正常返回值(HTTP 200),按协商渲染其 content。
    return renderResult(result.content, negotiate(c.req.header('accept')))
  }

  // --- device shell 调用:节点级 read/call 后转发到设备通道。 ---
  if (node.kind === 'device' && node.config?.kind === 'device') {
    if (!check(ctx, node.path, 'call').allow) {
      throw new TBError('permission_denied', `no scope grants 'call' on '${node.path}'`)
    }
    const args = await readInvokeBody()
    if (command !== 'exec') {
      throw new TBError('invalid_argument', `unknown cmd '${command}' on '${node.path}'`)
    }
    const result = await invokeDevice(deps, node.config.deviceId, {
      expectedRegistration: { keyId: node.registeredBy, mountPath: deviceParentMount(node, 'shell') },
      path: 'shell/exec',
      arguments: args,
      context: deviceCallContextFrom(ctx),
    })
    return renderResult(result, negotiate(c.req.header('accept')))
  }

  // --- context namespace 数据面:四动词 + Search/Delete,cmd→scope 静态表判定。 ---
  if (node.kind === 'context' && node.config?.kind === 'context') {
    const cfg = node.config
    // ttl 懒回收:POST 命中即判,过期删节点并 404。
    await assertContextAlive(node, cfg, registry)
    const args = await readInvokeBody()
    const scope = contextScopeForCmd(command)
    const directUpload = command === 'create_upload'
    if (scope === null || (directUpload && cfg.provider !== 'storage' && cfg.provider !== 's3')) {
      throw new TBError('invalid_argument', `unknown cmd '${command}' on '${node.path}'`)
    }
    // 节点可见性(read→404)已在上方统一判过;这里按 cmd 的 read/write scope 判 403。
    if (!check(ctx, node.path, scope).allow) {
      throw new TBError('permission_denied', `no scope grants '${scope}' on '${node.path}'`)
    }
    // readOnly 挂载对写动词直接拒(provider 内亦拒,双保险)。
    if (cfg.readOnly === true && scope === 'write') {
      throw new TBError('permission_denied', `readOnly 挂载拒绝 '${command}'`)
    }
    if (directUpload) {
      const result = await dispatchContextUploadCmd(
        args,
        input => createContextUploadGrant(node, cfg, deps, input),
      )
      return renderResult(result, negotiate(c.req.header('accept')))
    }
    if (cfg.provider === 'device-fs') {
      const forwardedArgs = parseContextCmdArgs(command, args)
      const result = await invokeDevice(deps, deviceIdForDeviceFs(cfg), {
        expectedRegistration: { keyId: node.registeredBy, mountPath: deviceParentMount(node, 'fs') },
        path: `fs/${command}`,
        arguments: forwardedArgs,
        context: deviceCallContextFrom(ctx),
      })
      return renderResult(result, negotiate(c.req.header('accept')))
    }
    // device 自定义 context 节点:标记命中 → 相对路径转发到设备。
    const contextMarker = deviceMarkerOf(cfg.providerConfig)
    if (cfg.provider !== 'storage' && cfg.provider !== 's3' && contextMarker !== null) {
      const forwardedArgs = parseContextCmdArgs(command, args)
      const result = await invokeDevice(deps, contextMarker.deviceId, {
        expectedRegistration: { keyId: node.registeredBy, mountPath: contextMarker.mountPath },
        path: `${relativeDevicePath(node.path, contextMarker.mountPath)}/${command}`,
        arguments: forwardedArgs,
        context: deviceCallContextFrom(ctx),
      })
      return renderResult(result, negotiate(c.req.header('accept')))
    }
    if (cfg.provider !== 'storage' && cfg.provider !== 's3') {
      // SDK 进程内 context Provider(registerContext):按节点路径查本实例表。
      const local = localContext(deps, node)
      if (local !== null) {
        const result = await dispatchContextCmd(local, command, args)
        return renderResult(result, negotiate(c.req.header('accept')))
      }
      // plugin-backed context:provider 非 storage/s3 视为 plugin id,
      // 经 envelope 转发;plugin 不存在/禁用/kind 不符 → invalid_argument。
      const { manifest, export: exported } = await requirePluginExport(
        deps,
        cfg.provider,
        'context',
        'context',
        cfg.export,
      )
      const provider = createPluginContextProvider({
        manifest,
        secrets: deps.secrets,
        ctx: mountCallContext(ctx, node.path, cfg.providerConfig, exported.id),
        capabilities: exported.capabilities ?? [],
        ...(exported.methods !== undefined ? { methods: exported.methods } : {}),
        // 挂载 authRef = 上游凭证引用,平台代解析经 X-TB-Upstream-Auth 注入。
        ...(cfg.authRef !== undefined ? { upstreamAuthRef: cfg.authRef } : {}),
        ...(deps.pluginBindings !== undefined ? { bindings: deps.pluginBindings } : {}),
      })
      const result = await dispatchContextCmd(provider, command, args)
      return renderResult(result, negotiate(c.req.header('accept')))
    }
    const provider = await contextProviderFor(node, cfg, deps, c.req.url)
    const result = await dispatchContextCmd(provider, command, args)
    return renderResult(result, negotiate(c.req.header('accept')))
  }

  // --- skillhub 数据面:List/Get/Search(read)+ Publish/Remove(write)。 ---
  if (node.kind === 'skillhub' && node.config?.kind === 'skillhub') {
    const cfg = node.config
    // ttl 懒回收:POST 命中即判,过期删节点并 404。
    await assertContextAlive(node, cfg, registry)
    const args = await readInvokeBody()
    const scope = skillhubScopeForCmd(command)
    if (scope === null) {
      throw new TBError('invalid_argument', `unknown cmd '${command}' on '${node.path}'`)
    }
    // 节点可见性(read→404)已统一判过;这里按 cmd 的 read/write scope 判 403。
    if (!check(ctx, node.path, scope).allow) {
      throw new TBError('permission_denied', `no scope grants '${scope}' on '${node.path}'`)
    }
    if (cfg.readOnly === true && scope === 'write') {
      throw new TBError('permission_denied', `readOnly 挂载拒绝 '${command}'`)
    }
    const provider = await skillhubProviderFor(node, cfg, deps, c.req.url)
    const result = await dispatchSkillhubCmd(provider, command, args)
    return renderResult(result, negotiate(c.req.header('accept')))
  }

  if (node.kind !== 'builtin' || node.config?.kind !== 'builtin') {
    throw TBError.unimplemented(`kind '${node.kind}' not callable`)
  }

  const builtins = builtinsOf(store)
  const mod = builtins.get(node.config.module)
  if (!mod) throw TBError.unimplemented(`builtin module '${node.config.module}' not available`)

  const args = await readInvokeBody()
  const cmd = command
  rejectStoreCapabilityBodyFields(node.config.module, args)

  const spec = scopeForCmd(mod, node.path, cmd)
  if (!spec) throw new TBError('invalid_argument', `unknown cmd '${cmd}' on '${node.path}'`)

  // 按 cmd 声明的 scope 判定(资源 = 节点 path)。
  if (!check(ctx, node.path, spec.scope).allow) {
    throw new TBError('permission_denied', `no scope grants '${spec.scope}' on '${node.path}'`)
  }

  if (spec.scope === 'admin' && !check(ctx, `system/${node.config.module}`, 'admin').allow) {
    throw new TBError('permission_denied', 'builtin administration requires permission on its canonical system path')
  }

  // registry 模块的 write/update/delete 额外过注册路径规则(资源 = arguments.path)。
  let registryTarget: string | undefined
  if (node.config.module === 'registry' && ['write', 'update', 'delete'].includes(cmd)) {
    const targetPath = typeof args.path === 'string' ? args.path : undefined
    if (targetPath === undefined) {
      throw new TBError('invalid_argument', 'field \'path\' must be a string')
    }
    const cfgPatch
      = cmd === 'write'
        ? args.config
        : cmd === 'update'
          ? (args.patch as { config?: unknown } | undefined)?.config
          : undefined
    // 与 ~register 共享的安全链(remote 白名单 → 注册路径 → SecretRef → 各 kind 校验),
    // "两通道同权"由 registryMutation.ts 的单点实现保证。
    await assertNodeConfigMutation({
      action: cmd === 'delete' ? 'delete' : 'write',
      kind: cmd === 'write' ? args.kind : (args.patch as { kind?: unknown } | undefined)?.kind,
      config: cfgPatch,
      ctx,
      deps,
      registry,
      targetPath,
    })
    registryTarget = targetPath
  }
  if (registryTarget !== undefined && (cmd === 'write' || cmd === 'update')) {
    await searchSync?.ensureSeeded()
  }

  async function markMounts(pluginId: string) {
    const mounts = (await registry.subtree('')).filter(candidate => (
      candidate.kind === 'tool' && candidate.config?.kind === 'tool' && candidate.config.provider === pluginId
    ))
    return Promise.all(mounts.map(async node => ({ marker: await searchSync?.markNode(node.path), node })))
  }
  const pluginChange = node.config.module === 'plugin'
  const releaseSwitch = pluginChange && ['upgrade', 'rollback'].includes(cmd)
  let pluginMounts: Array<{ marker?: SearchDirtyMarker, node: TreeNode }> = []
  let priorDescriptor: PluginDescribe | undefined
  if (pluginChange && typeof args.id === 'string' && ['write', 'update', 'delete', 'upgrade', 'rollback'].includes(cmd)) {
    pluginMounts = await markMounts(args.id)
    if (releaseSwitch && pluginMounts.length) {
      const prior = await store.get(KEY_PLUGIN + args.id) as { describe?: PluginDescribe } | null
      priorDescriptor = prior?.describe
    }
  }

  const registryMarker = registryTarget === undefined
    ? undefined
    : await searchSync?.markNode(registryTarget)
  const audited = ['config', 'storage', 'deployment', 'maintenance', 'keys'].includes(node.config.module)
    && !['get', 'list', 'status', 'schema', 'validate', 'claim'].includes(cmd)
  const audit = audited ? { id: crypto.randomUUID(), actor: ctx.keyId, action: `${node.path}/${cmd}` } : undefined
  if (audit) await deps.adminAudit?.({ ...audit, outcome: 'started' })
  let result: unknown
  try {
    result = await mod.dispatch(cmd, args, ctx, {
      requestOrigin: resolveStoreRequestOrigin(c.req.url, deps.canonicalOrigin),
    })
    if (audit) await deps.adminAudit?.({ ...audit, outcome: 'succeeded' })
  } catch (error) {
    if (audit) await deps.adminAudit?.({ ...audit, outcome: 'failed' }).catch(() => {})
    await searchSync?.abort(registryMarker)
    await Promise.all(pluginMounts.map(async mount => await searchSync?.abort(mount.marker)))
    if (isTBError(error)) return tbErrorResponse(error)
    return tbErrorResponse(new TBError('internal', 'internal error'))
  }
  // 注册变更 → 失效该节点工具缓存 + mcp 会话/两套 OAuth 令牌(Write/Update/Delete 触发失效)。
  if (registryTarget !== undefined) {
    await invalidateNodeDerivedState(store, registryTarget)
    await searchSync?.reconcileNodeQuietly(registryTarget, { marker: registryMarker })
    const current = await registry.get(registryTarget).catch(() => null)
    if (current !== null && await refreshDynamicSearchNode(current, ctx, deps, searchSync)) {
      await searchSync?.abort(registryMarker)
    }
  }
  if (pluginChange && cmd === 'install') pluginMounts = await markMounts((result as PluginView).id)
  // Preserve mounted OAuth grants when the same exports retain the same OAuth contract.
  function oauthContracts(exports: PluginDescribe['exports']) {
    return canonicalCatalogJson(Object.fromEntries(exports.filter(e => e.oauth).map(e => [e.id, e.oauth])))
  }
  const preserveGrants = priorDescriptor && oauthContracts(priorDescriptor.exports) === oauthContracts((result as PluginView).exports)
  const pluginEmptyPaths: TreePath[] = []
  for (const mount of pluginMounts) {
    if (preserveGrants) await invalidateToolCache(store, mount.node.path)
    else await invalidateNodeDerivedState(store, mount.node.path)
    const providerId = mount.node.config?.kind === 'tool'
      ? mount.node.config.provider
      : ''
    const manifest = await store.get(KEY_PLUGIN + providerId)
    if (
      manifest !== null
      && (manifest as PluginManifest).enabled !== false
    ) {
      try {
        await refreshDynamicToolCache(mount.node, ctx, deps)
      } catch {
        // Marker remains pending; canonical plugin mutation is already durable.
      }
    } else {
      pluginEmptyPaths.push(mount.node.path)
      await searchSync?.reconcileNodeQuietly(mount.node.path, {
        marker: mount.marker,
        tools: [],
      })
    }
  }
  if (pluginMounts.length > 0) {
    await searchSync?.rebuildAll(
      pluginMounts.flatMap(mount => mount.marker === undefined ? [] : [mount.marker]),
      { authoritativeEmpty: pluginEmptyPaths },
    )
  }
  return renderResult(result, negotiate(c.req.header('accept')))
}
