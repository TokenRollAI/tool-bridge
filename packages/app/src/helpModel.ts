/**
 * 节点 `~help` 的 HelpModel 组装(表现渲染在 responses.ts,内容协商在 core)。
 *
 * 一个出口覆盖全部 kind:builtin 取模块静态声明,directory 列可见子节点,
 * mcp/http/tool 经 Provider 取上游工具集后虚拟化,context/skillhub 走静态动词表
 * (按 provider 自报能力裁剪)。remote 在调用点已透传,不进此函数。
 */
import {
  type BuiltinModule,
  type CallContext,
  contextHelpModel,
  contextMethodsOf,
  contextUploadCmd,
  derivePresence,
  deviceDirectoryHelpModel,
  deviceFsHelpModel,
  deviceShellHelpModel,
  eventCommands,
  type HelpModel,
  isReadOnlyProvider,
  NodeRegistryStore,
  optionalMethodsForCapabilities,
  skillhubHelpModel,
  TBError,
  toolsToHelpModel,
  type TreeNode,
  virtualizeTools,
} from '@tool-bridge/core'
import type { SearchSynchronizer } from './search/synchronizer'
import type { TbAppDeps } from './deps'
import {
  assertContextAlive,
  contextDirectUploadAvailable,
  localContext,
  pruneExpiredContext,
} from './contextNodes'
import { providerFor, requirePluginExport, upstreamTools } from './toolNodes'
import { deviceMarkerOf, deviceToolMarker } from './deviceNodes'
import { filterListVisible } from './paths'

/**
 * 节点的 HelpModel:builtin 取模块 help();directory 列可见子节点;mcp/http 经 Provider 取
 * 上游工具集(mcp 走缓存,`refresh` 强制刷新)→ 虚拟化 → `toolsToHelpModel`;context 静态
 * cmd 表(ttl 懒回收先行);其余 kind(device)未落地 → 501。remote 在调用点已透传,不进此函数。
 */
export async function helpModelFor(
  node: TreeNode,
  registry: NodeRegistryStore,
  ctx: CallContext,
  builtins: Map<string, BuiltinModule>,
  deps: TbAppDeps,
  opts: {
    /** MCP 等调用方已知没有 write scope 时可跳过可选直传能力探测。 */
    includeDirectUpload?: boolean
    now: string
    refresh: boolean
    schemas?: boolean
    /** env.searchSync 单例(mcp/tool fresh list 时同步派生索引);必填防漏传静默漂移。 */
    searchSync: SearchSynchronizer | undefined
  },
): Promise<HelpModel> {
  // schemas=1:节点级 `~help` 直接内联每个工具的全量 inputSchema(关闭两级披露的
  // 索引形态),让 agent 在一次往返里拿到可调用契约,省掉逐工具下钻。只影响 mcp/http/
  // tool 与 device tool 节点(其余 kind 本就在节点级带全量 schema)。
  if (node.kind === 'topic') {
    return eventCommands.helpModel(
      { path: node.path, kind: node.kind, description: node.description },
      cmd => node.config === undefined || cmd.scope === 'read',
    )
  }
  const index = opts.schemas !== true
  if (node.kind === 'builtin' && node.config?.kind === 'builtin') {
    const mod = builtins.get(node.config.module)
    if (mod) return mod.help(node.path)
    throw TBError.unimplemented(`builtin module '${node.config.module}' not available`)
  }
  if (node.kind === 'directory') {
    const children = filterListVisible(
      await pruneExpiredContext(await registry.children(node.path), registry),
      ctx.scopes,
    )
    if (node.online !== undefined) {
      const presence = derivePresence({
        online: node.online,
        ...(node.lastSeenAt !== undefined ? { lastSeenAt: node.lastSeenAt } : {}),
        now: opts.now,
      })
      return deviceDirectoryHelpModel(
        {
          path: node.path,
          description: node.description,
          presence,
          ...(node.deviceEnvironment === undefined ? {} : { environment: node.deviceEnvironment }),
          ...(node.deviceReportedAt === undefined ? {} : { reportedAt: node.deviceReportedAt }),
        },
        children.map(n => ({ path: n.path, kind: n.kind, description: n.description })),
      )
    }
    return {
      node: { path: node.path, kind: node.kind, description: node.description },
      cmds: [],
      children: children.map(n => ({ path: n.path, kind: n.kind, description: n.description })),
      hint: 'GET /<child-path>/~help describes a child node',
    }
  }
  // device 自定义 tool 节点:~help 来自注册时上送的工具表(cmds),
  // 不打设备;索引形态与 mcp/http 对齐,单工具全量 spec 走工具级 ~help(toolHelpModelFor)。
  const toolMarker = deviceToolMarker(node)
  if (toolMarker !== null) {
    return toolsToHelpModel(
      node.path,
      { kind: node.kind, description: node.description },
      toolMarker.cmds ?? [],
      { index },
    )
  }
  if (node.kind === 'mcp' || node.kind === 'http' || node.kind === 'tool') {
    const provider = await providerFor(node, ctx, deps)
    const raw = await upstreamTools(node, provider, deps, opts.refresh, opts.now, opts.searchSync)
    const { exposed } = virtualizeTools(node.virtualize, raw)
    // 默认索引形态(两级披露):不含 inputSchema,全量 spec 走工具级 ~help;
    // schemas=1 时 index=false,节点级即内联全量 schema。
    return toolsToHelpModel(
      node.path,
      { kind: node.kind, description: node.description },
      exposed,
      { index },
    )
  }
  if (node.kind === 'device' && node.config?.kind === 'device') {
    return deviceShellHelpModel(node.path, node.config.expose.shell ?? {})
  }
  // context:cmd 表静态声明(readOnly 隐藏写动词);~help 命中即做 ttl 懒回收。
  if (node.kind === 'context' && node.config?.kind === 'context') {
    await assertContextAlive(node, node.config, registry)
    if (node.config.provider === 'device-fs') {
      return deviceFsHelpModel(
        { path: node.path, description: node.description },
        { readOnly: node.config.readOnly ?? false },
      )
    }
    // device 自定义 context 节点:静态动词表(readOnly 隐藏写动词)。
    if (deviceMarkerOf(node.config.providerConfig) !== null) {
      return contextHelpModel(node, { readOnly: node.config.readOnly ?? false })
    }
    if (node.config.provider !== 'storage' && node.config.provider !== 's3') {
      const local = localContext(deps, node)
      if (local !== null) {
        // SDK 进程内 Provider:动词表 = 真实实现的 handler;无任何写动词即自动只读
        // (挂载期显式 readOnly 仍可额外收紧)。~help 与可调用集合据此始终吻合。
        return contextHelpModel(node, {
          methods: contextMethodsOf(local),
          readOnly: (node.config.readOnly ?? false) || isReadOnlyProvider(local),
        })
      }
      // plugin-backed 节点:动词表 = export 自报的 methods(plugin/v2 契约);未自报则
      // 退回旧默认(四动词 + 注册时声明的可选方法,Q12)。~help 与可调用集合由此始终吻合
      // —— providers/pluginContext.ts 按同一集合挂 handler。
      const model = contextHelpModel(node, { readOnly: node.config.readOnly ?? false })
      const { export: exported } = await requirePluginExport(
        deps,
        node.config.provider,
        'context',
        'context',
        node.config.export,
      )
      const declared
        = exported.methods !== undefined
          ? new Set(exported.methods)
          : new Set([
              'list',
              'get',
              'write',
              'update',
              ...optionalMethodsForCapabilities(exported.capabilities ?? []),
            ])
      return { ...model, cmds: model.cmds.filter(c => declared.has(c.name)) }
    }
    const model = contextHelpModel(node, { readOnly: node.config.readOnly ?? false })
    if (
      node.config.readOnly !== true
      && opts.includeDirectUpload !== false
      && await contextDirectUploadAvailable(node.config, deps)
    ) {
      return { ...model, cmds: [...model.cmds, contextUploadCmd(node.path)] }
    }
    return model
  }
  if (node.kind === 'skillhub' && node.config?.kind === 'skillhub') {
    await assertContextAlive(node, node.config, registry)
    return skillhubHelpModel(node, { readOnly: node.config.readOnly ?? false })
  }
  throw TBError.unimplemented(`~help for kind '${node.kind}' not implemented yet`)
}

