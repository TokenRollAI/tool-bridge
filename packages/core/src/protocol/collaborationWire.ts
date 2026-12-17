import { z } from 'zod/v4'
import { matchesWorkspaceMaterial, type WorkspaceMaterial, workspaceMaterialSchema } from './workspaceTransfer'
import { isValidWorkGoal } from './workspaceText'
import { parseResourceUri } from './discoverWire'
import { EVENT_MAX_WAIT_MS } from './eventWire'
import { TBError } from '../errors'

// Keep the public types independent of Zod for neutral SDK consumers.
export interface AgentProfile {
  description: string
  id: string
  keyId: string
  name: string
  presence: 'offline' | 'online'
  sessions: { expiresAt: string, id: string, uri: string }[]
  uri: string
}

export interface SessionProof {
  name: string
  sessionId: string
  /** Private proof, never part of a public session URI or task. */
  token: string
}

export interface AgentSession extends SessionProof {
  expiresAt: string
}

export interface AgentRegisterInput {
  description?: string
  name: string
}

export interface AgentListInput {
  cursor?: string
  limit?: number
  name?: string
}

export interface TaskCreateInput {
  /** Versioned Context entries. May accompany a verified project. */
  inputs?: WorkspaceMaterial[]
  instruction: string
  /** Exact device project URI. The gateway obtains the revision from the device. */
  project?: string
  /** A versioned reference carries no credentials or access grants. */
  reference?: string
  /** Reuse this caller-generated UUID when recovering a lost create response. */
  requestId: string
  to: string
  version?: string
}

export interface TaskListInput {
  box: 'inbox' | 'sent'
  cursor?: string
  limit?: number
}

export interface TaskWatchInput {
  /** Omit on the first read. Supply the last snapshot cursor to wait for changes. */
  after?: string
  name: string
  session?: SessionProof
  waitMs?: number
}

/** Inbox hints only. A snapshot never claims work or conveys task contents. */
export interface TaskWatchResult {
  cursor: string
  ids: string[]
  more: boolean
}

export interface ProjectReview {
  bytes: number
  files: number
  revision: string
  uri: string
}

/** The claimed task fixes the target and revision. No device grant is sent to the reader. */
export type TaskReviewInput
  = | { action: 'check', id: string, session: SessionProof }
    | { action: 'list', id: string, limit?: number, offset?: number, path?: string, session: SessionProof }
    | { action: 'read', id: string, path: string, session: SessionProof }
    | {
      action: 'grep'
      glob?: string
      id: string
      ignoreCase?: boolean
      limit?: number
      literal?: boolean
      offset?: number
      path?: string
      pattern: string
      session: SessionProof
    }

export type TaskReviewResult
  = | { action: 'check', project: ProjectReview }
    | { action: 'list', entries: { kind: 'directory' | 'file', name: string }[], nextOffset?: number, revision: string, truncated: boolean }
    | { action: 'read', content: string, revision: string, version: string }
    | { action: 'grep', matches: { line: number, path: string, text: string }[], nextOffset?: number, revision: string, truncated: boolean }

export interface AgentTask extends Omit<TaskCreateInput, 'project'> {
  /** References supplied by the claiming session with its completion report. */
  artifacts?: WorkspaceMaterial[]
  claimantId?: string
  createdAt: string
  expiresAt: string
  id: string
  project?: ProjectReview
  /** Stable recipient profile ID, distinct from the underlying key. */
  recipientId: string
  report?: string
  /** Public sender key ID. */
  senderId: string
  state: 'cancelled' | 'claimed' | 'completed' | 'declined' | 'expired' | 'needs_review' | 'pending'
  updatedAt: string
}

const namePattern = '[a-z][a-z0-9-]{0,47}'
const name = z.string().regex(new RegExp('^' + namePattern + '$'))
// Storage and idempotency keys are case-sensitive. A fresh serialization of
// the same UUID (for example on a different host) must address the same task.
const id = z.uuid().toLowerCase()
const expiresAt = z.iso.datetime({ offset: true })
// NUL and unpaired surrogates cannot round-trip through PostgreSQL jsonb.
const storable = (value: string) => !value.includes('\0') && !/\p{Cs}/u.test(value)
const description = z.string().max(200).refine(storable)
const cursor = z.string().min(1).max(512).refine(storable).optional()
const page = { cursor, limit: z.int().min(1).max(100).optional() }
const agentUri = z.string().regex(new RegExp('^agent://' + namePattern + '$'))
const sessionUri = z.string().regex(new RegExp('^session://' + namePattern + '/[0-9a-fA-F-]{36}$'))
  .toLowerCase()
  .refine(uri => id.safeParse(uri.split('/')[3]).success)
