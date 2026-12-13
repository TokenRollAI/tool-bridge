import {
  matchesWorkspacePage, matchesWorkspaceRead, type WorkspaceInput, workspaceInputs, workspaceParams, workspaceResults,
} from '@tool-bridge/core/protocol'
import {
  type CallContext, check, checkRegisterPath, isKeyActive, isTBError, SKRegistryStore, TBError, type ToolSpec,
} from '@tool-bridge/core'
import { z } from 'zod/v4'
import type { AppContext, TbAppDeps, TbHono } from '../deps'
import { attemptDevice, deviceCallContextFrom, relativeDevicePath, tbErrorFromBody } from '../deviceNodes'
import { resolveStoreRequestOrigin } from '../store'
import { mailboxJsonObject } from './deviceMailbox'
import { registeredProject } from '../discovery'
import { runHandler } from '../responses'

const integer = z.object({ type: z.literal('integer') })
const page = { offset: integer, limit: integer }
const paging = {
  list: z.object({ properties: z.object({ ...page, listingVersion: z.object({ type: z.literal('string') }) }) }),
  read: z.object({ properties: z.object(page) }),
  grep: z.object({ properties: z.object({ ...page, livePage: z.object({ const: z.literal(true) }) }) }),
}

// A legacy device might silently ignore a continuation and repeat page one.
// Only an initial query or a file the client can slice locally may downgrade.
function workspaceArgs(spec: ToolSpec, args: Record<string, unknown>) {
  const { name } = spec
  if (name !== 'list' && name !== 'read' && name !== 'grep') return args
  if (paging[name].safeParse(spec.inputSchema).success) return args
  if (name !== 'read' && (args.listingVersion !== undefined || (args.offset ?? 0) !== 0)) {
    throw new TBError('unavailable', 'Upgrade and reconnect the device before requesting another page.')
  }
  const legacy = { ...args }
  delete legacy.offset
  delete legacy.livePage
  if (name !== 'grep') delete legacy.limit
  return legacy
}

export function isProjectRead(command: string) {
  return command === 'revision' || Object.hasOwn(workspaceInputs, command)
}

// Shared by the ordinary command endpoint (including MCP) and the pinned
// workspace endpoint. The device checks its directory grant independently.
export async function liveProjectRead(
  c: AppContext, deps: TbAppDeps, path: string, command: string, args: Record<string, unknown>,
  source: 'workspace' | { registeredBy: string },
) {
  const caller = c.get('ctx')
  const store = c.get('store')
  const endpoint = async (ctx: CallContext) => {
    if (!check(ctx, path, 'read').allow || !check(ctx, path, 'call').allow) throw TBError.notFound()
    const project = await registeredProject(store, ctx, path)
    const spec = project.marker.cmds?.find(item => item.name === command)
    if (!spec || spec.effect !== 'read' || spec.confirm !== false || spec.delivery === 'mailbox') {
      throw new TBError('unavailable', 'Expected a read-only project operation on this device.')
    }
    return { ...project, spec }
  }
  const before = await endpoint(caller)
  const { node, marker } = before
  const keyId = node.registeredBy
  let forwarded = args
  if (source === 'workspace') {
    const { registration, ...input } = args
    // Never send even the old binding or relative filename to a replacement.
    if (command !== 'info' && registration !== keyId) {
      throw new TBError('conflict', 'Device registration changed. Check the original project before rebinding.')
    }
    forwarded = workspaceArgs(before.spec, input)
  } else if (source.registeredBy !== keyId) throw TBError.notFound()
  const attempt = await attemptDevice(deps, marker.deviceId, {
    expectedRegistration: { keyId, mountPath: marker.mountPath },
    path: relativeDevicePath(node.path, marker.mountPath) + '/' + command,
    arguments: forwarded,
    context: deviceCallContextFrom(caller),
  }, { allowUpload: false })

  // Device output, including a failure message, must not outlive the caller,
  // the registered project, or the authority of the key that advertised it.
  const current = await c.get('authenticate')()
  if (!current || current.keyId !== caller.keyId || current.owner !== caller.owner) throw TBError.unauthenticated()
  const [after, device] = await Promise.all([
    endpoint(current),
    new SKRegistryStore(store).get(keyId).catch((error: unknown) => {
      if (isTBError(error) && error.code === 'not_found') throw TBError.notFound()
      throw error
    }),
  ])
  if (after.node.registeredBy !== keyId || (before.advertised && !after.advertised)
    || device.id !== keyId || !isKeyActive(device, new Date().toISOString())
    || ![marker.mountPath, path].every(targetPath => checkRegisterPath({
      sk: device, targetPath, action: 'write', reservedRoots: deps.reservedRoots,
    }).allow)) {
    throw TBError.notFound()
  }
  // A reconnect may have dropped support for a continuation while we waited.
  if (source === 'workspace' && command !== 'read' && (forwarded.offset || forwarded.listingVersion)) {
    workspaceArgs(after.spec, forwarded)
  }
  if (!attempt.result.ok) throw tbErrorFromBody(attempt.result.error)
  const value = attempt.result.value
  if (source === 'workspace' && command === 'info' && value && typeof value === 'object') {
    return { ...value, registration: keyId }
  }
  return value
}

// An existing binding must never be routed to a federation alias, plugin,
// mailbox or replacement tool that happens to occupy the same tree path.
export function registerWorkspace(app: TbHono, deps: TbAppDeps) {
  app.post('/~workspace/device/:deviceId/projects/:name/:command', c => runHandler(async () => {
    c.header('Cache-Control', 'no-store')
    const origin = new URL(resolveStoreRequestOrigin(c.req.url, deps.canonicalOrigin))
    if (origin.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) {
      throw new TBError('permission_denied', 'Workspace reads require an HTTPS gateway')
    }
    const params = workspaceParams.safeParse(c.req.param())
    if (!params.success) throw TBError.notFound()
    const { deviceId, name, command } = params.data
    if (new URL(c.req.url).search || c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      throw new TBError('invalid_argument', 'Send a JSON object without query parameters')
    }
    const input = workspaceInputs[command].safeParse(await mailboxJsonObject(c, { maxBytes: 64 * 1024 }))
    if (!input.success) throw new TBError('invalid_argument', 'Invalid workspace request')
    const raw = await liveProjectRead(c, deps, 'device/' + deviceId + '/projects/' + name, command, input.data, 'workspace')
    const result = workspaceResults[command].safeParse(raw)
    // Input and output schemas are selected by the same validated operation.
    if (!result.success
      || ('deviceId' in result.data && (result.data.deviceId !== deviceId || result.data.name !== name))
      || ('content' in result.data && !matchesWorkspaceRead(input.data as WorkspaceInput<'read'>, result.data))
      || ('truncated' in result.data && !matchesWorkspacePage(input.data as WorkspaceInput<'list' | 'grep'>, result.data))) {
      throw new TBError('unavailable', 'Invalid device project response')
    }
    return c.json(result.data)
  }))
}
