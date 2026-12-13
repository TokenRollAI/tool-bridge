// Keep existing model IDs for configured clients and accept the current OpenAI-compatible API.
// The migration regression test removes just the two additions before comparing upstream fingerprints.
import { z } from 'zod/v4'

export const createChatCompletionInput = z.strictObject({
  model: z.enum(['deepseek-flash', 'deepseek-v4-pro', 'deepseek-chat', 'deepseek-reasoner']).describe('The DeepSeek model identifier.'),
  messages: z.array(z.looseObject({
    role: z.enum(['system', 'user', 'assistant', 'tool']).describe('The role of the message author.').optional(),
    content: z.string().describe('The text content of the message.').nullable().optional(),
    name: z.string().describe('The optional participant name for the message.').optional(),
    prefix: z.boolean().describe('Whether the assistant message should be treated as a prefix.').optional(),
    tool_call_id: z.string().describe('The identifier of the tool call that this tool message responds to.').optional(),
    reasoning_content: z.string().describe('Reasoning content provided for assistant context.').optional(),
  }).describe('A message in the OpenAI-compatible chat completion request.')).describe('The ordered conversation history to send to the model.'),
  frequency_penalty: z.number().min(-2).max(2).describe('The frequency penalty to apply to repeated tokens.').optional(),
  logprobs: z.boolean().describe('Whether to include token-level log probability details in the response.').optional(),
  max_tokens: z.int().min(1).describe('The maximum number of tokens to generate.').optional(),
  presence_penalty: z.number().min(-2).max(2).describe('The presence penalty to apply to newly introduced tokens.').optional(),
  response_format: z.strictObject({
    type: z.enum(['text', 'json_object']).describe('The response format type requested from the model.').optional(),
  }).optional(),
  stop: z.union([z.string().describe('A single stop sequence.'), z.array(z.string().describe('A stop sequence.')).describe('A list of stop sequences.')]).describe('One or more sequences that stop generation.').optional(),
  stream: z.boolean().describe('Whether to request a streaming response. This connector only accepts false or omission.').optional(),
  stream_options: z.strictObject({
    include_usage: z.boolean().describe('Whether usage information should be included in stream chunks.').optional(),
  }).describe('Streaming options for the request.').optional(),
  temperature: z.number().min(0).max(2).describe('The sampling temperature to use for generation.').optional(),
  thinking: z.strictObject({
    type: z.enum(['enabled', 'disabled']).describe('Whether reasoning mode should be enabled for the request.').optional(),
  }).optional(),
  tool_choice: z.union([z.enum(['none', 'auto', 'required']).describe('A predefined tool selection strategy for the request.'), z.looseObject({
    type: z.literal('function').describe('The tool choice type. Must be function.').optional(),
    function: z.strictObject({
      name: z.string().describe('The name of the function tool to force.').optional(),
    }).optional(),
  }).describe('A tool choice that forces one specific function tool.')]).describe('The tool selection policy for the chat completion request.').optional(),
  tools: z.array(z.looseObject({
    type: z.literal('function').describe('The tool type. Must be function.').optional(),
    function: z.looseObject({
      name: z.string().describe('The function name exposed to the model.').optional(),
      description: z.string().describe('A human-readable description of the function.').optional(),
      parameters: z.record(z.string(), z.unknown().describe('Any JSON value accepted by the DeepSeek API.')).describe('A JSON object passed through to the DeepSeek API.').optional(),
      strict: z.boolean().describe('Whether the model must follow the declared parameter schema exactly.').optional(),
    }).describe('The function definition for an OpenAI-compatible tool.').optional(),
  }).describe('An OpenAI-compatible tool definition.')).describe('The tools available to the model.').optional(),
  top_logprobs: z.int().min(0).max(20).describe('The number of top token log probabilities to return.').optional(),
  top_p: z.number().min(0).max(1).describe('The nucleus sampling threshold.').optional(),
}).describe('The input payload for the OpenAI-compatible chat completion action.')

export const createChatCompletionOutput = z.looseObject({}).describe('The response payload for the chat completion action.')
