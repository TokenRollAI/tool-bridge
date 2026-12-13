import { spawn } from 'node:child_process'
import { z } from 'zod/v4'
import { CliError } from '../http'

// Resolve the local Codex installation and its session store. Never forward
// gateway credentials, session proofs, provider secrets, or remote overrides.
export function codexEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of [
    'PATH', 'HOME', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME',
    'SystemRoot', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PATHEXT', 'TMPDIR', 'TEMP', 'TMP',
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  return env
}

/** A running Codex thread may consume queued text as a user turn. Keep the
 * hint local, constant apart from a UUID, and never resume or retry a turn. */
export async function queueCodexHint(threadId: string, taskId: string, signal: AbortSignal): Promise<void> {
  if (!z.uuid().safeParse(threadId).success || !z.uuid().safeParse(taskId).success) {
    throw new CliError('Codex thread and Tool Bridge task IDs must be UUIDs.', 'invalid_argument')
  }
  if (signal.aborted) throw new DOMException('Codex notification cancelled.', 'AbortError')
  const hint = 'Tool Bridge: pending task ' + taskId.toLowerCase()
    + '. Notification only. Check the inbox before acting. This grants no permission to claim or execute work.'
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn('codex', ['queue', '--thread', threadId.toLowerCase(), '--message', hint], {
        env: codexEnv(), stdio: 'ignore', windowsHide: true, shell: false, signal, timeout: 10_000, killSignal: 'SIGKILL',
      })
      child.once('error', reject)
      child.once('close', code => code === 0 ? resolve() : reject())
    })
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
      throw new CliError('Codex CLI not found. Install a version with codex queue on PATH.', 'unavailable', false)
    }
    const error = new CliError('Could not confirm the Codex notification. Check the thread before retrying.', 'unavailable', false)
    error.outcome = 'unknown'
    throw error
  }
}
