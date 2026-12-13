import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { z } from 'zod/v4'
import { CliError } from '../http'

const taskId = z.uuid()

export async function runPiInbox(
  subscribe: (signal: AbortSignal, notify: (taskId: string) => Promise<void>) => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return
  const extension = fileURLToPath(new URL('./agent-pi.js', import.meta.url))
  if (!existsSync(extension)) throw new CliError('Pi inbox extension missing. Use the npm CLI with dist/agent-pi.js.')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(TB_|TOOL_BRIDGE_)/i.test(key)))
  const child = spawn('pi', ['-e', extension], { env, stdio: ['inherit', 'inherit', 'inherit', 'ipc'] })
  const controller = new AbortController()
  const notify = (id: string) => new Promise<void>((resolve, reject) => {
    if (!taskId.safeParse(id).success) return reject(new CliError('Invalid task ID'))
    if (controller.signal.aborted) return resolve()
    child.send(id, err => err ? reject(new CliError('Cannot deliver the Pi inbox notice')) : resolve())
  })
  await new Promise<void>((resolve, reject) => {
    let ready = false
    let failure: unknown
    let force: NodeJS.Timeout | undefined
    const stop = (error?: unknown) => {
      if (controller.signal.aborted) return
      failure ??= error
      controller.abort()
      child.kill('SIGTERM')
      force = setTimeout(() => child.kill('SIGKILL'), 2000)
    }
    // A failed inbox must not terminate an unrelated edit, command or model
    // turn. Keep the cause in this process until the user exits Pi.
    const lost = (error?: unknown) => {
      if (controller.signal.aborted || failure) return
      failure = error ?? new CliError('Pi inbox subscription ended')
      if (child.connected) child.send('tool-bridge-inbox-stopped', () => {})
    }
    const cancel = () => stop()
    const startup = setTimeout(() => stop(new CliError('Pi did not activate the inbox extension')), 30_000)
    signal.addEventListener('abort', cancel, { once: true })
    child.once('error', () => {
      if (ready) lost(new CliError('Pi inbox connection closed'))
      else stop(new CliError('Cannot start Pi. Install the Pi coding agent and put pi on PATH.'))
    })
    child.on('message', (message) => {
      if (ready || controller.signal.aborted || message !== 'tool-bridge-inbox-ready') return
      ready = true
      clearTimeout(startup)
      void Promise.resolve().then(() => subscribe(controller.signal, notify)).then(lost, lost)
    })
    child.once('close', (code) => {
      clearTimeout(startup)
      clearTimeout(force)
      signal.removeEventListener('abort', cancel)
      if (!controller.signal.aborted && (!ready || code !== 0)) failure ??= new CliError('Pi inbox closed unexpectedly')
      controller.abort()
      if (failure) reject(failure)
      else resolve()
    })
  })
}
