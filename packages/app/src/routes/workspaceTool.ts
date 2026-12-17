import {
  assertSecretRefUse, buildHttpRequest, canonicalizePath, catalogDigest, check, checkRegisterPath,
  isKeyActive, isTBError, KEY_DEVICE_META, KEY_DEVICE_OWNER, KEY_NODE, KEY_SECRET,
  MemoryStateStore, NodeRegistryStore, resolveUpstreamTool, SecretStoreImpl, SKRegistryStore,
  TBError, type ToolSpec, type TreeNode,
} from '@tool-bridge/core'
import {
  parseResourceUri, type WorkspaceSelection, type WorkspaceToolInfo, workspaceToolInputs, workspaceToolResults,
} from '@tool-bridge/core/protocol'
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server'
import { z } from 'zod/v4'
import type { AppContext, TbAppDeps, TbHono } from '../deps'
import { deviceCallContextFrom, deviceToolMarker, invokeDevice, relativeDevicePath } from '../deviceNodes'
import { createHttpProvider } from '../providers/http'
import { resolveStoreRequestOrigin } from '../store'
import { validateMcpArguments } from '../mcpServer'
import { mailboxJsonObject } from './deviceMailbox'
import { runHandler } from '../responses'

export async function workspaceBody(c: AppContext, deps: TbAppDeps, maxBytes = 64 * 1024) {
  c.header('Cache-Control', 'no-store')
  const origin = new URL(resolveStoreRequestOrigin(c.req.url, deps.canonicalOrigin))
  if (origin.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) {
    throw new TBError('permission_denied', 'Workspace reads require an HTTPS gateway')
  }
  if (new URL(c.req.url).search || c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new TBError('invalid_argument', 'Send a JSON object without query parameters')
  }
  return mailboxJsonObject(c, { maxBytes })
}

const unsupported = () => new TBError('unavailable', 'Expected a registered read-only workspace tool')
const changed = () => new TBError('conflict', 'Workspace tool changed. Resolve and confirm the binding again.')
const invalid = () => new TBError('invalid_argument', 'Invalid workspace tool request')
const connection = z.object({
  deviceId: z.string(), keyId: z.string(), mountPath: z.string(), advertisedPaths: z.array(z.string()),
  connectedAt: z.string().optional(), disconnectedAt: z.never().optional(),
})

// A CLI command profile advertises a closed argument object and a one-shot
// process result. Session and project tools have different contracts.
// This is a declaration by the registered device, not executable attestation.
const processOutput = z.strictObject({
  type: z.literal('object'), additionalProperties: z.literal(false),
  required: z.array(z.string()).refine(names =>
    ['startedAt', 'completedAt', 'stdout', 'stderr', 'exitCode', 'outcome', 'stdoutTruncated', 'stderrTruncated']
      .every(name => names.includes(name))),
  properties: z.strictObject({
    startedAt: z.object({ type: z.literal('string') }), completedAt: z.object({ type: z.literal('string') }),
    stdout: z.object({ type: z.literal('string') }), stderr: z.object({ type: z.literal('string') }),
    exitCode: z.object({ type: z.literal('integer') }), outcome: z.object({ type: z.literal('string') }),
    signal: z.object({ type: z.literal('string') }).optional(),
    stdoutTruncated: z.object({ type: z.literal('boolean') }), stderrTruncated: z.object({ type: z.literal('boolean') }),
  }),
})

type Args = Record<string, unknown>
function schemaFor(spec: ToolSpec, args?: Args) {
  if (spec.effect !== 'read' || (spec.confirm !== undefined && spec.confirm !== false)) throw unsupported()
  const schema = z.looseObject({ type: z.literal('object'), $async: z.never().optional() }).safeParse(spec.inputSchema)
  if (!schema.success) throw unsupported()
  try {
    // Compile on resolve too. A required field missing from the empty probe
    // is a parameter error, distinct from a schema compilation failure.
    validateMcpArguments(schema.data, args ?? {}, spec.name)
  } catch (error) {
    if (!(error instanceof ProtocolError && error.code === ProtocolErrorCode.InvalidParams)) throw unsupported()
    if (args) throw invalid()
  }
  return schema.data
}

