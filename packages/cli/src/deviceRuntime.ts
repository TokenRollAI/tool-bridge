import {
  createDeviceMailboxProcessor,
  type DeviceCallContext,
  type DeviceConnection,
  type DeviceConnectionState,
  type DeviceCredentialProvider,
  type DeviceWebSocketFactory,
  deviceWsUrl,
  isTBError,
  openPortableDeviceConnection,
  TBError,
} from '@tool-bridge/sdk/device'
import {
  type ContextEntryInput,
  type ContextPatch,
  createObjectContextProvider,
  type DeviceAbortSignal,
  type DeviceExpose,
  type ListOptions,
  type ObjectContextProvider,
  type SearchOptions,
} from '@tool-bridge/core'
import {
  createProcessSessionManager,
  createShellExecutor,
  createStructuredCommandRuntime,
  FsObjectStore,
  type StructuredCommandProfile,
} from '@tool-bridge/core/node'
import WS, { type ClientOptions } from 'ws'
import { assertDeviceSessionPaths, deviceSessionBindings, sessionExposeNodes } from './deviceSessions'
import { checkedPairingAccess, effectivePairingUser } from './pairingCredentials'
import { createFileDeviceOperationJournal } from './deviceMailboxJournal'
import { createProjectRuntime } from './project/runtime'
import { CliError } from './http'

export { deviceWsUrl }

export interface DeviceConnectionOptions {
  baseUrl: string
  commandProfiles?: StructuredCommandProfile[]
  deviceId: string
  expose: DeviceExpose
  mountPath?: string
  onMailboxError?: (error: Error) => void
  onReady?: (mountPath: string) => void
  onStateChange?: (state: DeviceConnectionState) => void
  pairingExpiresAt?: string
  projects?: boolean
  shellSessionPath?: string
  sk: string
}

export type DeviceConnectionHandle = DeviceConnection

const nodeWebSocketFactory: DeviceWebSocketFactory = {
  open({ headers, protocols, url }) {
    const options: ClientOptions = {
      ...(headers === undefined ? {} : { headers: { ...headers } }),
    }
    const socket = protocols === undefined
      ? new WS(url, options)
      : new WS(url, typeof protocols === 'string' ? protocols : [...protocols], options)
    return socket as unknown as WebSocket
  },
}

function fsProvider(
  store: FsObjectStore,
  mountPath: string,
  readOnly: boolean,
): ObjectContextProvider {
  return createObjectContextProvider(store, {
    nsPath: `${mountPath}/fs`,
    readOnly,
  })
}

async function dispatchFs(
  provider: ObjectContextProvider,
  tool: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (tool.toLowerCase()) {
    case 'list':
      return await provider.list((args.path as string) ?? '', args.opts as ListOptions | undefined)
    case 'get':
      return await provider.get(args.path as string)
    case 'write':
      if (typeof args.entry !== 'object' || args.entry === null) {
        throw new TBError('invalid_argument', 'write 需要对象 \'entry\'')
      }
      return await provider.write(args.path as string, args.entry as ContextEntryInput)
    case 'update':
      if (typeof args.patch !== 'object' || args.patch === null) {
        throw new TBError('invalid_argument', 'update 需要对象 \'patch\'')
      }
      return await provider.update(args.path as string, args.patch as ContextPatch)
    case 'delete':
      return await provider.delete(args.path as string)
    case 'search':
      return await provider.search(args.query as string, args.opts as SearchOptions | undefined)
    default:
      throw new TBError('invalid_argument', `unknown fs cmd '${tool}'`)
  }
}

/**
 * handler 里可能同时冒出 `@tool-bridge/core/node`(shell/fs/structured)与 `@tool-bridge/sdk/device`
 * 两条来源的 TBError;CLI 从源码 alias 打包时它们是同一个类,npm 消费 SDK 时则是两份 core 副本。
 * `isTBError` 按品牌识别所有副本,再统一重建为本地 SDK 的 TBError,让后续 `toJSON()` 走同一条路。
 */
