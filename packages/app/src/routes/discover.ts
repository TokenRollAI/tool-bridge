import { discoverInputSchema, discoverResultSchema } from '@tool-bridge/core/protocol'
import { TBError } from '@tool-bridge/core'
import type { TbHono } from '../deps'
import { mailboxJsonObject } from './deviceMailbox'
import { discoverResources } from '../discovery'
import { runHandler } from '../responses'

export function registerDiscovery(app: TbHono): void {
  app.post('/~discover', c => runHandler(async () => {
    c.header('Cache-Control', 'no-store')
    const parsed = discoverInputSchema.safeParse(await mailboxJsonObject(c, { maxBytes: 8192 }))
    if (!parsed.success) throw new TBError('invalid_argument', 'Invalid resource query')
    const result = await discoverResources(c.get('store'), c.get('ctx'), parsed.data)
    return c.json(discoverResultSchema.parse(result))
  }))
}
