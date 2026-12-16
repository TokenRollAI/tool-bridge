import { addAbortSignal, type Readable } from 'node:stream'
import { z } from 'zod/v4'
import { CliError } from '../cliError'

export const activityState = z.enum(['running', 'waiting', 'idle', 'ended'])
type State = z.infer<typeof activityState>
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

// Only project the two fields needed by the store. Never surface parser errors:
// JSON diagnostics can contain snippets of prompts, credentials or tool inputs.
export async function readActivity(input: Readable): Promise<{ session: string, state: State }> {
  try {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of addAbortSignal(AbortSignal.timeout(3000), input)) {
      size += Buffer.byteLength(chunk)
      if (size > 64 * 1024) throw new Error()
      chunks.push(Buffer.from(chunk))
    }
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
    if (Object.hasOwn(data, 'hook_event_name')) {
      const event = hook.parse(data)
      const state = hookState(event)
      if (state) return { session: event.session_id, state }
    } else {
      const event = generic.parse(data)
      return { session: event.session ?? event.session_id!, state: event.state }
    }
  } catch {
    // Use the same fixed diagnostic for malformed, oversized and interrupted input.
  }
  throw new CliError('Expected one supported hook or {session,state} JSON on stdin (64 KiB, 3s maximum).', 'invalid_argument')
}