/**
 * 命令级 `~help`(`GET /<nodePath>/<command>/~help`)对 builtin/context/skillhub 与
 * 标准 device shell 成立:
 * resolve 到父节点,构建其全量 HelpModel(schemas 形态,cmd 带 inputSchema),
 * 取出叶子段命中的单条 cmd 单独返回。mcp/http/tool 的工具级 help 由 toolHelpModelFor 承载,
 * 不进此函数(调用点已先试过)。命中不到(节点不可调用 / 命令不存在)→ null(交调用点 404)。
 *
 * 普通查询在 handleHelp 校验路径 read。仅授权父节点时，只允许查看已可见工具的静态命令。
 */
export async function commandHelpModelFor(
  registry: NodeRegistryStore,
  ctx: CallContext,
  builtins: Map<string, BuiltinModule>,
  deps: TbAppDeps,
  path: TreeNode['path'],
  opts: { refresh: boolean, schemas?: boolean, searchSync: SearchSynchronizer | undefined, visibleToolsOnly?: boolean },
): Promise<HelpModel | null> {
  const resolved = await registry.resolve(path).catch(() => null)
  if (resolved === null || resolved.rest === '' || resolved.rest.includes('/')) return null
  const { node, rest: command } = resolved
  if (opts.visibleToolsOnly && (
    (node.kind !== 'builtin' && node.kind !== 'device') || !filterListVisible([node], ctx.scopes).length
  )) return null
  // builtin/context/skillhub 与 device shell 在此处理；mcp/http/tool（含 device 自定义
  // tool）已由 toolHelpModelFor 命中，directory/remote 没有本地命令级 help。
  if (
    !(
      node.kind === 'builtin'
      || node.kind === 'topic'
      || node.kind === 'context'
      || node.kind === 'skillhub'
      || (node.kind === 'device' && node.config?.kind === 'device')
    )
  ) {
    return null
  }
  const full = await helpModelFor(node, registry, ctx, builtins, deps, {
    refresh: opts.refresh,
    schemas: true,
    now: new Date().toISOString(),
    searchSync: opts.searchSync,
  })
  const cmd = full.cmds.find(c => c.name === command)
  if (cmd === undefined) return null
  return {
    node: { path: `${node.path}/${command}`, kind: node.kind, description: cmd.h ?? full.node.description },
    cmds: [cmd],
  }
}
