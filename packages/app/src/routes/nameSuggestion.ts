import { nameSuggestionInputSchema, nameSuggestionSchema } from '@tool-bridge/core/protocol'
import { TBError } from '@tool-bridge/core'
import type { TbAppDeps, TbHono } from '../deps'
import { suggestResourceName } from '../nameSuggestion'
import { resolveStoreRequestOrigin } from '../store'
import { mailboxJsonObject } from './deviceMailbox'
import { runHandler } from '../responses'

export function registerNameSuggestion(app: TbHono, deps: TbAppDeps): void {
  app.post('/~assistant/name', c => runHandler(async () => {
    c.header('Cache-Control', 'no-store')
    const parsed = nameSuggestionInputSchema.safeParse(await mailboxJsonObject(c, { maxBytes: 4096 }))
    if (!parsed.success || new URL(c.req.url).search) throw new TBError('invalid_argument', 'Expected operation names and optional explicit approval')
    const bearer = c.req.header('authorization')?.replace(/^Bearer /, '').trim()
    if (bearer && [...parsed.data.operations, ...(parsed.data.deepseekPath?.split('/') ?? [])].includes(bearer)) {
      throw new TBError('invalid_argument', 'Credentials are not resource identifiers')
    }
    if (parsed.data.allowExternal) {
      const origin = new URL(resolveStoreRequestOrigin(c.req.url, deps.canonicalOrigin))
      if (origin.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) {
        throw new TBError('permission_denied', 'External naming requires an HTTPS gateway')
      }
    }
    return c.json(nameSuggestionSchema.parse(await suggestResourceName(deps, c.get('ctx'), parsed.data, c.req.raw.signal)))
  }))
}
