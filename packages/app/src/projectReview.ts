import {
  matchesTaskReview, type ProjectReview, projectReviewSchema, taskResults, type TaskReviewInput,
} from '@tool-bridge/core/protocol'
import {
  type AgentTaskRecord, type CallContext, check, TBError,
} from '@tool-bridge/core'
import { z } from 'zod/v4'
import type { TbAppDeps } from './deps'
import { deviceCallContextFrom, type DeviceNodeMarker, invokeDevice, relativeDevicePath } from './deviceNodes'
import { registeredProject } from './discovery'

const grant = z.object({ binding: z.uuid(), deviceId: z.string(), name: z.string() })
const summary = projectReviewSchema.omit({ uri: true })
const integerInput = z.object({ type: z.literal('integer') })
const pagedInput = z.object({ properties: z.object({ offset: integerInput, limit: integerInput }) })
const changed = () => new TBError('conflict', 'Project revision or device changed. Request a new review for the current project.')

// An older device may ignore an unknown offset and silently repeat the first page.
function requirePagination(marker: DeviceNodeMarker, command: string) {
  const spec = marker.cmds?.find(cmd => cmd.name === command)
  if (!pagedInput.safeParse(spec?.inputSchema).success) {
    throw new TBError('unavailable', 'This device does not support review pagination. Upgrade and reconnect it.')
  }
}

// Resolve only a real, currently advertised project. Never invoke a plugin,
// federation alias, mailbox fallback or caller-supplied command for a review.
async function projectEndpoint(deps: TbAppDeps, ctx: CallContext, uri: string, registration?: string) {
  const path = uri.replace('device://', 'device/')
  if (!check(ctx, path, 'read').allow || !check(ctx, path, 'call').allow) throw TBError.notFound()
  const { node, marker } = await registeredProject(deps.state, ctx, path)
  if (registration && node.registeredBy !== registration) throw changed()
  const relative = relativeDevicePath(node.path, marker.mountPath)
  const operations = ['info', 'revision', 'list', 'read', 'grep'] as const
  for (const command of operations) {
    const spec = marker.cmds?.find(cmd => cmd.name === command)
    if (!spec || spec.effect !== 'read' || spec.confirm !== false || spec.delivery === 'mailbox') {
      throw new TBError('unavailable', 'This device does not support verified reviews. Upgrade and reconnect it.')
    }
  }
  const call = async (command: typeof operations[number], args: Record<string, unknown>) => {
    // grep's limit predates pagination and remains valid on its own.
    const paged = args.offset !== undefined || (command === 'list' && args.limit !== undefined)
    if (paged) requirePagination(marker, command)
    const result = await invokeDevice(deps, marker.deviceId, {
      path: relative + '/' + command, arguments: args, context: deviceCallContextFrom(ctx),
      expectedRegistration: { keyId: node.registeredBy, mountPath: marker.mountPath },
    }, { allowUpload: false })
    // A device can withdraw a mount or be replaced while an RPC is in flight.
    // Discard late data before returning a file or committing a task transition.
    const current = await registeredProject(deps.state, ctx, path)
    if (current.node.registeredBy !== node.registeredBy) throw changed()
    if (paged) requirePagination(current.marker, command)
    return result
  }
  return { call, deviceKeyId: node.registeredBy }
}

/** Grant bindings belong to individual recipients. Only the project digest is shared. */
export async function verifyProject(
  deps: TbAppDeps, ctx: CallContext, uri: string, previous?: AgentTaskRecord,
) {
  const { call, deviceKeyId } = await projectEndpoint(deps, ctx, uri, previous?.projectDeviceKeyId)
  let binding = previous?.projectBinding
  if (!binding) {
    const info = grant.safeParse(await call('info', {}))
    if (!info.success || uri !== 'device://' + info.data.deviceId + '/projects/' + info.data.name) throw changed()
    binding = info.data.binding
  }
  const current = summary.safeParse(await call('revision', { binding }))
  if (!current.success) throw new TBError('unavailable', 'Invalid project revision response')
  const project: ProjectReview = { uri, ...current.data }
  const expected = previous?.task.project
  if (expected && (project.revision !== expected.revision || project.files !== expected.files
    || project.bytes !== expected.bytes || project.uri !== expected.uri)) throw changed()
  return { project, binding, deviceKeyId }
}

export async function readReview(deps: TbAppDeps, ctx: CallContext, record: AgentTaskRecord, input: TaskReviewInput) {
  const { project } = record.task
  if (!project || !record.projectBinding || !record.projectDeviceKeyId) {
    throw new TBError('invalid_argument', 'Expected a claimed project review')
  }
  if (input.action === 'check') {
    await verifyProject(deps, ctx, project.uri, record)
    return { action: 'check' as const, project }
  }
  const { call } = await projectEndpoint(deps, ctx, project.uri, record.projectDeviceKeyId)
  // The authenticated window proof and task body must never leave the gateway.
  const args: Record<string, unknown> = { binding: record.projectBinding, revision: project.revision }
  if (input.path !== undefined) args.path = input.path
  if (input.action === 'list' || input.action === 'grep') {
    if (input.offset !== undefined) args.offset = input.offset
    if (input.limit !== undefined) args.limit = input.limit
  }
  if (input.action === 'grep') {
    args.pattern = input.pattern
    if (input.literal !== undefined) args.literal = input.literal
    if (input.ignoreCase !== undefined) args.ignoreCase = input.ignoreCase
    if (input.glob !== undefined) args.glob = input.glob
  }
  const result = await call(input.action, args)
  if (!result || typeof result !== 'object' || !('revision' in result) || result.revision !== project.revision) throw changed()
  if ('action' in result) throw new TBError('unavailable', 'Unexpected review action from device')
  const parsed = taskResults.review.safeParse({ ...result, action: input.action })
  if (!parsed.success || !matchesTaskReview(input, parsed.data)) {
    throw new TBError('unavailable', 'Invalid project review response')
  }
  return parsed.data
}