async function httpTarget(node: TreeNode, command: string, deps: TbAppDeps, rows: Map<string, unknown>) {
  const config = node.config
  if (config?.kind !== 'http' || 'auth' in config || typeof config.endpoint !== 'string'
    || !Array.isArray(config.tools) || !config.tools.every(tool => typeof tool?.name === 'string')) throw unsupported()
  let secrets = deps.secrets
  let credential
  if (config.authRef !== undefined) {
    // Resolve only the ciphertext read with this registration. A live lookup
    // during provider.call could silently use a replacement account.
    const key = KEY_SECRET + config.authRef
    const record = rows.get(key)
    const version = z.object({ iv: z.string(), revision: z.number(), keyId: z.string() }).safeParse(record)
    if (!version.success) throw unsupported()
    credential = version.data
    const snapshot = new MemoryStateStore()
    await snapshot.put(key, record)
    secrets = new SecretStoreImpl(snapshot, deps.encryptionKeyring ?? deps.encryptionKey)
    if (!secrets.available) throw unsupported()
  }
  const provider = createHttpProvider(config, secrets, { allowInsecure: deps.allowInsecureHttp })
  const specs = await provider.list()
  const upstream = resolveUpstreamTool(node.virtualize, specs, command)
  const def = config.tools.find(tool => tool.name === upstream)
  if (!def || def.method !== 'GET' || typeof def.pathTemplate !== 'string'
    || ('confirm' in def && def.confirm !== false)) throw unsupported()
  return {
    provider: 'http' as const, spec: specs.find(tool => tool.name === upstream)!,
    identity: { upstream, credential },
    invoke: async (args: Args) => {
      // URL parsers collapse even encoded dot segments in path parameters.
      const { url } = buildHttpRequest(def, config.endpoint, args)
      if (/\/(?:\.|%2e){1,2}(?:\/|$)/i.test(url.split(/[?#]/)[0]!)) throw invalid()
      try {
        return (await provider.call(upstream, args)).content
      } catch {
        // Transport errors can include a resolved URL or credential reference.
        throw new TBError('unavailable', 'Workspace query failed. Check its outcome before retrying.')
      }
    },
  }
}

function deviceTarget(c: AppContext, node: TreeNode, command: string, deps: TbAppDeps, rows: Map<string, unknown>) {
  const marker = deviceToolMarker(node)
  if (!marker?.cmds || node.config?.kind !== 'tool' || node.config.provider !== '@local'
    || node.virtualize || node.config.authRef !== undefined) throw unsupported()
  const { deviceId, mountPath, cmds } = marker
  const keyId = node.registeredBy
  const root = rows.get(KEY_NODE + canonicalizePath(mountPath)) as TreeNode | undefined
  const meta = connection.safeParse(rows.get(KEY_DEVICE_META + deviceId))
  const relative = relativeDevicePath(node.path, mountPath)
  if (!meta.success || meta.data.keyId !== keyId || meta.data.deviceId !== deviceId || meta.data.mountPath !== mountPath
    || !meta.data.advertisedPaths.includes(relative) || rows.has(KEY_DEVICE_OWNER + deviceId)
    || root?.kind !== 'directory' || root.path !== canonicalizePath(mountPath) || !root.registrationId
    || root.registeredBy !== keyId || root.deviceId !== deviceId || root.online !== true) throw TBError.notFound()
  const matches = cmds.filter(item => item.name.toLowerCase() === command)
  const spec = matches[0]
  if (!spec || matches.length !== 1 || spec.name !== command) throw TBError.notFound()
  if (/^(shell|fs|projects)(\/|$)/.test(relative)
    || (spec.delivery !== undefined && spec.delivery !== 'realtime' && spec.delivery !== 'both')
    || !processOutput.safeParse(spec.outputSchema).success
    || !z.object({ additionalProperties: z.literal(false) }).safeParse(spec.inputSchema).success) throw unsupported()
  return {
    provider: 'device' as const, spec,
    identity: { root: root.registrationId, connectedAt: meta.data.connectedAt, environment: root.deviceEnvironment },
    invoke: async (args: Args) => {
      const result = await invokeDevice(deps, deviceId, {
        expectedRegistration: { keyId, mountPath }, path: relative + '/' + command,
        arguments: args, context: deviceCallContextFrom(c.get('ctx')),
      }, { allowUpload: false })
      const output = z.record(z.string(), z.unknown()).safeParse(result)
      try {
        if (!output.success) throw unsupported()
        validateMcpArguments(spec.outputSchema, output.data, command)
      } catch {
        throw new TBError('unavailable', 'Invalid structured command response')
      }
      return output.data
    },
  }
}

async function target(c: AppContext, deps: TbAppDeps, { uri, path }: WorkspaceSelection, expected?: string) {
  const ref = parseResourceUri(uri)
  if (!ref?.selector || ref.selector.startsWith('~') || ref.name !== path.split('/').at(-1)!.normalize('NFC')) throw invalid()
  const command = ref.selector
  const caller = c.get('ctx')
  const store = c.get('store')
  const current = await c.get('authenticate')()
  if (!current || current.keyId !== caller.keyId || current.owner !== caller.owner) throw TBError.unauthenticated()
  if (!check(current, path, 'read').allow || !check(current, path, 'call').allow) throw TBError.notFound()
  const node = await new NodeRegistryStore(store).get(path)
  if (!node.registrationId || node.path !== path) throw unsupported()
  const marker = deviceToolMarker(node)
  const issuer = await new SKRegistryStore(store).get(node.registeredBy).catch((error: unknown) => {
    if (isTBError(error) && error.code === 'not_found') throw TBError.notFound()
    throw error
  })
  const paths = marker ? [marker.mountPath, path] : [path]
  if (issuer.id !== node.registeredBy || !isKeyActive(issuer, new Date().toISOString())
    || !paths.every(targetPath => checkRegisterPath({
      sk: issuer, targetPath, action: 'write', reservedRoots: deps.reservedRoots,
    }).allow)) throw TBError.notFound()
  assertSecretRefUse(issuer.scopes, node.config)
  const child = KEY_NODE + path + '/' + command
  const rows = await store.getMany([
    KEY_NODE + path, child,
    ...(marker ? [KEY_NODE + canonicalizePath(marker.mountPath), KEY_DEVICE_META + marker.deviceId, KEY_DEVICE_OWNER + marker.deviceId] : []),
    ...(node.config?.kind === 'http' && node.config.authRef ? [KEY_SECRET + node.config.authRef] : []),
  ])
  // A physical child would shadow this virtual command in ordinary HTBP.
  if (rows.has(child)) throw TBError.notFound()
  if ((rows.get(KEY_NODE + path) as TreeNode | undefined)?.registrationId !== node.registrationId) throw changed()
  const selected = node.kind === 'http'
    ? await httpTarget(node, command, deps, rows)
    : deviceTarget(c, node, command, deps, rows)
  // Compare the same mount across independently authorized principals. Only
  // fixed HTTP credentials or device profiles are supported here. Never add
  // caller-dependent upstream grants without a verifiable account identity.
  const sourceId = await catalogDigest({
    domain: 'tb.workspace.tool.v1', uri, path, command,
    registrationId: node.registrationId, registeredBy: issuer.id, config: node.config,
    virtualize: node.virtualize, identity: selected.identity,
  })
  if (expected !== undefined && expected !== sourceId) throw changed()
  return { ...selected, command, sourceId }
}

export function registerWorkspaceTools(app: TbHono, deps: TbAppDeps) {
  app.post('/~workspace/tools/resolve', c => runHandler(async () => {
    const input = workspaceToolInputs.resolve.safeParse(await workspaceBody(c, deps))
    if (!input.success) throw invalid()
    const { command, sourceId, provider, spec } = await target(c, deps, input.data)
    const info: WorkspaceToolInfo = {
      ...input.data, command, sourceId, effect: 'read', provider, inputSchema: schemaFor(spec),
    }
    return c.json(workspaceToolResults.resolve.parse(info))
  }))
  app.post('/~workspace/tools/call', c => runHandler(async () => {
    const input = workspaceToolInputs.call.safeParse(await workspaceBody(c, deps))
    if (!input.success) throw invalid()
    const { uri, path, sourceId, arguments: args } = input.data
    const selected = await target(c, deps, input.data, sourceId)
    schemaFor(selected.spec, args)
    // Recheck both successful and failed replies. Never retry an unknown outcome.
    const content = await selected.invoke(args).finally(() => target(c, deps, input.data, sourceId))
    return c.json(workspaceToolResults.call.parse({ uri, path, sourceId, content }))
  }))
}
