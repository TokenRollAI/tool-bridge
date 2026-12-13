import { expect, it } from 'vitest'
import { z } from 'zod/v4'
import { normalize } from '../../scripts/migrate/normalizeSchema.mjs'
import { deepseekActions } from '../../src/deepseek/schema'
import baseline from '../../migration-fingerprints.json'

async function hash(schema: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(normalize(schema)))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('')
}

it('keeps the migrated DeepSeek schema intact except for two new chat model IDs', async () => {
  const original = baseline.providers.deepseek.actions.create_chat_completion
  const chat = deepseekActions.create_chat_completion
  const schema = z.toJSONSchema(chat.inputSchema, { io: 'input', unrepresentable: 'any' })
  const model = schema.properties?.model as { enum: string[] }
  expect(model.enum).toEqual(['deepseek-flash', 'deepseek-v4-pro', 'deepseek-chat', 'deepseek-reasoner'])
  model.enum = model.enum.slice(2)
  expect(await hash(schema)).toBe(original.inputSchema)
  expect(await hash(chat.outputSchema)).toBe(original.outputSchema)
})
