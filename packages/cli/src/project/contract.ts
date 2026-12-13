import { projectReviewSchema } from '@tool-bridge/core/protocol'
import { z } from 'zod/v4'
import { deviceNameSchema, projectNameSchema } from './address'

export const projectCommands = ['git diff --stat', 'node --test'] as const
const command = z.enum(projectCommands)
const path = z.string().min(1).max(4096).describe('Path relative to this project. Use "." for its root.')
const bound = z.strictObject({ binding: z.uuid().describe('Current grant returned by info. Never switch grants implicitly.') })
export const projectRevisionSchema = projectReviewSchema.shape.revision
const revision = projectRevisionSchema.optional().describe('Require the exact visible project revision returned by revision.')
const view = bound.extend({ revision })
const version = z.string().min(1).max(128)
const directory = path.optional().default('.')
const offset = z.int().nonnegative().optional().describe('Zero-based result offset. Start at 0, then use nextOffset.')
const listingVersion = z.string().regex(/^[a-f0-9]{64}$/).optional()
const line = z.int().positive().optional()
const nextOffset = z.int().positive().optional()
const edit = z.strictObject({ oldText: z.string().min(1), newText: z.string() })

export const projectInputs = {
  info: z.strictObject({}),
  revision: bound,
  list: view.extend({ path: directory, offset, limit: z.int().min(1).max(500).optional(), listingVersion }),
  read: view.extend({ path, offset: line, limit: z.int().min(1).max(500).optional() }),
  edit: bound.extend({ path, version, edits: z.array(edit).min(1).max(128) }),
  grep: view.extend({
    livePage: z.literal(true).optional(),
    offset,
    path: directory,
    pattern: z.string().min(1).max(2048),
    literal: z.boolean().optional(),
    ignoreCase: z.boolean().optional(),
    limit: z.int().min(1).max(200).optional(),
    glob: z.string().min(1).max(512).optional(),
  }),
  run: bound.extend({ command }),
}

const display = z.string().min(1).refine(value => !value.includes('\0'))
export const projectResults = {
  info: bound.extend({
    name: projectNameSchema, deviceId: deviceNameSchema,
    editable: z.boolean(), commands: z.array(command),
    expiresAt: z.iso.datetime().optional(),
  }),
  revision: projectReviewSchema.omit({ uri: true }),
  list: z.strictObject({
    revision,
    entries: z.array(z.strictObject({ name: display, kind: z.enum(['directory', 'file']) })),
    truncated: z.boolean(), nextOffset, listingVersion,
  }),
  read: z.strictObject({ content: z.string(), version, revision, offset: line, nextOffset }),
  edit: z.strictObject({ version }),
  grep: z.strictObject({
    revision,
    matches: z.array(z.strictObject({ path: display, text: z.string(), line: z.int().positive() })),
    truncated: z.boolean(), nextOffset,
  }),
  run: z.object({
    stdout: z.string(), stderr: z.string(), exitCode: z.int(), stdoutTruncated: z.boolean(),
    stderrTruncated: z.boolean(), outcome: z.enum(['exited', 'signaled', 'timed_out']),
    signal: z.string().optional(), startedAt: z.string(), completedAt: z.string(),
  }),
}

export type ProjectCommand = typeof projectCommands[number]
export type ProjectInfo = z.infer<typeof projectResults.info>
export type ProjectEdit = z.infer<typeof edit>
export type GrepOptions = Pick<z.infer<typeof projectInputs.grep>, 'ignoreCase' | 'literal' | 'glob' | 'limit' | 'offset'>
export type ListOptions = Pick<z.infer<typeof projectInputs.list>, 'limit' | 'offset'>
export type LiveListOptions = ListOptions & { listingVersion?: string }
export type ReadRange = { limit: number, offset: number }
