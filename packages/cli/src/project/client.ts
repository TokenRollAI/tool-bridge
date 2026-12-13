import { type ProjectReview, type TaskReviewInput } from '@tool-bridge/sdk/client'
import { agentInputs } from '@tool-bridge/core/protocol'
import { createReadStream } from 'node:fs'
import { z } from 'zod/v4'
import { type GrepOptions, type ListOptions, type ProjectEdit, projectResults, projectRevisionSchema } from './contract'
import { deviceNameSchema, projectNameSchema, projectOrigin } from './address'
import { callDirect, CliError, type Target, withClient } from '../http'

export function projectPath(input: string): string {
  const [kind, device, marker, project, ...tail] = input.replace(/^device:\/\//, 'device/').split('/')
  if (tail.length || kind !== 'device' || marker !== 'projects'
    || !deviceNameSchema.safeParse(device).success || !projectNameSchema.safeParse(project).success) {
    throw new CliError('Expected device/<device-id>/projects/<name>', 'invalid_argument')
  }
  return `device/${device}/projects/${project}`
}

export async function openProject(target: Target, input: string, expectedBinding?: string) {
  const path = projectPath(input)
  if (!target.sk || !target.baseUrl) throw new CliError('Missing gateway or key. Run tb login first.')
  const gateway = { ...target, baseUrl: projectOrigin(target.baseUrl) }
  async function invoke<K extends keyof typeof projectResults>(
    command: K, args: Record<string, unknown>,
  ): Promise<z.infer<(typeof projectResults)[K]>> {
    const raw = await callDirect<unknown>(gateway, path + '/' + command, args)
    const parsed = projectResults[command].safeParse(raw)
    if (!parsed.success) throw new CliError('Invalid response from the remote project', 'internal')
    return parsed.data as z.infer<(typeof projectResults)[K]>
  }

  const info = await invoke('info', {})
  const { binding } = info
  if (`device/${info.deviceId}/projects/${info.name}` !== path || (expectedBinding && expectedBinding !== binding)) {
    throw new CliError('Project identity changed. Inspect the target before reopening.', 'conflict')
  }
  return {
    info,
    list: (path: string) => invoke('list', { binding, path }),
    read: (path: string) => invoke('read', { binding, path }),
    grep: (pattern: string, path: string, options: GrepOptions) =>
      invoke('grep', { ...options, binding, pattern, path }),
    edit: (path: string, version: string, edits: ProjectEdit[]) =>
      invoke('edit', { binding, path, version, edits }),
    run: (command: string) => invoke('run', { binding, command }),
  }
}

const reviewAccess = z.strictObject({ id: z.uuid(), session: agentInputs.heartbeat, revision: projectRevisionSchema })
export type ProjectAccess = { binding: string } | { review: z.infer<typeof reviewAccess> }
type DirectClient = Awaited<ReturnType<typeof openProject>>
export type ProjectClient = Omit<DirectClient, 'info' | 'list'> & {
  info: Omit<DirectClient['info'], 'binding'>
  list: (path: string, options?: ListOptions) => ReturnType<DirectClient['list']>
  review?: ProjectReview
}

export async function reviewRequest<T extends TaskReviewInput>(target: Target, input: T) {
  const result = await withClient(target, client => client.tasks.review(input))
  const text = JSON.stringify(result)
  if (text.includes(input.session.token) || (target.sk && text.includes(target.sk))) {
    throw new CliError('Refusing to display a response containing a credential.', 'unavailable')
  }
  return result
}

// Never downgrade a task to direct device access. The claimant, grant and
// revision are checked by the gateway on every operation, even after launch.
export async function openTaskProject(
  target: Target, input: Pick<TaskReviewInput, 'id' | 'session'>,
  expected?: { path: string, revision: string },
): Promise<ProjectClient> {
  const { id, session } = input
  const { project } = await reviewRequest(target, { action: 'check', id, session })
  const path = projectPath(project.uri)
  const { revision } = project
  if (expected && (path !== projectPath(expected.path) || revision !== expected.revision)) {
    throw new CliError('Project changed during launch. Check the task again.', 'conflict')
  }
  const [, deviceId, , name] = path.split('/')
  function checked<T extends { revision: string }>(result: T) {
    if (result.revision !== revision) throw new CliError('Project revision changed.', 'conflict')
    return result
  }
  const denied = async (): Promise<never> => {
    throw new CliError('Project reviews are read-only.', 'permission_denied')
  }
  return {
    info: { name: name!, deviceId: deviceId!, editable: false, commands: [] },
    review: project,
    list: (path, options) => reviewRequest(target, { ...options, id, session, action: 'list', path }).then(checked),
    read: path => reviewRequest(target, { id, session, action: 'read', path }).then(checked),
    grep: (pattern, path, options) => reviewRequest(target, { ...options, id, session, action: 'grep', pattern, path }).then(checked),
    edit: denied,
    run: denied,
  }
}

// Only the isolated host launched by tb gets this one-shot descriptor. Never re-read a shared CLI profile.
export async function openProjectFromEnv(): Promise<ProjectClient> {
  const path = process.env.TB_PROJECT_PATH
  if (!path || process.env.TB_PROJECT_READY_FD !== '3') throw new Error('Use tb project open to start this extension')
  const input = createReadStream('', { fd: 4, autoClose: true, encoding: 'utf8' })
  let raw = ''
  for await (const chunk of input) {
    raw += chunk
    if (raw.length > 16384) throw new Error('Invalid project credentials')
  }
  const credentials = z.strictObject({
    baseUrl: z.string(), sk: z.string().min(1), timeoutMs: z.number().positive().optional(),
  })
  const descriptor = z.union([
    credentials.extend({ binding: z.uuid() }), credentials.extend({ review: reviewAccess }),
  ]).safeParse(JSON.parse(raw))
  if (!descriptor.success) throw new Error('Invalid project credentials')
  const { baseUrl, sk, timeoutMs } = descriptor.data
  const target = { baseUrl: projectOrigin(baseUrl), sk, timeoutMs }
  return 'review' in descriptor.data
    ? openTaskProject(target, descriptor.data.review, { path, revision: descriptor.data.review.revision })
    : openProject(target, path, descriptor.data.binding)
}
