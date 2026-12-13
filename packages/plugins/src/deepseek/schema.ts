/**
 * DeepSeek 各 action 的入参/出参 Zod schema 与语义标注。
 *
 * **由 `scripts/migrate` 从 open-connector 的 action 定义生成**,生成后归本仓库所有:
 * 可以直接改(收紧 schema、改 description、修 effect)。改过的 action 请登记进同目录的
 * `handwritten.json`,否则重新生成会覆盖你的修改,等价闸门也会拿上游 schema 判它。
 *
 * `effect` 上游没有这个轴,生成时按 action 名前缀**播种**(读前缀 read、删除前缀
 * destructive、其余 write),保守取值,以人工校正为准。
 */

import { z } from 'zod/v4'
import { createChatCompletionInput, createChatCompletionOutput } from './schema.handwritten'

export const listModelsInput = z.strictObject({}).describe('No input parameters are required for this action.')

export const listModelsOutput = z.strictObject({
  object: z.string().describe('The top-level object type returned by the API.').optional(),
  data: z.array(z.looseObject({
    id: z.string().describe('The model identifier.').optional(),
    object: z.string().describe('The object type returned by the API.').optional(),
    owned_by: z.string().describe('The owner of the model.').optional(),
  }).describe('A DeepSeek model summary.')).describe('The list of available models.').optional(),
})

export const getUserBalanceInput = z.strictObject({}).describe('No input parameters are required for this action.')

export const getUserBalanceOutput = z.strictObject({
  is_available: z.boolean().describe('Whether the account balance information is currently available.').optional(),
  balance_infos: z.array(z.looseObject({
    currency: z.string().describe('The currency code for the balance.').optional(),
    total_balance: z.string().describe('The total available balance.').optional(),
    granted_balance: z.string().describe('The promotional or granted balance.').optional(),
    topped_up_balance: z.string().describe('The manually topped-up balance.').optional(),
  }).describe('A balance entry returned by the DeepSeek balance API.')).describe('The list of balances grouped by currency.').optional(),
})

export const createAnthropicMessageInput = z.strictObject({
  model: z.enum(['deepseek-chat', 'deepseek-reasoner']).describe('The DeepSeek model identifier.'),
  max_tokens: z.int().min(1).describe('The maximum number of tokens to generate.'),
  messages: z.array(z.strictObject({
    role: z.enum(['user', 'assistant']).describe('The role of the message author.').optional(),
    content: z.union([z.string().describe('Plain text content.'), z.array(z.record(z.string(), z.unknown().describe('Any JSON value accepted by the DeepSeek API.')).describe('A JSON object passed through to the DeepSeek API.')).describe('Structured content blocks.')]).describe('Message content as plain text or structured blocks.').optional(),
  })).describe('The ordered conversation history to send to the model.'),
  stop_sequences: z.array(z.string().describe('A stop sequence.')).describe('Sequences that stop generation.').optional(),
  stream: z.boolean().describe('Whether to request a streaming response. This connector only accepts false or omission.').optional(),
  system: z.union([z.string().describe('Plain text content.'), z.array(z.record(z.string(), z.unknown().describe('Any JSON value accepted by the DeepSeek API.')).describe('A JSON object passed through to the DeepSeek API.')).describe('Structured content blocks.')]).describe('Message content as plain text or structured blocks.').optional(),
  temperature: z.number().min(0).max(2).describe('The sampling temperature to use for generation.').optional(),
  thinking: z.looseObject({
    type: z.string().describe('The thinking mode requested by the Anthropic-compatible API.').optional(),
    budget_tokens: z.int().describe('The maximum number of tokens allocated to thinking.').optional(),
  }).describe('Thinking configuration for the Anthropic-compatible request.').optional(),
  tool_choice: z.union([z.enum(['auto', 'any', 'none']).describe('A predefined Anthropic-compatible tool choice mode.'), z.record(z.string(), z.unknown().describe('Any JSON value accepted by the DeepSeek API.')).describe('A JSON object passed through to the DeepSeek API.')]).describe('How the model should choose tools for the request.').optional(),
  tools: z.array(z.record(z.string(), z.unknown().describe('Any JSON value accepted by the DeepSeek API.')).describe('A JSON object passed through to the DeepSeek API.')).describe('The tools available to the model.').optional(),
  top_p: z.number().describe('The nucleus sampling threshold.').optional(),
}).describe('The input payload for the Anthropic-compatible message action.')

export const createAnthropicMessageOutput = z.looseObject({}).describe('The response payload for the Anthropic-compatible message action.')

/** action 名 → 注册用的 OperationSpec(description / effect / schema)。 */
export const deepseekActions = {
  list_models: {
    description: 'List the available DeepSeek models.',
    effect: 'read',
    inputSchema: listModelsInput,
    outputSchema: z.toJSONSchema(listModelsOutput, { io: 'output', unrepresentable: 'any' }),
  },
  get_user_balance: {
    description: 'Get the current DeepSeek account balance.',
    effect: 'read',
    inputSchema: getUserBalanceInput,
    outputSchema: z.toJSONSchema(getUserBalanceOutput, { io: 'output', unrepresentable: 'any' }),
  },
  create_chat_completion: {
    description: 'Create a DeepSeek chat completion via the OpenAI-compatible API.',
    effect: 'write',
    inputSchema: createChatCompletionInput,
    outputSchema: z.toJSONSchema(createChatCompletionOutput, { io: 'output', unrepresentable: 'any' }),
  },
  create_anthropic_message: {
    description: 'Create a DeepSeek message via the Anthropic-compatible API.',
    effect: 'write',
    inputSchema: createAnthropicMessageInput,
    outputSchema: z.toJSONSchema(createAnthropicMessageOutput, { io: 'output', unrepresentable: 'any' }),
  },
} as const