const to = z.union([agentUri, sessionUri])

/** Session destinations are scoped to collaboration. They are not catalog resources. */
export function parseAgentTarget(value: string): { name: string, sessionId?: string } {
  const parsed = to.safeParse(value)
  if (!parsed.success) throw new TBError('invalid_argument', 'Invalid agent or session URI')
  const [, , target, sessionId] = parsed.data.split('/')
  return sessionId ? { name: target!, sessionId } : { name: target! }
}

const proof = z.strictObject({ name, sessionId: id, token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
const session = proof.extend({ expiresAt })
export const agentProfileSchema = z.strictObject({
  id, keyId: id, name, description, uri: agentUri, presence: z.enum(['online', 'offline']),
  sessions: z.array(z.strictObject({ id, expiresAt, uri: sessionUri })),
}).refine(profile => profile.uri === 'agent://' + profile.name
  && (profile.presence === 'online') === (profile.sessions.length > 0)
  && profile.sessions.every(item => item.uri === 'session://' + profile.name + '/' + item.id)
  && new Set(profile.sessions.map(item => item.id)).size === profile.sessions.length,
'Inconsistent agent profile')

export const agentInputs = {
  register: z.strictObject({ name, description: description.optional() }),
  list: z.strictObject({ ...page, name: name.optional() }),
  open: z.strictObject({ name }),
  heartbeat: proof,
  close: proof,
} as const

export const agentResults = {
  register: agentProfileSchema,
  list: z.strictObject({ items: z.array(agentProfileSchema).max(100), cursor }),
  open: session,
  heartbeat: session,
  close: z.strictObject({ closed: z.literal(true) }),
} as const

const nonblank = (max: number) => z.string().min(1).max(max).regex(/\S/).refine(storable)
const report = nonblank(8000)
// Match canonical projectPath segments directly. Normalizing a URL here could
// silently retarget an encoded or case-sensitive address before approval.
export const projectUriSchema = z.string().max(512)
  .regex(/^device:\/\/[a-z0-9_][a-z0-9._-]*\/projects\/[a-z0-9][a-z0-9._-]{0,62}$/)
export const projectReviewSchema = z.strictObject({
  uri: projectUriSchema,
  revision: z.string().regex(/^tb-project-v1:[0-9a-f]{64}$/),
  files: z.int().nonnegative(),
  bytes: z.int().nonnegative(),
})
const reference = z.string().min(1).max(512).refine((value) => {
  try {
    return parseResourceUri(value) !== null
  } catch {
    return false
  }
}, 'Invalid resource URI')
export const taskMaterialsSchema = z.array(workspaceMaterialSchema).min(1).max(8)
  .refine(refs => new Set(refs.map(ref => ref.uri)).size === refs.length
    && new Set(refs.map(ref => ref.sourceId)).size === refs.length, 'Duplicate material identity')
  .meta({ uniqueItems: true })

/** A retry must match the original receipt, including the presentation order. */
export function sameTaskMaterials(a?: WorkspaceMaterial[], b?: WorkspaceMaterial[]): boolean {
  if (!a || !b) return a === b
  return a.length === b.length && a.every((ref, index) => matchesWorkspaceMaterial(ref, b[index]!))
}

const createFields = {
  to, requestId: id, instruction: nonblank(4000),
  inputs: taskMaterialsSchema.optional().describe('Both participants see the references. Reading content requires separate access. Omit reference and version.'),
  reference: reference.optional().describe('Resource URI. Only send when a version is supplied.'),
  version: nonblank(128).optional().describe('Referenced revision. Only send with reference.'),
}
const hasValidReference = (value: TaskCreateInput | AgentTask) =>
  (value.reference === undefined) === (value.version === undefined)
  && (value.reference === undefined || (value.project === undefined && value.inputs === undefined))
const referenceError = 'Supply reference and version together and omit both when using project or inputs'
// Zod refinements aren't exported to OpenAPI. Keep the same constraints there.
const referenceRules = {
  dependentRequired: { reference: ['version'], version: ['reference'] },
  not: { required: ['project', 'reference'] },
  allOf: [{ not: { required: ['inputs', 'reference'] } }],
}
const identity = z.strictObject({ id })
const claim = identity.extend({ session: proof })
const finish = claim.extend({ report })
const snapshot = z.string().regex(/^[0-9a-f]{64}$/)
const revision = projectReviewSchema.shape.revision
const reviewPath = z.string().min(1).max(4096).refine(storable)
  .refine(path => !path.startsWith('/') && !/[\\:]|\p{Cc}/u.test(path) && !path.split('/').includes('..'),
    'Expected a relative project path')
const directory = reviewPath.optional().describe('Relative project path. Defaults to the project root.')
const offset = z.int().nonnegative().optional()
  .describe('Zero-based result offset. Send 0 to enable paging, then pass nextOffset with the same query.')
const nextOffset = z.int().positive().optional()
  .describe('Only returned for an explicit offset when more results are available.')

type ReviewPage = Extract<TaskReviewResult, { action: 'list' | 'grep' }>
const pageSize = (page: ReviewPage) => page.action === 'list' ? page.entries.length : page.matches.length
function validContinuation(page: ReviewPage) {
  return page.nextOffset === undefined || (page.truncated && pageSize(page) > 0 && page.nextOffset >= pageSize(page))
}

/** Compare an already parsed reply with the authenticated request at both transport boundaries. */
export function matchesTaskReview(input: TaskReviewInput, result: TaskReviewResult): boolean {
  if (input.action !== result.action) return false
  if (input.action === 'read' || input.action === 'check') return true
  if (result.action !== 'list' && result.action !== 'grep') return false
  const count = pageSize(result)
  if (input.limit !== undefined && count > input.limit) return false
  // Legacy readers cannot consume a continuation field. In paged mode only grep
  // can truncate the text of a match without having another page to offer.
  if (input.offset === undefined) return result.nextOffset === undefined
  const end = input.offset + count
  if (!Number.isSafeInteger(end)) return false
  if (result.nextOffset !== undefined) return result.nextOffset === end
  return !result.truncated || (result.action === 'grep' && count > 0)
}

export type WorkDecision = 'open' | 'accepted' | 'changes' | 'checked'

/** Personal follow-up stored separately from the worker's original task and report. */
export interface WorkItem {
  decidedAt?: string
  decision: WorkDecision
  followAt?: string
  goal: string
  id: string
  state: AgentTask['state']
  to: string
  updatedAt: string
}

export interface WorkSnapshot {
  items: WorkItem[]
  observedAt: string
  revision: number
  /** Number of hidden entries. Their IDs, labels and task content are never returned. */
  unavailable: number
}

export type WorkChange
  = | { action: 'track', followAt?: string | null, goal: string, ids: string[], revision: number }
    | { action: 'review', decision: WorkDecision, id: string, revision: number, state: AgentTask['state'], updatedAt: string }
    | { action: 'untrack', ids: string[], revision: number }
    | { action: 'clearUnavailable', keep: string[], revision: number }

const taskState = z.enum(['pending', 'claimed', 'completed', 'declined', 'cancelled', 'expired', 'needs_review'])
const workRevision = z.int().nonnegative()
const workIds = z.array(id).min(1).max(24).refine(ids => new Set(ids).size === ids.length, 'Duplicate task ID').meta({ uniqueItems: true })
export const workGoalSchema = z.string().min(1)
  .refine(value => isValidWorkGoal(value), 'Expected a short label without links or credentials')
  .meta({ maxLength: 80 })
export const workDecisionSchema = z.enum(['open', 'accepted', 'changes', 'checked'])

export function validWorkDecision({ decision, state }: Pick<WorkItem, 'decision' | 'state'>) {
  if (decision === 'open') return true
  if (decision === 'accepted' || decision === 'changes') return state === 'completed'
  return state === 'declined' || state === 'expired' || state === 'cancelled' || state === 'needs_review'
}

const observation = { id, state: taskState, updatedAt: expiresAt, decision: workDecisionSchema }
const workChange = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('track'), revision: workRevision, ids: workIds, goal: workGoalSchema,
    followAt: z.iso.datetime().nullable().optional().describe('UTC follow-up time for pending or claimed tasks. Null clears the reminder.'),
  }),
  z.strictObject({ action: z.literal('review'), revision: workRevision, ...observation })
    .refine(validWorkDecision, 'Decision must match the observed state'),
  z.strictObject({ action: z.literal('untrack'), revision: workRevision, ids: workIds }),
  z.strictObject({
    action: z.literal('clearUnavailable'), revision: workRevision,
    keep: z.array(id).max(99).refine(ids => new Set(ids).size === ids.length).meta({ uniqueItems: true })
      .describe('All currently visible tracked task IDs. Confirm explicitly before forgetting unavailable entries.'),
  }),
])

