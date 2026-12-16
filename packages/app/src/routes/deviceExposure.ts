import {
  canonicalCatalogJson, check, checkRegisterPath, isKeyActive, isTBError, KEY_DEVICE_META, KEY_DEVICE_OWNER,
  KEY_NODE, negotiate, SKRegistryStore, TBError, type TreeNode,
} from '@tool-bridge/core'
import { z } from 'zod/v4'
import type { AppContext, TbAppDeps } from '../deps'
import { deviceCallContextFrom, deviceParentMount, invokeDevice } from '../deviceNodes'
import { pairedOwner } from '../devicePairing'
import { renderResult } from '../responses'

const registration = z.object({
  deviceId: z.string(), keyId: z.string(), mountPath: z.string(),
  advertisedPaths: z.array(z.string()).optional(), connectedAt: z.string().optional(),
  disconnectedAt: z.string().optional(),
})

// The device may already have executed the command or written the file.
// Discard late replies (including device errors) without replaying the call.
export async function invokeDeviceExposure(
  c: AppContext, deps: TbAppDeps, node: TreeNode, deviceId: string, scope: 'call' | 'read' | 'write',
  command: string, args: Record<string, unknown>,
) {
  const caller = c.get('ctx')
  const store = c.get('store')
  const leaf = scope === 'call' ? 'shell' : 'fs'
  const mountPath = deviceParentMount(node, leaf)
  const keyId = node.registeredBy
  const request = {
    expectedRegistration: { keyId, mountPath },
    path: `${leaf}/${command}`, arguments: args, context: deviceCallContextFrom(caller),
  }
  const owner = KEY_DEVICE_OWNER + deviceId
  const meta = KEY_DEVICE_META + deviceId
  const ownerId = await store.get(owner)
  if (ownerId !== keyId) {
    // A retired pairing may leave an expired owner row. Legacy dedicated
    // credentials otherwise keep their existing behavior and upload contract.
    if (ownerId !== null && await pairedOwner(store, deviceId)) throw TBError.notFound()
    return renderResult(await invokeDevice(deps, deviceId, request), negotiate(c.req.header('accept')))
  }
  const changed = () => TBError.notFound('Device access changed. Verify the operation before retrying.')
  function connection(rows: Map<string, unknown>) {
    // Embedded hosts may not persist transport metadata.
    if (!rows.has(meta)) return
    const result = registration.safeParse(rows.get(meta))
    if (!result.success) throw changed()
    const current = result.data
    if (current.keyId !== keyId || current.mountPath !== mountPath || current.deviceId !== deviceId
      || current.disconnectedAt || (current.advertisedPaths && !current.advertisedPaths.includes(leaf))) throw changed()
    return current
  }
  async function authorize(previous?: z.infer<typeof registration>) {
    const [current, rows, device] = await Promise.all([
      c.get('authenticate')(),
      store.getMany([owner, meta, KEY_NODE + mountPath, KEY_NODE + node.path]),
      new SKRegistryStore(store).get(keyId).catch((error: unknown) => {
        if (isTBError(error) && error.code === 'not_found') throw changed()
        throw error
      }),
    ])
    if (!current || current.keyId !== caller.keyId || current.owner !== caller.owner) throw TBError.unauthenticated()
    if (!check(current, node.path, 'read').allow || !check(current, node.path, scope).allow) throw changed()
    if (rows.get(owner) !== keyId || device.id !== keyId || !isKeyActive(device, new Date().toISOString())
      || ![mountPath, node.path].every(targetPath => checkRegisterPath({
        sk: device, targetPath, action: 'write', reservedRoots: deps.reservedRoots,
      }).allow)) throw changed()
    const root = rows.get(KEY_NODE + mountPath) as TreeNode | undefined
    const target = rows.get(KEY_NODE + node.path) as TreeNode | undefined
    if (root?.deviceId !== deviceId || root.path !== mountPath || root.registeredBy !== keyId || root.online === false
      || target?.registeredBy !== keyId || target.path !== node.path || target.kind !== node.kind
      || target.updatedAt !== node.updatedAt || canonicalCatalogJson(target.config) !== canonicalCatalogJson(node.config)) throw changed()
    const active = connection(rows)
    if (previous && (!active || previous.connectedAt !== active.connectedAt
      || (previous.advertisedPaths && !active.advertisedPaths))) throw changed()
    return active
  }
  // Reading a streamed request body can outlive the initial HTTP authorization.
  const before = await authorize()
  const result = await invokeDevice(deps, deviceId, request, { allowUpload: false })
    .finally(() => authorize(before))
  const response = renderResult(result, negotiate(c.req.header('accept')))
  response.headers.set('cache-control', 'no-store')
  return response
}
