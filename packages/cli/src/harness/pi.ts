// A workspace or project named "announce" is still a normal recorder.
function announcementOnly(args: string[]) {
  return args.at(-4) === 'activity' && args.at(-3) === 'announce' && args.at(-2) === '--source'
}

/** Standalone Pi module. Keep the installed text stable across CLI builds. */
export function piExtension(command: string, args: string[]): string {
  return String.raw`// Tool Bridge activity for Pi
import { spawn } from 'node:child_process'

export default function activity(pi) {
  const command = ${JSON.stringify(command)}
  const args = ${JSON.stringify(args)}
  const announceOnly = ${announcementOnly(args)}
  const announce = announceOnly || args.includes('--announce')
  const env = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }
  if (args.includes('--herdr')) env.HC_TERMINAL_ID = process.env.HC_TERMINAL_ID

  let warned = false
  function warn() {
    if (warned) return
    warned = true
    process.stderr.write('Tool Bridge missed a local activity event. Check the CLI and activity storage.\n')
  }

  function write({ row, recipient }) {
    return new Promise(resolve => {
      const child = spawn(command, args, {
        env, stdio: ['pipe', recipient ? 'pipe' : 'ignore', 'ignore'], timeout: 2500, killSignal: 'SIGKILL',
      })
      let output = ''
      child.stdout?.setEncoding('utf8').on('data', chunk => {
        if (output.length <= 16384) output += chunk
      }).on('error', warn)
      child.on('error', warn)
      child.stdin.on('error', warn)
      child.once('close', (code, signal) => {
        if (code !== 0) warn()
        // Bound shutdown time if the recorder hangs. A normal nonzero
        // exit only affects this event, so later snapshots can recover.
        if (signal === 'SIGKILL') queue.length = 0
        resolve(code === 0 && output.length <= 16384 ? output.trim() : '')
      })
      child.stdin.end(row)
    })
  }

  const queue = []
  let draining
  async function drain() {
    while (queue.length) {
      try {
        const job = queue.shift()
        const output = await write(job)
        if (output && job.recipient === session) {
          const { message } = JSON.parse(output)
          if (typeof message === 'string' && message.trim()) {
            await pi.sendMessage({ customType: 'tb-workspace', content: message, display: false },
              { triggerTurn: false, deliverAs: 'nextTurn' })
          }
        }
      } catch {
        warn()
      }
    }
    draining = undefined
  }

  let session
  let waiting = false
  let reply
  function record(data, recipient) {
    if (queue.length >= 64) {
      warn()
      queue.pop() // Always leave room for the latest state, especially SessionEnd.
    }
    queue.push({ row: JSON.stringify({ session_id: session, ...data }), recipient })
    draining ??= drain()
  }
  function hook(hook_event_name, fields) {
    record({ hook_event_name, ...fields })
    if (waiting) record({ state: 'waiting' })
  }

  function on(name, handler) {
    pi.on(name, (event, ctx) => {
      try {
        const id = ctx.sessionManager.getSessionId()
        if (id && (name === 'session_start' || id === session)) return handler(event, ctx, id)
      } catch {
        warn()
      }
    })
  }

  function close(reason) {
    waiting = false
    reply = undefined
    if (!announceOnly && reason !== 'reload') hook('SessionEnd')
    session = undefined
    return draining
  }
  on('session_start', (_, ctx, id) => {
    if (session === id) return
    if (session) close('new')
    session = id
    if (announce) {
      record({ hook_event_name: 'SessionStart', cwd: ctx.cwd }, id)
      return draining
    }
    hook('SessionStart')
  })
  on('session_shutdown', event => close(event.reason))
  if (announceOnly) return

  // Pi coalesces nested dialogs into one waiting span. Hooks also write a
  // snapshot, so restore waiting after tool and settlement observations.
  on('ui_prompt_start', () => {
    if (!waiting) record({ state: 'waiting' })
    waiting = true
  })
  on('ui_prompt_end', (_, ctx) => {
    if (!waiting) return
    waiting = false
    record({ state: ctx.isIdle() ? 'idle' : 'running' })
  })
  on('agent_start', () => {
    reply = undefined
    if (!waiting) record({ state: 'running' })
  })
  // agent_end may be followed by automatic retries.
  on('agent_settled', event => {
    if (event.aborted) hook('Interrupt')
    else hook('Stop', { last_assistant_message: reply })
    reply = undefined
  })
  function tool(kind, name) {
    hook(kind, { tool_name: typeof name === 'string' && /^[a-zA-Z0-9_.:-]{1,96}$/.test(name) ? name : undefined })
  }
  on('tool_execution_start', event => tool('PreToolUse', event.toolName))
  on('tool_execution_end', event => tool(event.isError ? 'PostToolUseFailure' : 'PostToolUse', event.toolName))

  if (args.includes('--context')) {
    // Let record screen the entire field. Omit oversized text instead of
    // truncating before screening or losing the lifecycle event at 64 KiB.
    function text(value) {
      if (typeof value === 'string' && value.length <= 60000 && Buffer.byteLength(JSON.stringify(value)) <= 60000) return value
    }
    on('before_agent_start', event => {
      if (event.messageType === 'user') hook('UserPromptSubmit', { prompt: text(event.prompt) })
    })
    on('message_end', ({ message }) => {
      if (message.role === 'assistant') {
        reply = text(message.content.filter(part => part.type === 'text').map(part => part.text).join('\n'))
      }
    })
  }
}
`
}