const workItem = z.strictObject({
  ...observation, to, goal: workGoalSchema, decidedAt: expiresAt.optional(), followAt: z.iso.datetime().optional(),
}).refine(item => validWorkDecision(item) && (item.decision === 'open') === (item.decidedAt === undefined)
  && (!item.followAt || item.state === 'pending' || item.state === 'claimed'), 'Inconsistent task observation')
const workSnapshot = z.strictObject({
  revision: workRevision,
  observedAt: expiresAt,
  items: z.array(workItem).max(100),
  unavailable: z.int().min(0).max(100),
}).refine(snapshot => snapshot.items.length + snapshot.unavailable <= 100
  && new Set(snapshot.items.map(item => item.id)).size === snapshot.items.length,
'Inconsistent follow-up list')

export const taskInputs = {
  work: z.strictObject({}),
  organize: workChange,
  create: z.strictObject({
    ...createFields,
    project: projectUriSchema.optional().describe('Exact device://<id>/projects/<name> for device-verified review. Omit reference and version.'),
  }).refine(hasValidReference, referenceError).meta(referenceRules),
  list: z.strictObject({ box: z.enum(['inbox', 'sent']), ...page }),
  watch: z.strictObject({
    name, session: proof.optional(), after: snapshot.optional(),
    waitMs: z.int().min(0).max(EVENT_MAX_WAIT_MS).optional(),
  }).refine(input => !input.session || input.session.name === input.name, 'Session belongs to another agent'),
  get: identity,
  cancel: identity,
  claim,
  review: z.discriminatedUnion('action', [
    claim.extend({ action: z.literal('check') }),
    claim.extend({ action: z.literal('list'), path: directory, offset, limit: z.int().min(1).max(500).optional() }),
    claim.extend({ action: z.literal('read'), path: reviewPath }),
    claim.extend({
      action: z.literal('grep'), path: directory, offset,
      pattern: z.string().min(1).max(2048).regex(/^[^\r\n]+$/).refine(storable),
      literal: z.boolean().optional(), ignoreCase: z.boolean().optional(),
      limit: z.int().min(1).max(200).optional(),
      glob: z.string().min(1).max(512).refine(storable)
        .refine(value => !/^[!#]|[\r\n]/.test(value), 'Expected a single positive glob').optional(),
    }),
  ]),
  complete: finish.extend({ artifacts: taskMaterialsSchema.optional() }),
  decline: finish,
} as const

export const agentTaskSchema = z.strictObject({
  ...createFields, id, senderId: id, recipientId: id, createdAt: expiresAt, updatedAt: expiresAt, expiresAt,
  project: projectReviewSchema.optional(),
  artifacts: taskMaterialsSchema.optional(),
  state: taskState,
  claimantId: id.optional(), report: report.optional(),
}).refine(hasValidReference, referenceError).refine((task) => {
  const finished = task.state === 'completed' || task.state === 'declined'
  const claimed = finished || task.state === 'claimed' || task.state === 'needs_review'
  if (task.artifacts !== undefined && task.state !== 'completed') return false
  if (finished !== (task.report !== undefined) || claimed !== (task.claimantId !== undefined)) return false
  // Zod can run refinements even after a non-fatal field error.
  const sessionId = task.to.split('/')[3]
  return !sessionId || !claimed || task.claimantId === sessionId
}, 'Inconsistent task state').meta({
  ...referenceRules,
  if: { required: ['artifacts'] }, then: { properties: { state: { const: 'completed' } } },
})

export const taskResults = {
  work: workSnapshot,
  organize: workSnapshot,
  create: agentTaskSchema,
  list: z.strictObject({ items: z.array(agentTaskSchema).max(100), cursor }),
  watch: z.strictObject({
    ids: z.array(id).max(100).refine(ids => new Set(ids).size === ids.length, 'Duplicate task ID').meta({ uniqueItems: true }),
    more: z.boolean(), cursor: snapshot,
  }),
  get: agentTaskSchema,
  cancel: agentTaskSchema.refine(task => task.state === 'cancelled'),
  claim: agentTaskSchema.refine(task => task.state === 'claimed'),
  review: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('check'), project: projectReviewSchema }),
    z.strictObject({
      action: z.literal('list'), revision, nextOffset, truncated: z.boolean(),
      entries: z.array(z.strictObject({
        kind: z.enum(['directory', 'file']),
        name: reviewPath.refine(value => value !== '.' && !value.includes('/')),
      })).max(500),
    }).refine(validContinuation, 'Invalid directory continuation'),
    z.strictObject({
      action: z.literal('read'), revision,
      content: z.string().max(256 * 1024).refine(storable), version: z.string().min(1).max(128).refine(storable),
    }),
    z.strictObject({
      action: z.literal('grep'), revision, nextOffset,
      truncated: z.boolean().describe('More matches or shortened text. Only nextOffset indicates another page.'),
      matches: z.array(z.strictObject({
        path: reviewPath, line: z.int().positive(), text: z.string().max(1024).refine(storable),
      })).max(200),
    }).refine(validContinuation, 'Invalid search continuation'),
  ]),
  complete: agentTaskSchema.refine(task => task.state === 'completed'),
  decline: agentTaskSchema.refine(task => task.state === 'declined'),
} as const
