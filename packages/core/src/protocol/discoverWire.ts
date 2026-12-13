import { z } from 'zod/v4'
import { TBError } from '../errors'

export const RESOURCE_KINDS = ['tool', 'context', 'device', 'agent', 'skill'] as const
export type ResourceKind = typeof RESOURCE_KINDS[number]

export interface ResourceUri {
  kind: ResourceKind
  name: string
  /** Decoded, relative to the named resource. */
  selector?: string
}

export interface DiscoverInput {
  exact?: boolean
  kind?: ResourceKind
  limit?: number
  path?: string
  project?: boolean
  query?: string
}

export interface ResourceHit extends ResourceUri {
  /** Registered principal, distinct from a legacy key alias. */
  agentId?: string
  description?: string
  deviceId?: string
  /** Only an agent identity can carry a public recipient key ID. */
  keyId?: string
  path?: string
  presence?: 'online' | 'stale' | 'offline'
  project?: boolean
  uri: string
}

export interface DiscoverResult {
  items: ResourceHit[]
  partial: boolean
  state: 'found' | 'ambiguous' | 'not_found' | 'partial'
}

const kindSchema = z.enum(RESOURCE_KINDS)
const invalidText = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u

function invalidUri(): never {
  // A rejected value may contain credentials. Never echo it.
  throw new TBError('invalid_argument', 'Invalid Tool Bridge resource URI')
}

function checkedSegment(value: string, name: boolean): string {
  if (typeof value !== 'string' || !value.trim() || value === '.' || value === '..'
    || invalidText.test(value) || /[/\\?#]|%[0-9a-f]{2}/i.test(value)
    || (name && /[@:]/.test(value))) invalidUri()
  return value
}

function normalized(kind: ResourceKind, name: string, parts: string[]): ResourceUri {
  if (!kindSchema.safeParse(kind).success || (kind === 'agent' && parts.length)) invalidUri()
  const result: ResourceUri = { kind, name: checkedSegment(name, true).toLowerCase().normalize('NFC') }
  if (parts.length) {
    const selector = parts.map(part => checkedSegment(part, false)).join('/')
    result.selector = kind === 'tool' || kind === 'device' ? selector.toLowerCase() : selector
  }
  return result
}

/** Split before decoding: URL would silently collapse dot segments and treat the name as a DNS host. */
export function parseResourceUri(value: string): ResourceUri | null {
  if (typeof value !== 'string') invalidUri()
  const boundary = value.indexOf('://')
  if (boundary === -1) return null
  const kind = value.slice(0, boundary)
  let parts: string[]
  try {
    parts = value.slice(boundary + 3).split('/').map(part => decodeURIComponent(part))
  } catch {
    invalidUri()
  }
  return normalized(kind as ResourceKind, parts[0]!, parts.slice(1))
}

function encodeSegment(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
}

export function formatResourceUri(kind: ResourceKind, name: string, selector?: string): string {
  if (selector !== undefined && typeof selector !== 'string') invalidUri()
  const resource = normalized(kind, name, selector === undefined ? [] : selector.split('/'))
  const address = resource.kind + '://' + encodeSegment(resource.name)
  return resource.selector === undefined ? address : address + '/' + resource.selector.split('/').map(encodeSegment).join('/')
}

const text = z.string().min(1).max(512).refine(value => !!value.trim() && !invalidText.test(value))
export const discoverInputSchema = z.strictObject({
  query: text.refine((value) => {
    try {
      parseResourceUri(value)
      return true
    } catch {
      return false
    }
  }, 'Invalid resource URI').optional(),
  kind: kindSchema.optional(),
  exact: z.boolean().optional(),
  project: z.boolean().optional(),
  path: text.optional(),
  limit: z.int().min(1).max(100).optional(),
})

const hitSchema = z.strictObject({
  agentId: z.uuid().optional(),
  kind: kindSchema,
  name: z.string().min(1),
  uri: z.string().min(1),
  path: z.string().min(1).optional(),
  description: z.string().optional(),
  selector: z.string().min(1).optional(),
  project: z.boolean().optional(),
  deviceId: z.string().min(1).optional(),
  presence: z.enum(['online', 'stale', 'offline']).optional(),
  keyId: z.uuid().optional(),
}).refine((hit) => {
  if (hit.agentId && (hit.kind !== 'agent' || !hit.keyId)) return false
  if (hit.keyId !== undefined && hit.kind !== 'agent') return false
  try {
    return formatResourceUri(hit.kind, hit.name, hit.selector) === hit.uri
  } catch {
    return false
  }
}, 'Invalid discovery hit')

export const discoverResultSchema = z.strictObject({
  state: z.enum(['found', 'ambiguous', 'not_found', 'partial']),
  partial: z.boolean(),
  items: z.array(hitSchema).max(100),
}).refine(({ state, partial, items }) => {
  if (partial) return state === 'partial'
  if (state === 'not_found') return items.length === 0
  if (state === 'ambiguous') return items.length >= 2
  return state === 'found' && items.length > 0
}, 'Inconsistent resource discovery result')
