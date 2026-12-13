import { createReadStream } from 'node:fs'
import { z } from 'zod/v4'
import { type GrepOptions, type ProjectEdit, projectResults } from './contract'
import { deviceNameSchema, projectNameSchema, projectOrigin } from './address'
import { callDirect, CliError, type Target } from '../http'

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

export type ProjectClient = Awaited<ReturnType<typeof openProject>>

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
  const { binding, ...target } = z.strictObject({
    baseUrl: z.string(), sk: z.string().min(1), binding: z.uuid(), timeoutMs: z.number().positive().optional(),
  }).parse(JSON.parse(raw))
  return openProject(target, path, binding)
}