function bridgeCoreError(error: unknown): never {
  if (!isTBError(error)) throw error
  // 类型守卫把 error 标成本副本的 TBError,但运行时可能是另一份 core 的实例;
  // 先按 unknown 判原型再决定是否重建,避免 TS 把 else 分支收窄成 never。
  if ((error as unknown) instanceof TBError) throw error
  throw new TBError(error.code, error.message, { retryable: error.retryable })
}

function cliError(error: unknown): CliError {
  if (error instanceof CliError) return error
  if (isTBError(error)) {
    return new CliError(error.message, error.code, error.retryable)
  }
  return new CliError(error instanceof Error ? error.message : String(error))
}

export function startDeviceConnection(opts: DeviceConnectionOptions): DeviceConnectionHandle {
  if (opts.projects && (Object.keys(opts.expose).length || opts.mountPath || opts.commandProfiles?.length || opts.shellSessionPath)) {
    throw new CliError('Projects cannot be mixed with other exposures or custom mount paths')
  }
  // Daemons re-open a frozen config in a new process. Recheck the effective
  // user and real filesystem paths before accepting calls on that registration.
  const access = opts.expose.runAs === undefined ? undefined : checkedPairingAccess(opts.expose)
  if (access && (opts.mountPath !== undefined || opts.commandProfiles?.length || opts.shellSessionPath !== undefined)) {
    throw new CliError('Paired access cannot be combined with custom paths, profiles or sessions.', 'permission_denied')
  }
  let projects: ReturnType<typeof createProjectRuntime> | undefined
  const shell = opts.expose.shell === undefined
    ? undefined
    : createShellExecutor({ allow: opts.expose.shell.allow ?? [], pairedAccess: !!access })
  const store = opts.expose.fs === undefined ? undefined : new FsObjectStore(opts.expose.fs.roots, { pinRoots: !!access })
  const readOnly = opts.expose.fs?.readOnly ?? false
  const structured = new Map<string, ReturnType<typeof createStructuredCommandRuntime>>()
  for (const profile of opts.commandProfiles ?? []) {
    const runtime = createStructuredCommandRuntime(profile)
    if (
      runtime.path === 'shell'
      || runtime.path.startsWith('shell/')
      || runtime.path === 'fs'
      || runtime.path.startsWith('fs/')
    ) {
      throw new CliError(`structured command path '${runtime.path}' conflicts with shell/fs`)
    }
    if ([...structured.keys()].some(path =>
      path === runtime.path
      || path.startsWith(`${runtime.path}/`)
      || runtime.path.startsWith(`${path}/`))) {
      throw new CliError(`structured command path '${runtime.path}' conflicts with another profile`)
    }
    structured.set(runtime.path, runtime)
  }
  const bindings = deviceSessionBindings(opts.commandProfiles ?? [], opts.shellSessionPath, opts.expose.shell)
  const sessionPaths = new Set(bindings.map(binding => binding.path))
  const customPaths = (opts.expose.nodes ?? []).map(node => node.path)
    .filter(path => !sessionPaths.has(path) && !structured.has(path))
  assertDeviceSessionPaths(opts.commandProfiles ?? [], bindings, customPaths)
  const sessions = createProcessSessionManager()
  for (const binding of bindings) sessions.register(binding)
  const expose: DeviceExpose = {
    ...opts.expose,
    environment: {
      platform: process.platform === 'linux' || process.platform === 'darwin' || process.platform === 'win32'
        ? process.platform
        : 'other',
      arch: process.arch,
      runtime: typeof process.versions.bun === 'string' ? 'bun' : 'node',
      runtimeVersion: process.versions.bun ?? process.versions.node,
      ...(bindings.length === 0 ? {} : { runtimeId: sessions.runtimeId }),
    },
    ...(bindings.length === 0
      ? {}
      : { nodes: [
          ...(opts.expose.nodes ?? []).filter(node => !sessionPaths.has(node.path)),
          ...sessionExposeNodes(bindings),
        ] }),
  }
  let sessionCleanup: Promise<void> | undefined
  const cleanupSessions = (): Promise<void> => sessionCleanup ??= sessions.close()
  let activeMountPath = opts.mountPath ?? `device/${opts.deviceId}`
  let files = store === undefined ? undefined : fsProvider(store, activeMountPath, readOnly)

  const handler = async (call: {
    arguments: Record<string, unknown>
    context?: DeviceCallContext
    path: string
    signal: DeviceAbortSignal
  }): Promise<unknown> => {
    const slash = call.path.lastIndexOf('/')
    const mount = slash < 0 ? call.path : call.path.slice(0, slash)
    const cmd = slash < 0 ? '' : call.path.slice(slash + 1)
    try {
      if (access && effectivePairingUser() !== access.runAs) throw new TBError('permission_denied', 'The device user changed')
      if (projects) return await projects.invoke(mount, cmd, call)
      if (sessionPaths.has(mount)) {
        return await sessions.invoke(mount, cmd, call.arguments, {
          ...(call.context === undefined ? {} : { caller: call.context.caller }),
          signal: call.signal,
        })
      }
      if (mount === 'shell') {
        if (cmd !== 'exec') throw new TBError('invalid_argument', `unknown shell cmd '${cmd}'`)
        if (shell === undefined) throw TBError.notFound('shell not exposed')
        const command = call.arguments.command
        if (typeof command !== 'string' || command.trim() === '') {
          throw new TBError('invalid_argument', 'exec 需要字符串 \'command\'')
        }
        return await shell(command, {
          ...(typeof call.arguments.cwd === 'string'
            ? { cwd: call.arguments.cwd }
            : {}),
          ...(typeof call.arguments.timeoutMs === 'number'
            ? { timeoutMs: call.arguments.timeoutMs }
            : {}),
        })
      }
      if (mount === 'fs') {
        if (files === undefined) throw TBError.notFound('fs not exposed')
        return await dispatchFs(files, cmd, call.arguments)
      }
      const structuredCommand = structured.get(mount)
      if (structuredCommand !== undefined) {
        return await structuredCommand.invoke(cmd, call.arguments, { signal: call.signal })
      }
      throw TBError.notFound(`device path not exposed:'${call.path}'`)
    } catch (error) {
      bridgeCoreError(error)
    }
  }

  let userClosed = false
  let settled = false
  let resolveClosed!: () => void
  let rejectClosed!: (error: Error) => void
  const closed = new Promise<void>((resolve, reject) => {
    resolveClosed = resolve
    rejectClosed = reject
  })
  const fail = (error: unknown): void => {
    if (settled || userClosed) return
    settled = true
    void cleanupSessions().then(
      () => rejectClosed(cliError(error)),
      cleanupError => rejectClosed(cliError(cleanupError)),
    )
  }
  const connectionControl: { close?: () => void } = {}
  const credentialProvider: DeviceCredentialProvider = {
    // SDK 每次 reconnect/HTTP claim 都重新调用 prepare；不把 Bearer 固化进 transport。
    prepare: () => ({ headers: { authorization: `Bearer ${opts.sk}` } }),
    invalidate: (error) => {
      fail(new TBError(error.code, error.message, { retryable: error.retryable }))
      // WS rejection 的 SDK handler 会在 invalidate 返回后保留权威错误并自行关闭；延后一拍
      // 可避免同步 close 把它覆盖成 user close，同时让独立 HTTP claim 的 401 也能关掉 socket。
      queueMicrotask(() => connectionControl.close?.())
    },
  }
  const mailboxNodes = (opts.expose.nodes ?? [])
    .filter(node => node.kind === 'tool')
    .map(node => ({
      path: node.path,
      kind: 'tool' as const,
      description: node.description,
      ...(node.cmds === undefined ? {} : { cmds: node.cmds }),
    }))
  const hasMailboxCommands = mailboxNodes.some(node =>
    node.cmds?.some(command => command.delivery === 'mailbox' || command.delivery === 'both'),
  )
  const mailbox = hasMailboxCommands
    ? createDeviceMailboxProcessor({
        baseUrl: opts.baseUrl,
        credentialProvider,
        deviceId: opts.deviceId,
        expose: { nodes: mailboxNodes },
        handler,
        journal: createFileDeviceOperationJournal({
          baseUrl: opts.baseUrl,
          deviceId: opts.deviceId,
        }),
      })
    : undefined
  let mailboxOnline = false
  let mailboxWake: NodeJS.Timeout | undefined
  let mailboxDrainController: AbortController | undefined
  const stopMailbox = (): void => {
    mailboxOnline = false
    clearTimeout(mailboxWake)
    mailboxDrainController?.abort()
  }
  const drainMailbox = (): void => {
    clearTimeout(mailboxWake)
    if (!mailboxOnline || !mailbox || mailboxDrainController) return
    const controller = new AbortController()
    mailboxDrainController = controller
    const batchSize = 50
    let nextPollMs = 15_000
    void mailbox.drain({ signal: controller.signal, maxOperations: batchSize })
      .then(({ processed }) => {
        if (processed === batchSize) nextPollMs = 0
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          opts.onMailboxError?.(error instanceof Error ? error : new Error(String(error)))
        }
      })
      .finally(() => {
        mailboxDrainController = undefined
        if (mailboxOnline && !userClosed && !settled) {
          mailboxWake = setTimeout(drainMailbox, controller.signal.aborted ? 0 : nextPollMs)
          mailboxWake.unref()
        }
      })
  }

  const connection = openPortableDeviceConnection({
    baseUrl: opts.baseUrl,
    deviceId: opts.deviceId,
    expose: async () => {
      if (access) checkedPairingAccess(access)
      if (!opts.projects) return expose
      // Re-read the saved roots at every handshake; never keep a stale project handler across reconnects.
      projects = undefined
      projects = createProjectRuntime(opts.baseUrl, opts.deviceId, opts.sk)
      return { ...expose, nodes: projects.nodes }
    },
    mountPath: opts.mountPath,
    webSocketFactory: nodeWebSocketFactory,
    credentialProvider,
    onStateChange: (state) => {
      opts.onStateChange?.(state)
      if (state === 'ready') {
        mailboxOnline = true
        drainMailbox()
      } else {
        // The HTTP lease is independent of transient WebSocket reconnection.
        mailboxOnline = false
        clearTimeout(mailboxWake)
      }
    },
    handler,
  })
  connectionControl.close = () => connection.close()
  const ready = connection.ready.then((mountPath) => {
    if (store !== undefined && mountPath !== activeMountPath) {
      activeMountPath = mountPath
      files = fsProvider(store, mountPath, readOnly)
    }
    opts.onReady?.(mountPath)
    return mountPath
  }, (error: unknown) => {
    fail(error)
    throw cliError(error)
  })
  // runDeviceConnection consumes `closed`; avoid an unhandled parallel ready rejection.
  ready.catch(() => {})
  connection.closed.then(() => {
    stopMailbox()
    if (settled) return
    settled = true
    void cleanupSessions().then(resolveClosed, error => rejectClosed(cliError(error)))
  }, fail)

  return {
    ready,
    closed,
    get state() {
      return connection.state
    },
    close() {
      userClosed = true
      stopMailbox()
      void cleanupSessions().catch(fail)
      connection.close()
    },
    restart() {
      connection.restart()
    },
    resume() {
      connection.resume()
    },
    suspend() {
      stopMailbox()
      connection.suspend()
    },
  }
}

export async function runDeviceConnection(opts: DeviceConnectionOptions): Promise<void> {
  const remaining = opts.pairingExpiresAt ? Date.parse(opts.pairingExpiresAt) - Date.now() : undefined
  if (remaining !== undefined && !(remaining > 0 && remaining <= 2_147_483_647)) {
    throw new CliError('Device pairing expired. Run tb connect --pair to request a new one.', 'permission_denied')
  }
  const handle = startDeviceConnection(opts)
  const stop = () => handle.close()
  const expiry = remaining === undefined ? undefined : setTimeout(stop, remaining)
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    await handle.closed
  } finally {
    clearTimeout(expiry)
    handle.close()
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}
