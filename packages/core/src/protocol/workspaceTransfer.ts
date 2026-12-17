import { z } from 'zod/v4'
import { formatResourceUri, parseResourceUri } from './discoverWire'
import { isSensitiveWorkspaceText } from './workspaceText'

export interface WorkspaceSelection {
  path: string
  uri: string
}

export interface WorkspaceToolInfo extends WorkspaceSelection {
  command: string
  effect: 'read'
  inputSchema: Record<string, unknown>
  provider: 'http' | 'device'
  sourceId: string
}

export interface WorkspaceToolCall extends WorkspaceSelection {
  arguments: Record<string, unknown>
  sourceId: string
}

export interface WorkspaceToolOutput extends WorkspaceSelection {
  content: unknown
  sourceId: string
}

export interface WorkspaceMaterial extends WorkspaceSelection {
  sourceId: string
  version: string
}

export interface WorkspaceDocument extends WorkspaceMaterial {
  content: string
  contentType: string
}

const text = z.string().min(1).max(512).refine(value =>
  value.trim() === value && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value) && !isSensitiveWorkspaceText(value))
const path = text.refine(value => value === value.toLowerCase() && !/[\\?#]/.test(value)
  && value.split('/').every(part => !!part && part !== '.' && part !== '..' && !part.startsWith('~')))
const sourceId = z.string().regex(/^[0-9a-f]{64}$/)
function uri(kind: 'tool' | 'context') {
  return text.refine((value) => {
    try {
      const ref = parseResourceUri(value)
      return ref?.kind === kind && !!ref.selector && (kind !== 'tool' || !ref.selector.includes('/'))
        && formatResourceUri(kind, ref.name, ref.selector) === value
        && !isSensitiveWorkspaceText(decodeURIComponent(value))
    } catch {
      return false
    }
  }, 'Expected an exact canonical resource URI')
}

const tool = z.strictObject({ uri: uri('tool'), path })
const target = tool.extend({ sourceId })
const args = z.record(z.string(), z.unknown()).refine(value => !Object.keys(value).some(name => name.startsWith('~')))
export const workspaceToolInputs = {
  resolve: tool,
  call: target.extend({ arguments: args }),
}
export const workspaceToolResults = {
  resolve: target.extend({
    effect: z.literal('read'), provider: z.enum(['http', 'device']), command: text, inputSchema: z.record(z.string(), z.unknown()),
  }),
  call: target.extend({ content: z.unknown().refine(value => value !== undefined) }),
}

export const workspaceMaterialTarget = z.strictObject({ uri: uri('context'), path })
export const workspaceMaterialSchema = workspaceMaterialTarget.extend({
  sourceId, version: text.refine(value => value.length <= 128),
})
export const workspaceDocumentSchema = workspaceMaterialSchema.extend({
  contentType: z.string().max(128).regex(/^text\/(plain|markdown)(?:;\s*charset=utf-8)?$/i),
  content: z.string().max(64 * 1024),
})

export function matchesWorkspaceSelection(expected: WorkspaceSelection, actual: WorkspaceSelection) {
  return expected.uri === actual.uri && expected.path === actual.path
}

export function matchesWorkspaceMaterial(expected: WorkspaceMaterial, actual: WorkspaceMaterial) {
  return matchesWorkspaceSelection(expected, actual) && expected.sourceId === actual.sourceId && expected.version === actual.version
}
