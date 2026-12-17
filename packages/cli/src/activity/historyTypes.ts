import { isSensitiveWorkspaceText } from '@tool-bridge/core/workspace-text'
import { z } from 'zod/v4'

export const activityState = z.enum(['running', 'waiting', 'idle', 'ended'])
export const historySource = z.enum(['codex', 'claude', 'agy', 'pi', 'generic'])
export const historyAlias = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/).refine(s => !isSensitiveWorkspaceText(s))
export const historyKind = z.enum([
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest',
  'Notification', 'Stop', 'Interrupt', 'SessionEnd', 'State', 'PreInvocation',
])
// Reject the entire field on a match, including when a suspect substring is
// outside the preview. Screening cannot make private text safe for publication.
export function safeCue(text: string) {
  return !isSensitiveWorkspaceText(text)
    && !/(?:-----BEGIN |:\/\/|[\w+.-]@[\w.-]{1,253}\.|[\w-]{40,}|(?:cookie|passwd|private[_-]?key)\s*[:=])/i.test(text)
}
export const historyDetails = z.strictObject({
  source: historySource,
  project: historyAlias.optional(),
  kind: historyKind,
  tool: z.string().regex(/^[a-zA-Z0-9_.:-]{1,96}$/).refine(safeCue).optional(),
  excerpt: z.string().min(1).max(320).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u).refine(safeCue).optional(),
  file: z.string().min(1).max(128).regex(/^[^/\\\p{C}\p{Zl}\p{Zp}]+$/u).refine(safeCue).optional(),
})
export const historyEvent = historyDetails.extend({
  session: z.string().regex(/^[a-f0-9]{64}$/),
  terminal: z.string().regex(/^t[a-z0-9]{1,12}$/).optional(),
  state: activityState,
  updatedAt: z.iso.datetime(),
})
export type HistoryDetails = z.infer<typeof historyDetails>
export type HistoryEvent = z.infer<typeof historyEvent>

export interface ActivityHistory {
  events: HistoryEvent[] // newest received first, including ties
  truncated: boolean
}
