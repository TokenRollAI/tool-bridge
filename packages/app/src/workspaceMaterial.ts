import {
  matchesWorkspaceMaterial, parseResourceUri, type WorkspaceDocument, workspaceDocumentSchema,
  type WorkspaceMaterial, workspaceMaterialSchema, workspaceMaterialTarget, type WorkspaceSelection,
} from '@tool-bridge/core/protocol'
import {
  type CallContext, canonicalizePath, check, isContextExpired, isTBError, NodeRegistryStore, sha256Hex, TBError,
} from '@tool-bridge/core'
import type { TbAppDeps, TbHono } from './deps'
import { workspaceBody } from './routes/workspaceTool'
import { contextProviderFor } from './contextNodes'
import { runHandler } from './responses'

function changed() {
  return new TBError('conflict', 'Material source or content changed. Ask the owner to review this version.')
}

// Only storage-backed, bounded inline text. Never trust a URL, plugin or
// device response as evidence of the version presented to the other party.
async function source(deps: TbAppDeps, ctx: CallContext, { path, uri }: WorkspaceSelection) {
  const ref = parseResourceUri(uri)
  if (!ref?.selector || ref.kind !== 'context' || canonicalizePath(path) !== path
    || path.split('/').at(-1)?.normalize('NFC') !== ref.name
    || !check(ctx, path, 'read').allow) throw TBError.notFound()
  const node = await new NodeRegistryStore(deps.state).get(path)
  const config = node.config
  if (node.path !== path || node.kind !== 'context' || config?.kind !== 'context'
    || isContextExpired(node.createdAt, config.ttl, Date.now())) throw TBError.notFound()
  if (config.provider !== 'storage' || !node.registrationId) {
    throw new TBError('unavailable', 'Use a newly registered storage Context for verified material.')
  }
  const sourceId = await sha256Hex(JSON.stringify(['tb.workspace.material.v1', node.registrationId, path, ref.selector]))
  return { node, config, sourceId, selector: ref.selector }
}

async function material(deps: TbAppDeps, ctx: CallContext, target: WorkspaceSelection | WorkspaceMaterial) {
  const { node, config, sourceId, selector } = await source(deps, ctx, target)
  if ('sourceId' in target && target.sourceId !== sourceId) throw changed()
  // The verified path never returns a relay or signed URL, even for callers
  // with ordinary permission to read the full Context.
  const provider = await contextProviderFor(node, config, { ...deps, refThresholdBytes: Math.min(deps.refThresholdBytes ?? 65536, 65536) },
    deps.canonicalOrigin ?? 'https://localhost')
  if (!provider.get) throw TBError.notFound()
  const entry = await provider.get(selector).catch((error: unknown) => {
    if (isTBError(error) && error.code === 'not_found') throw TBError.notFound()
    if (isTBError(error) && error.code === 'conflict') throw changed()
    throw new TBError('unavailable', 'Cannot read verified material')
  })
  const { path, uri } = target
  if (entry.uri !== 'node://' + path + '/' + selector) throw changed()
  const ref = { path, uri, sourceId, version: entry.version }
  if ('sourceId' in target && !matchesWorkspaceMaterial(target, ref)) throw changed()
  const result = workspaceDocumentSchema.safeParse({ ...ref, contentType: entry.contentType, content: entry.content })
  if (!result.success || new TextEncoder().encode(result.data.content).length > 65536 || result.data.content.includes('\0')) {
    throw new TBError('unavailable', 'Expected an inline plain text or Markdown entry up to 64 KiB.')
  }
  return result.data satisfies WorkspaceDocument
}

/** Check access to a reference without dereferencing its current contents. */
export async function verifyMaterialSource(deps: TbAppDeps, ctx: CallContext, ref: WorkspaceMaterial) {
  if ((await source(deps, ctx, ref)).sourceId !== ref.sourceId) throw changed()
}

export async function verifyTaskMaterials(deps: TbAppDeps, ctx: CallContext, refs: WorkspaceMaterial[]) {
  // Bounded fan-out, and no additional reads on a failed batch.
  for (let offset = 0; offset < refs.length; offset += 4) {
    await Promise.all(refs.slice(offset, offset + 4).map(async (ref) => {
      await material(deps, ctx, ref)
      await verifyMaterialSource(deps, ctx, ref)
    }))
  }
}

export function registerWorkspaceMaterials(app: TbHono, deps: TbAppDeps) {
  for (const action of ['resolve', 'open'] as const) {
    app.post('/~workspace/materials/' + action, c => runHandler(async () => {
      const schema = action === 'open' ? workspaceMaterialSchema : workspaceMaterialTarget
      const input = schema.safeParse(await workspaceBody(c, deps))
      if (!input.success) throw new TBError('invalid_argument', 'Invalid workspace material')
      const actor = c.get('ctx')
      const doc = await material(deps, actor, input.data)
      const current = await c.get('authenticate')()
      if (!current || current.keyId !== actor.keyId || current.owner !== actor.owner) throw TBError.unauthenticated()
      if ((await source(deps, current, doc)).sourceId !== doc.sourceId) throw changed()
      const { uri, path, sourceId, version } = doc
      return c.json(action === 'open' ? doc : { uri, path, sourceId, version })
    }))
  }
}
