import { z } from 'zod/v4'
import { type WorkspaceMaterial, workspaceMaterialSchema } from './workspaceTransfer'

/** An undirected, personal assertion about two specific versions. */
export interface WorkspaceLink {
  confirmedAt?: string
  confirmedBy?: string
  id: string
  left: WorkspaceMaterial
  proposedAt: string
  proposedBy: string
  right: WorkspaceMaterial
  status: 'confirmed' | 'proposed'
}

export type WorkspaceLinkChange
  = | { action: 'propose', left: WorkspaceMaterial, revision: number, right: WorkspaceMaterial }
    | { action: 'confirm' | 'remove', id: string, revision: number }

export interface WorkspaceLinks {
  /** Recorded versions. Listing checks access to both sources, not current content versions. */
  items: WorkspaceLink[]
  revision: number
  /** Only the private link ID remains visible if either endpoint is unavailable. */
  unavailable: string[]
}

export const workspaceLinkLimit = 24
const revision = z.int().nonnegative()
const id = z.uuid().toLowerCase()
const time = z.iso.datetime()
const pair = { left: workspaceMaterialSchema, right: workspaceMaterialSchema }

// A material source identifies an entry in a specific registration. Editing
// that entry does not create a new endpoint or a second relationship.
function distinct({ left, right }: Pick<WorkspaceLink, 'left' | 'right'>) {
  return left.sourceId !== right.sourceId && (left.path !== right.path || left.uri !== right.uri)
}

export const workspaceLinksInput = z.strictObject({})
export const workspaceLinkChangeSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('propose'), ...pair, revision }).refine(distinct),
  z.strictObject({ action: z.literal('confirm'), id, revision }),
  z.strictObject({ action: z.literal('remove'), id, revision }),
])

const proposal = { id, ...pair, proposedBy: id, proposedAt: time }
const link = z.discriminatedUnion('status', [
  z.strictObject({ ...proposal, status: z.literal('proposed') }),
  z.strictObject({ ...proposal, status: z.literal('confirmed'), confirmedBy: id, confirmedAt: time }),
]).refine(distinct).refine(item => item.status !== 'confirmed' || Date.parse(item.confirmedAt) >= Date.parse(item.proposedAt))

export const workspaceLinksSchema = z.strictObject({
  revision,
  items: z.array(link).max(workspaceLinkLimit),
  unavailable: z.array(id).max(workspaceLinkLimit),
}).refine(({ items, unavailable, revision }) => {
  const count = items.length + unavailable.length
  if (count > workspaceLinkLimit || (count && !revision)) return false
  const ids = [...items.map(item => item.id), ...unavailable]
  const pairs = items.map(({ left, right }) => [left.sourceId, right.sourceId].sort().join(':'))
  return new Set(ids).size === count && new Set(pairs).size === items.length
}, 'Inconsistent workspace links')
