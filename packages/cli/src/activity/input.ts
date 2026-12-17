import { addAbortSignal, type Readable } from 'node:stream'
import { z } from 'zod/v4'
import { activityState, type HistoryDetails, historyDetails, historyKind, safeCue } from './historyTypes'
import { CliError } from '../cliError'

export { activityState }
type State = z.infer<typeof activityState>
export type Capture = Pick<HistoryDetails, 'source' | 'project'> & { announce?: boolean, context?: boolean }
interface Observation {
  agyReply?: { decision?: 'stop' }
  details?: HistoryDetails
  session: string
  startDir?: string | null
  state: State
}
const identifier = z.string().min(1).max(512).regex(/^[^\p{Cc}\p{Cs}]+$/u).refine(s => !!s.trim())
const hook = z.object({
  session_id: identifier,
  hook_event_name: z.string(),
  notification_type: z.string().optional(),
})
const generic = z.object({
  session: identifier.optional(),
  session_id: identifier.optional(),
  state: activityState,
}).refine(value => !!value.session !== !!value.session_id)

const agyHook = z.object({
  conversationId: identifier,
  hookEventName: z.enum(['SessionStart', 'PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop']),
  toolCall: z.object({ name: z.string() }).optional(),
  error: z.string().optional(),
  fullyIdle: z.boolean().optional(),
  invocationNum: z.int().nonnegative().optional(),
  lastUserInput: z.string().optional(),
  // Reject mixed envelopes instead of letting a second format supply identity or state.
  hook_event_name: z.never().optional(),
  session_id: z.never().optional(),
  session: z.never().optional(),
  state: z.never().optional(),
})

function hookState(event: z.infer<typeof hook>): State | undefined {
  switch (event.hook_event_name) {
    case 'UserPromptSubmit':
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return 'running'
    case 'PermissionRequest':
      return 'waiting'
    case 'Notification':
      if (event.notification_type === 'permission_prompt') return 'waiting'
      if (event.notification_type === 'idle_prompt') return 'idle'
      return
    case 'SessionStart':
    case 'Stop':
    case 'Interrupt':
      return 'idle'
    case 'SessionEnd':
      return 'ended'
  }
}

export function workspaceLabel(value: string) {
  if (!identifier.safeParse(value).success) {
    throw new CliError('Use a non-empty workspace label of up to 512 characters.', 'invalid_argument')
  }
  return value
}

function preview(value: unknown) {
  if (typeof value !== 'string' || !safeCue(value)) return
  const plain = value.replace(/\s+/gu, ' ').trim()
  const short = plain.length <= 320 ? plain : plain.slice(0, 319).replace(/[\uD800-\uDBFF]$/, '') + '…'
  return historyDetails.shape.excerpt.safeParse(short).data
}

function agyObservation(raw: unknown, capture: Capture): Observation {
  const event = agyHook.parse(raw)
  const name = event.hookEventName
  const kind = name === 'PostToolUse' && event.error ? 'PostToolUseFailure' : name
  const details: HistoryDetails = { source: 'agy', project: capture.project, kind }
  if (name === 'PreToolUse' || name === 'PostToolUse') {
    if (!event.toolCall) throw new Error()
    details.tool = historyDetails.shape.tool.safeParse(event.toolCall.name).data
  }
  // Subsequent model invocations in this turn repeat the same user prompt.
  if (capture.context && name === 'PreInvocation' && event.invocationNum === 0) {
    details.excerpt = preview(event.lastUserInput)
  }
  const idle = name === 'SessionStart' || (name === 'Stop' && event.fullyIdle !== false)
  return {
    session: event.conversationId, state: idle ? 'idle' : 'running', details,
    // Stop requires a decision. Never request another turn or change a tool result.
    agyReply: name === 'Stop' ? { decision: 'stop' } : {},
  }
}

// No tool argument paths are ever opened. Only the last component of a
// structured file argument is eligible, never a shell string or tool output.
function details(raw: unknown, kind: HistoryDetails['kind'], capture: Capture): HistoryDetails {
  const row = z.object({
    tool_name: z.unknown(), tool_input: z.unknown(), prompt: z.unknown(),
    last_assistant_message: z.unknown(), note: z.unknown(),
  }).partial().parse(raw)
  const result: HistoryDetails = { source: capture.source, project: capture.project, kind }
  if (['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest'].includes(kind)) {
    result.tool = historyDetails.shape.tool.safeParse(row.tool_name).data
    if (capture.context) {
      const path = z.object({ file_path: z.string() }).safeParse(row.tool_input).data?.file_path
      const name = path && safeCue(path) ? path.split(/[/\\]/).at(-1) : undefined
      if (name && !name.startsWith('.')) result.file = historyDetails.shape.file.safeParse(name).data
    }
  }
  if (capture.context) {
    if (kind === 'UserPromptSubmit') result.excerpt = preview(row.prompt)
    if (kind === 'Stop') result.excerpt = preview(row.last_assistant_message)
    if (kind === 'State') result.excerpt = preview(row.note)
  }
  return historyDetails.parse(result)
}

// Never surface parser errors: JSON diagnostics can include private data.
export async function readActivity(input: Readable, capture?: Capture): Promise<Observation> {
  try {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of addAbortSignal(AbortSignal.timeout(3000), input)) {
      size += Buffer.byteLength(chunk)
      if (size > 64 * 1024) throw new Error()
      chunks.push(Buffer.from(chunk))
    }
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
    // Only the startup handler may inspect a workspace. Never include cwd
    // in the projection written to activity storage.
    const start = capture?.announce && (data?.hookEventName === 'SessionStart' || data?.hook_event_name === 'SessionStart')
      && Object.hasOwn(data, 'cwd')
      ? { startDir: typeof data.cwd === 'string' ? data.cwd : null }
      : {}
    if (Object.hasOwn(data, 'hookEventName')) {
      if (capture?.source === 'agy') return { ...agyObservation(data, capture), ...start }
    } else if (Object.hasOwn(data, 'hook_event_name')) {
      if (capture?.source === 'agy') throw new Error()
      const event = hook.parse(data)
      const state = hookState(event)
      if (state) return {
        session: event.session_id, state, ...start,
        ...(capture && { details: details(data, historyKind.parse(event.hook_event_name), capture) }),
      }
    } else {
      const event = generic.parse(data)
      return {
        session: event.session ?? event.session_id!, state: event.state,
        ...(capture && { details: details(data, 'State', capture) }),
      }
    }
  } catch {
    // Use the same fixed diagnostic for malformed, oversized and interrupted input.
  }
  throw new CliError('Expected one supported hook or {session,state} JSON on stdin (64 KiB, 3s maximum).', 'invalid_argument')
}
