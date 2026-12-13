import { z } from 'zod/v4'

/** The only model inputs are operation identifiers. A preview never mutates the registry. */
export interface NameSuggestionInput {
  allowExternal?: boolean
  deepseekPath?: string
  operations: string[]
}

export interface NameSuggestion {
  name: string
  reason?: 'unavailable' | 'invalid' | 'conflict' | 'timeout' | 'limited'
  source: 'local' | 'deepseek'
}

// Operation names and mount paths are expected to be public identifiers.
// Common token prefixes also fit the identifier grammar, so reject them separately.
const looksLikeKey = /(?:^|[._/-])(?:tbk_|sk-|sk_(?:live|test)_|gh[pousr]_|github_pat_|xox[baprs]-|(?:AKIA|ASIA)[a-z0-9]{16}|eyJ[\w-]+\.eyJ[\w-]+\.)/i
const publicIdentifier = (value: string) => !looksLikeKey.test(value)
const operation = z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/).refine(publicIdentifier)
const mount = z.string().min(1).max(256).regex(/^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/).refine(publicIdentifier)

export const nameSuggestionInputSchema = z.strictObject({
  operations: z.array(operation).min(1).max(16),
  deepseekPath: mount.optional().describe('Local HTBP mount of the DeepSeek tool, only with allowExternal=true'),
  allowExternal: z.boolean().optional().describe('Explicit approval to send the operation names to the selected mount'),
}).refine(({ allowExternal, deepseekPath }) =>
  (allowExternal === true) === (deepseekPath !== undefined), 'External naming requires both approval and a DeepSeek mount')

export const nameSuggestionSchema = z.strictObject({
  name: z.string().min(1).max(48).regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).refine(publicIdentifier),
  source: z.enum(['local', 'deepseek']),
  reason: z.enum(['unavailable', 'invalid', 'conflict', 'timeout', 'limited']).optional(),
})
