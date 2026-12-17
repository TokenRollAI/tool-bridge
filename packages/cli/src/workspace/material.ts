import { type HelpCommand, parseResourceUri } from '@tool-bridge/sdk/client'
import { tbErrorCodeSchema } from '@tool-bridge/core/protocol'
import { z } from 'zod/v4'
import type { WorkspaceEntry } from './store'
import { callDirect, CliError, type Target, withClient } from '../http'

const changed = () => new CliError('Workspace resource changed. Verify its binding.', 'conflict')
const blocked = () => new CliError('Only inline material without credentials is available here.', 'permission_denied')
const bearer = /\/~store\/(?:refs|shares|uploads)\/|[?&](?:x-(?:amz|goog)-(?:credential|signature)|signature|sig|access_token|token)=|\bBearer\s+[\w.~-]{14,}|\btbk_[\w-]{22}(?![\w-])/i

// A provider's error message may echo an upstream request or signed URL.
function failure(error: unknown): never {
  const code = tbErrorCodeSchema.safeParse(error instanceof CliError ? error.code : undefined)
  throw new CliError('Cannot load the bound resource. Check its address and access.', code.success ? code.data : 'unavailable')
}

// Context and Skill may return signed download references. Never fetch them
// or turn them into a model-visible string, even inside a JSON payload.
export function safeJson(target: Target, value: unknown, material = false) {
  const text = JSON.stringify(value, (key, item) => {
    if (material && key === '$ref') throw blocked()
    return item
  })
  if (text === undefined || bearer.test(text) || (target.sk && text.includes(target.sk))) throw blocked()
  return text
}

function resource(entry: WorkspaceEntry) {
  const ref = parseResourceUri(entry.uri)
  const { path } = entry
  if (!path || entry.binding || !ref || ref.kind !== entry.kind || ref.name !== path.split('/').at(-1)?.toLowerCase().normalize('NFC')) {
    throw new CliError('Expected a bound workspace resource.', 'invalid_argument')
  }
  return { path, selector: ref.selector }
}

// Never infer a read from the last segment alone. Check the owning node and
// its advertised command before invoking the exact path from the gateway.
function matches(path: string, cmd: HelpCommand) {
  return cmd.name.length > 0 && !cmd.name.includes('/') && cmd.path === '/' + path + '/' + cmd.name
}

const response = z.object({ uri: z.string().optional(), id: z.string().optional(), path: z.string().optional(), content: z.unknown() })

export async function readMaterial(target: Target, entry: WorkspaceEntry): Promise<{ content: string, uri: string }> {
  const { path, selector } = resource(entry)
  if (!selector || (entry.kind !== 'context' && entry.kind !== 'skill')) {
    throw new CliError('Bind an exact context entry, skill or skill file.', 'invalid_argument')
  }
  const context = entry.kind === 'context'
  const help = await withClient(target, client => client.getHelp(path)).catch(failure)
  if (help.node.kind !== (context ? 'context' : 'skillhub') || help.node.path !== path) throw changed()
  const commands = help.cmds.filter(cmd => cmd.name === 'get')
  const get = commands[0]
  // Skillhub declares read scope without an effect. Both built-ins omit confirm.
  if (commands.length !== 1 || !get || !matches(path, get) || get.scope !== 'read' || get.confirm
    || (get.effect !== 'read' && (context || get.effect !== undefined))) {
    throw new CliError('Resource has no suitable read operation.', 'permission_denied')
  }

  const [id, ...parts] = selector.split('/')
  const file = parts.join('/')
  const args = context ? { path: selector } : { id, ...(file && { file }) }
  const result = response.safeParse(await callDirect<unknown>(target, get.path, args).catch(failure))
  if (!result.success) throw changed()
  const data = result.data
  if (context ? data.uri !== `node://${path}/${selector}` : file ? data.path !== file : data.id !== id) throw changed()
  const json = safeJson(target, data.content, true)
  if (!context && typeof data.content !== 'string') throw blocked()
  return { uri: entry.uri, content: typeof data.content === 'string' ? data.content : json }
}

export async function describeTool(target: Target, entry: WorkspaceEntry) {
  const { path, selector } = resource(entry)
  if (entry.kind !== 'tool' || selector?.includes('/')) throw new CliError('Expected a bound tool URI.', 'invalid_argument')
  const help = await withClient(target, client => client.getHelp(path, { schemas: !!selector })).catch(failure)
  if (help.node.path !== path || !['builtin', 'mcp', 'http', 'tool', 'device'].includes(help.node.kind)) throw changed()
  const selected = help.cmds.filter(cmd => !selector || cmd.name === selector)
  if (selector && selected.length !== 1) throw new CliError('Bound tool command not found.', 'not_found')
  const commands = selected.map((cmd) => {
    if (!matches(path, cmd)) throw changed()
    return {
      name: cmd.name, path: cmd.path, description: cmd.h,
      effect: cmd.effect, confirm: cmd.confirm, ...(selector && { inputSchema: cmd.inputSchema }),
    }
  })
  safeJson(target, commands)
  return { uri: entry.uri, commands }
}
