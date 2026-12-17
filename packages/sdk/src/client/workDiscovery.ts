import { isSensitiveWorkspaceText, isValidWorkGoal } from '@tool-bridge/core/protocol'
import { z } from 'zod/v4'

type Source = 'codex' | 'agy'
type Counts = Record<Source, number>

/** Portable preview only. No account credentials or raw conversation data. */
export interface WorkDiscovery {
  days: number
  items: {
    approval?: string
    basis: ('url' | 'branch')[]
    goal?: string
    matches: Counts
    number: number
    state: 'OPEN' | 'CLOSED' | 'MERGED'
    status: 'new' | 'saved' | 'changed'
    title?: string
    updatedAt: string
  }[]
  kind: 'tb.work.discovery'
  observedAt: string
  partial: boolean
  repo: string
  sources: Source[]
  unmatched: Counts
  version: 1
}

const count = z.int().min(0).max(1000)
export const workPreviewLimit = 128 * 1024
export const githubRepositoryPattern = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i
const counts = z.strictObject({ codex: count, agy: count })
const time = z.iso.datetime()
export function isPublicPullTitle(text: string) {
  return text.length > 0 && text.length <= 256 && text === text.trim()
    && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text) && !isSensitiveWorkspaceText(text)
    && !/https?:\/\/[^\s/@]+@/i.test(text)
}
const unique = (values: unknown[]) => new Set(values).size === values.length

const preview = z.strictObject({
  version: z.literal(1),
  kind: z.literal('tb.work.discovery'),
  repo: z.string().max(140).regex(githubRepositoryPattern)
    .refine(value => value === value.toLowerCase() && !isSensitiveWorkspaceText(value)),
  observedAt: time,
  days: z.int().min(1).max(90),
  sources: z.array(z.enum(['codex', 'agy'])).max(2).refine(unique),
  partial: z.boolean(),
  unmatched: counts,
  items: z.array(z.strictObject({
    number: z.int().positive(),
    title: z.string().refine(isPublicPullTitle).optional(),
    state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
    updatedAt: time,
    matches: counts,
    basis: z.array(z.enum(['url', 'branch'])).max(2).refine(unique),
    status: z.enum(['new', 'saved', 'changed']),
    goal: z.string().refine(value => isValidWorkGoal(value)).optional(),
    approval: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })).max(100),
}).refine((data) => {
  if (!unique(data.items.map(item => item.number))) return false
  const totals = { ...data.unmatched }
  for (const item of data.items) {
    const n = item.matches.codex + item.matches.agy
    if ((item.status === 'new') !== (item.goal === undefined)
      || data.partial === (item.approval !== undefined)
      || (n === 0) !== (item.basis.length === 0) || item.basis.length > n
      || (item.basis.includes('branch') && !item.matches.codex)) return false
    totals.codex += item.matches.codex
    totals.agy += item.matches.agy
  }
  return (['codex', 'agy'] as const).every(key => totals[key] <= 1000 && (!totals[key] || data.sources.includes(key)))
})

/** Untrusted snapshots must be checked before rendering or suggesting a local confirmation. */
export function parseWorkDiscovery(input: unknown): WorkDiscovery {
  const result = preview.safeParse(input)
  if (!result.success) throw new Error('Invalid work discovery preview')
  return result.data
}

// The CLI re-creates this digest from fresh evidence, so a plausible but edited
// preview can't change what the person thinks they're confirming. Bind just
// the selected row. Other PRs and the wall clock may change independently.
export async function workPreviewApproval(data: WorkDiscovery, item: WorkDiscovery['items'][number]) {
  if (data.partial || !item.approval) throw new Error('Incomplete work discovery preview')
  const fields = [
    data.version, data.repo, data.sources, data.days, item.approval, item.number, item.updatedAt,
    item.state, item.status, item.title, item.goal, item.basis, item.matches.codex, item.matches.agy,
  ]
  const bytes = new TextEncoder().encode(JSON.stringify(fields))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return (item.title ? 'title-' : 'view-') + Array.from(digest, b => b.toString(16).padStart(2, '0')).join('')
}
