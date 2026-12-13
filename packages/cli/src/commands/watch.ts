import {
  EVENT_MAX_WAIT_MS, type SessionProof, type ToolBridgeClient, ToolBridgeClientError,
} from '@tool-bridge/sdk/client'
import { Command } from 'commander'
import { once } from 'node:events'
import pRetry from 'p-retry'
import { z } from 'zod/v4'
import { CliError, DEFAULT_TIMEOUT_MS, withClient } from '../http'
import { deviceApiTarget } from '../pairingCredentials'
import { readSessionProof } from '../agentSession'
import { queueCodexHint } from '../agent/codex'
import { runPiInbox } from '../agent/piHost'
import { withGlobalOpts } from '../args'

type WatchOptions = Parameters<typeof deviceApiTarget>[0] & {
  codex?: string
  json?: boolean
  once?: boolean
  pi?: boolean
  sessionFile?: string
}

export async function subscribeInbox(
  client: Pick<ToolBridgeClient, 'tasks'>,
  input: { name: string, session?: SessionProof, waitMs: number },
  signal: AbortSignal, single: boolean,
  deliver: (ids: string[], more: boolean) => Promise<void>,
) {
  const seen = new Set<string>()
  let after: string | undefined
  while (!signal.aborted) {
    // Only reads can be retried. A host delivery failure may mean an unseen acknowledgement.
    const snapshot = await pRetry(() => client.tasks.watch({ ...input, after }, { signal }), {
      signal, retries: 4,
      shouldRetry: ({ error }) => error instanceof ToolBridgeClientError
        && (error.kind === 'network' || error.kind === 'timeout' || error.retryable),
    })
    if (signal.aborted) return
    const fresh = snapshot.ids.filter(id => !seen.has(id))
    if (fresh.length || single) await deliver(fresh, snapshot.more)
    if (single) return
    after = snapshot.cursor
    if (!snapshot.more) seen.clear()
    for (const id of snapshot.ids) seen.add(id)
  }
}

async function output(ids: string[], more: boolean, json: boolean, signal: AbortSignal) {
  const lines = json
    ? [JSON.stringify({ type: 'task.pending', ids, more })]
    : [
        ...ids.map(id => 'Pending task · tb task get ' + id),
        ...(more ? ['More tasks in the inbox. Use tb task ls.'] : []),
        ...(!ids.length ? ['No pending tasks.'] : []),
      ]
  if (!process.stdout.write(lines.join('\n') + '\n')) await once(process.stdout, 'drain', { signal })
}

export function watchCommand() {
  return withGlobalOpts(new Command('watch'))
    .description('Subscribe to pending tasks for a registered agent. Never claims work or opens a session.')
    .argument('<name>', 'Registered agent name, e.g. reviewer')
    .option('--once', 'Show the current pending IDs and exit')
    .option('--session-file <file>', 'Include tasks addressed to this active window (or TB_AGENT_SESSION_FILE)')
    .option('--codex <thread-uuid>', 'Queue one hint per batch on this Codex thread. Active threads may use model credits.')
    .option('--pi', 'Open interactive Pi with inbox notices. Does not start a model turn.')
    .addHelpText('after', `
Examples:
  tb agent watch reviewer --json
  tb agent watch reviewer --pi
  tb agent watch reviewer --codex <thread-uuid>`)
    .action(async (name: string, opts: WatchOptions) => {
      if (opts.pi && (opts.codex !== undefined || opts.once || opts.json || !process.stdin.isTTY || !process.stdout.isTTY)) {
        throw new CliError('Use --pi in a terminal without --once, --json or --codex.', 'invalid_argument')
      }
      if (opts.codex !== undefined && !z.uuid().safeParse(opts.codex).success) {
        throw new CliError('Specify an exact Codex thread UUID.', 'invalid_argument')
      }
      const target = deviceApiTarget(opts)
      const file = opts.sessionFile ?? process.env.TB_AGENT_SESSION_FILE
      const session = file === undefined ? undefined : await readSessionProof(target, file)
      if (session && session.name !== name) throw new CliError('This window belongs to another agent.', 'permission_denied')
      const timeout = target.timeoutMs ?? DEFAULT_TIMEOUT_MS
      if (!opts.once && timeout < 1000) throw new CliError('Use --timeout of at least one second for subscriptions.', 'invalid_argument')
      const waitMs = opts.once ? 0 : Math.min(EVENT_MAX_WAIT_MS, Math.floor(timeout * 0.8))
      const stop = new AbortController()
      const cancel = () => stop.abort()
      process.once('SIGINT', cancel)
      process.once('SIGTERM', cancel)
      try {
        await withClient(target, async (client) => {
          const input = { name, session, waitMs }
          if (opts.pi) {
            // Reject a wrong login before opening a new interactive terminal.
            // Read again once the extension is ready so nothing expires during startup.
            await client.tasks.watch({ name, session }, { signal: stop.signal })
            return runPiInbox((signal, notify) => subscribeInbox(client, input, signal, false, async (ids) => {
              if (ids[0]) await notify(ids[0])
            }), stop.signal)
          }
          if (!opts.json && !opts.once) process.stderr.write('Watching the inbox. Press Ctrl+C to stop.\n')
          await subscribeInbox(client, input, stop.signal, !!opts.once, async (ids, more) => {
            if (opts.codex && ids[0]) await queueCodexHint(opts.codex, ids[0], stop.signal)
            await output(ids, more, !!opts.json, stop.signal)
          })
        })
      } catch (error) {
        if (!stop.signal.aborted) throw error
      } finally {
        process.off('SIGINT', cancel)
        process.off('SIGTERM', cancel)
      }
    })
}
