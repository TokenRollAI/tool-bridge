import { z } from 'zod/v4'
import { taskInputs, taskResults, type TaskReviewInput, type TaskReviewResult } from './collaborationWire'

// Public declarations must be ordinary wire types. Share only the review
// fields that are also valid during a live read, never its session or revision.
export interface WorkspaceTarget {
  deviceId: string
  name: string
}

interface Approval {
  binding: string
  registration: string
}

type LiveQuery<K extends 'list' | 'read' | 'grep'>
  = Approval & Omit<Extract<TaskReviewInput, { action: K }>, 'id' | 'session' | 'action'>
type LiveResult<K extends 'list' | 'read' | 'grep'>
  = Omit<Extract<TaskReviewResult, { action: K }>, 'revision' | 'action'>

interface WorkspaceInputs {
  grep: LiveQuery<'grep'> & { livePage?: true }
  info: Record<string, never>
  list: LiveQuery<'list'> & { listingVersion?: string }
  read: LiveQuery<'read'> & { limit?: number, offset?: number }
}
interface WorkspaceResults {
  grep: LiveResult<'grep'>
  info: WorkspaceTarget & Approval & {
    commands: ('git diff --stat' | 'node --test')[]
    editable: boolean
    expiresAt?: string
  }
  list: LiveResult<'list'> & { listingVersion?: string }
  read: LiveResult<'read'> & { nextOffset?: number, offset?: number }
}

export type WorkspaceCommand = keyof WorkspaceInputs
export type WorkspaceInput<K extends WorkspaceCommand> = WorkspaceInputs[K]
export type WorkspaceResult<K extends WorkspaceCommand> = WorkspaceResults[K]

// Keep relative paths, glob filters and result limits identical to review
// tools, without accepting a task ID, a session proof or a review revision.
const [, list, read, grep] = taskInputs.review.options
const binding = z.uuid().describe('Previously approved device binding for this recipient.')
const registration = z.uuid().describe('Device registration ID returned by the gateway at binding time.')

export const workspaceInputs = {
  info: z.strictObject({}),
  list: list.pick({ path: true, offset: true, limit: true }).extend({
    binding, registration,
    listingVersion: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  }).refine(page => !page.offset || !!page.listingVersion, 'A directory continuation requires the first listing version')
    .meta({ if: { required: ['offset'], properties: { offset: { minimum: 1 } } }, then: { required: ['listingVersion'] } }),
  read: read.pick({ path: true }).extend({
    binding, registration,
    offset: z.int().positive().optional().describe('One-based line number.'),
    limit: z.int().min(1).max(500).optional(),
  }),
  grep: grep.pick({
    path: true, pattern: true, literal: true, ignoreCase: true, glob: true, limit: true, offset: true,
  }).extend({ binding, registration, livePage: z.literal(true).optional() }),
} as const satisfies { [K in WorkspaceCommand]: z.ZodType<WorkspaceInput<K>> }

export const workspaceTarget = z.strictObject({
  deviceId: z.string().regex(/^[a-z0-9_][a-z0-9._-]*$/).max(512),
  name: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,62}$/),
}) satisfies z.ZodType<WorkspaceTarget>
export const workspaceParams = workspaceTarget.extend({
  command: z.enum(['info', 'list', 'read', 'grep']),
})

// Reuse the visible file constraints without allowing the revision or action
// of a verified review to appear in a live response.
const [, directory, file, search] = taskResults.review.options
export const workspaceResults = {
  info: workspaceTarget.extend({
    binding, registration,
    editable: z.boolean(),
    commands: z.array(z.enum(['git diff --stat', 'node --test'])),
    expiresAt: z.iso.datetime().optional(),
  }),
  list: z.strictObject({
    entries: directory.shape.entries, truncated: directory.shape.truncated,
    nextOffset: directory.shape.nextOffset, listingVersion: workspaceInputs.list.shape.listingVersion,
  }),
  read: z.strictObject({
    content: file.shape.content, version: file.shape.version,
    offset: workspaceInputs.read.shape.offset, nextOffset: z.int().positive().optional(),
  }),
  grep: z.strictObject({
    matches: search.shape.matches, truncated: search.shape.truncated, nextOffset: search.shape.nextOffset,
  }),
} as const satisfies { [K in WorkspaceCommand]: z.ZodType<WorkspaceResult<K>> }

export function matchesWorkspacePage(
  input: WorkspaceInput<'list' | 'grep'>, result: WorkspaceResult<'list' | 'grep'>,
) {
  const listing = 'entries' in result
  if (listing === ('pattern' in input)) return false
  if (listing && 'listingVersion' in input && input.listingVersion && result.listingVersion !== input.listingVersion) return false
  const count = listing ? result.entries.length : result.matches.length
  // Legacy directories ignore limit on page one. They cannot be continued.
  if (listing && !result.listingVersion) return !input.offset && result.nextOffset === undefined
  if (input.limit !== undefined && count > input.limit) return false
  if (result.nextOffset === undefined) return true // scan budget or a shortened line
  return input.offset !== undefined && result.truncated && count > 0 && result.nextOffset === input.offset + count
}

export function matchesWorkspaceRead(input: WorkspaceInput<'read'>, result: WorkspaceResult<'read'>) {
  // An older device returns a complete file, which callers can slice locally.
  if (result.offset === undefined) return result.nextOffset === undefined
  if (input.offset === undefined && input.limit === undefined) return false
  if (result.offset !== (input.offset ?? 1)) return false
  const limit = input.limit ?? 200
  const lines = result.content.split('\n', limit + 2)
  if (lines.at(-1) === '') lines.pop()
  return lines.length <= limit && (result.nextOffset === undefined
    || (lines.length === limit && result.nextOffset === result.offset + limit))
}
