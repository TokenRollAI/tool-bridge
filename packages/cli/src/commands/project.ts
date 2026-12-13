import { parseResourceUri } from '@tool-bridge/sdk/client'
import { mkdtemp, rm } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { Command } from 'commander'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openProject, type ProjectAccess, projectPath } from '../project/client'
import { projectNetworkCommand } from '../project/network'
import { deviceApiTarget } from '../pairingCredentials'
import { projectNameSchema } from '../project/address'
import { printJson, printLine } from '../output'
import { CliError, type Target } from '../http'
import { uniqueResource } from './discover'
import { withGlobalOpts } from '../args'

/** No user arguments, @file expansion, local repository hooks or default local tools in a remote launch. */
export async function startPi(path: string, target: Target, access: ProjectAccess, check: boolean): Promise<void> {
  const extension = fileURLToPath(new URL('./project-pi.js', import.meta.url))
  if (!existsSync(extension)) throw new CliError('Pi extension missing. Use the built npm CLI with dist/project-pi.js.')
  const cwd = await mkdtemp(join(tmpdir(), 'tb-pi-'))
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, TB_PROJECT_PATH: path, TB_PROJECT_READY_FD: '3' }
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('TB_') && key !== 'TB_PROJECT_PATH' && key !== 'TB_PROJECT_READY_FD') delete env[key]
    }
    if ('review' in access) env.TB_PROJECT_REVIEW = '1'
    const child = spawn('pi', [
      '--no-builtin-tools', '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates',
      '--no-themes', '--no-context-files', '--no-approve', '--no-session', '-e', extension,
      ...(check ? ['--offline', '--mode', 'rpc'] : []),
    ], { cwd, env, stdio: check
      ? ['pipe', 'ignore', 'inherit', 'pipe', 'pipe']
      : ['inherit', 'inherit', 'inherit', 'pipe', 'pipe'] })
    await new Promise<void>((resolve, reject) => {
      let ready = false
      let reason: string | undefined
      const stop = (message: string) => {
        reason ??= message
        child.kill('SIGKILL')
      }
      const timer = setTimeout(() => stop('Pi did not confirm the remote tool binding in time'), 30_000)
      const onInterrupt = () => {
        child.kill('SIGINT')
      }
      process.on('SIGINT', onInterrupt)
      child.once('error', () => {
        reason = 'Cannot start Pi. Install the Pi coding agent and put pi on PATH.'
      })
      child.once('close', (code, signal) => {
        clearTimeout(timer)
        process.off('SIGINT', onInterrupt)
        if (reason || !ready) reject(new CliError(reason ?? 'Pi exited before the remote tools were active'))
        else if (!check && code !== 0) reject(new CliError(`Pi exited with ${signal ?? code}`))
        else resolve()
      })
      const [, , , status, secret] = child.stdio
      if (!status || !secret || !('end' in secret)) return stop('Cannot prepare Pi binding')
      secret.on('error', () => stop('Could not deliver the project binding'))
      status.on('error', () => stop('Pi binding failed'))
      let message = ''
      status.on('data', (chunk: Buffer) => {
        if (ready) return
        message += chunk.toString()
        if (message.length > 32) return stop('Invalid Pi acknowledgement')
        if (!message.includes('\n')) return
        if (message !== 'ready\n') return stop('Pi could not activate remote tools. No local fallback.')
        ready = true
        clearTimeout(timer)
        if (check) child.kill()
      })
      secret.end(JSON.stringify({ ...target, ...access }))
    })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

const projectArgument = 'Project name, context://<name>, device://<device-id>/projects/<name> or device/<device-id>/projects/<name>'

export async function resolveProject(target: Target, input: string) {
  if (input.startsWith('device/')) return projectPath(input)
  const ref = parseResourceUri(input)
  if (ref?.kind === 'device') return projectPath(`device/${ref.name}/${ref.selector ?? ''}`)
  const name = ref?.name ?? input.toLowerCase()
  if ((ref && (ref.kind !== 'context' || ref.selector !== undefined)) || !projectNameSchema.safeParse(name).success) {
    throw new CliError('Expected a project name, context://<name> or a full device project path', 'invalid_argument')
  }
  const hit = await uniqueResource(target, { query: input, kind: 'context', project: true })
  if (hit.kind !== 'context' || !hit.project || !hit.deviceId || hit.name !== name || hit.selector !== undefined
    || hit.path !== `device/${hit.deviceId}/projects/${name}`) {
    throw new CliError('Unexpected project identity. Inspect the full device path.', 'conflict')
  }
  return projectPath(hit.path)
}

export function projectCommand() {
  const group = new Command('project').description('Inspect or open a device project shared through tb share')
  group.addCommand(projectNetworkCommand())
  group.addCommand(withGlobalOpts(new Command('info'))
    .argument('<path>', projectArgument)
    .description('Check your current device grant without opening an agent')
    .action(async (path, opts) => {
      const target = deviceApiTarget(opts)
      const { info } = await openProject(target, await resolveProject(target, path))
      if (opts.json) printJson(info)
      else printLine([
        `Remote: ${info.deviceId} / ${info.name}`,
        `Files: ${info.editable ? 'read and edit' : 'read only'}`,
        `Commands: ${info.commands.join(', ') || 'none'}`,
        `Expires: ${info.expiresAt ?? 'until revoked'}`,
      ].join('\n'))
    }))
  group.addCommand(withGlobalOpts(new Command('open'))
    .description('Launch an isolated Pi session with remote project tools only')
    .argument('<path>', projectArgument)
    .option('--check', 'Check Pi and the remote binding without starting a model turn')
    .action(async (value, opts) => {
      if (!opts.check && (opts.json || !process.stdin.isTTY || !process.stdout.isTTY)) {
        throw new CliError('Interactive Pi needs a terminal. Use --check for an unattended test.')
      }
      const target = deviceApiTarget(opts)
      const path = await resolveProject(target, value)
      const { info } = await openProject(target, path)
      await startPi(path, target, { binding: info.binding }, Boolean(opts.check))
      if (opts.check) {
        if (opts.json) printJson({ ok: true, path, info })
        else printLine(`Pi remote tools ready: ${path}`)
      }
    }))
  return group
}
