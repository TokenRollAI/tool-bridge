import { isSensitiveWorkspaceText, parseWorkDiscovery, type WorkDiscovery, workPreviewApproval } from '@tool-bridge/sdk/client'
import type { LocalPage, LocalSignal, Pull, PullPage, Source } from './types'
import { changed, hash, journalScope, readJournal, saveReference } from './store'
import { parseGitHubOrigin, readPulls, resolveRepo } from './github'
import { CliError } from '../cliError'
import { readLocal } from './local'

export interface Selection {
  days: number
  prTitles?: boolean
  repo: string
  sources: Source[]
}
type Basis = 'url' | 'branch'
type Hit = { basis: Basis, key: string, source: Source }

function branchIndex(pulls: PullPage) {
  const index = new Map<string, Pull | null>()
  for (const pr of pulls.items) {
    if (pr.fork || [pulls.defaultBranch, 'main', 'master'].includes(pr.branch)) continue
    index.set(pr.branch, index.has(pr.branch) ? null : pr)
  }
  return index
}

// An explicit PR URL is a lead, never an instruction to follow a link. A
// conflicting reference, foreign origin or reused branch requires human review.
function identify(signal: LocalSignal, repo: string, urls: Map<string, Pull>, branches: Map<string, Pull | null>) {
  if (signal.origin !== undefined && parseGitHubOrigin(signal.origin) !== repo) return
  const title = signal.title ?? ''
  const mentioned = new Set<string>()
  // Account for links to files or anchored reviews as well as the PR itself.
  // If any apparent GitHub PR link is ambiguous, never fall back to its branch.
  for (const match of title.matchAll(/https?:\/\/github\.com\/([^/\s]+\/[^/\s]+\/pull\/)/gi)) {
    if (!match[0].toLowerCase().startsWith('https:') || (match.index && /[\w:/?&=%@.-]/.test(title[match.index - 1]!))) return
    const tail = title.slice(match.index + match[0].length)
    const number = /^([1-9]\d*)(?:\/(?:files|commits|changes|checks))?\/?(?=$|[?#\s)\]>,，。：])/i.exec(tail)?.[1]
    if (!number) return
    mentioned.add(match[1]!.toLowerCase() + number)
  }
  const branch = signal.source === 'codex' && signal.origin && signal.branch ? branches.get(signal.branch) : undefined
  if (mentioned.size > 0) {
    if (mentioned.size > 1) return
    const pr = urls.get([...mentioned][0]!)
    if (!pr || (branch && branch.number !== pr.number)) return
    return { pr, basis: 'url' as const }
  }
  // Branch creation normally precedes opening a PR. A session updated after
  // closure could instead belong to a later use of that branch.
  if (!branch || (branch.closedAt !== undefined && signal.updatedAt > branch.closedAt)) return
  return { pr: branch, basis: 'branch' as const }
}

// Shared evidence extraction. Neither reading a journal nor computing a
// confirmation fingerprint is part of observing a local index.
export function signalEvidence(repo: string, pulls: PullPage | undefined, pages: LocalPage[]) {
  const urls = new Map(pulls?.items.map(pr => [repo + '/pull/' + pr.number, pr]))
  const branches = pulls && branchIndex(pulls)
  const conflicts = new Set<string>()
  const seen = new Map<string, LocalSignal>()
  for (const page of pages) {
    for (const signal of page.items) {
      const key = hash(signal.source, signal.id)
      const old = seen.get(key)
      if (old && (old.branch !== signal.branch || old.origin !== signal.origin || old.title !== signal.title)) {
        conflicts.add(key)
      }
      if (!old || old.updatedAt < signal.updatedAt) seen.set(key, signal)
    }
  }
  return Array.from(seen, ([key, signal]) => {
    const link = branches && !conflicts.has(key) ? identify(signal, repo, urls, branches) : undefined
    return { key, source: signal.source, updatedAt: signal.updatedAt, number: link?.pr.number, basis: link?.basis }
  })
}

export function collectSignals(repo: string, pulls: PullPage, pages: LocalPage[]) {
  const matches = new Map<number, Hit[]>()
  const unmatched = { codex: 0, agy: 0 }
  for (const { key, source, number, basis } of signalEvidence(repo, pulls, pages)) {
    if (!number || !basis) {
      unmatched[source]++
      continue
    }
    const items = matches.get(number) ?? []
    items.push({ basis, key, source })
    matches.set(number, items)
  }
  return { matches, unmatched }
}

async function scan({ repo: name, days, sources, prTitles }: Selection) {
  const repo = await resolveRepo(name)
  if (isSensitiveWorkspaceText(repo.repo)) throw new CliError('Use a repository without sensitive names.', 'invalid_argument')
  const scope = journalScope(repo)
  const saved = readJournal(scope)
  const now = Date.now()
  const since = now - days * 86_400_000
  // No local query results, branch names or checkout paths go to GitHub.
  const pulls = await readPulls(repo, since, prTitles)
  const pages = await Promise.all(sources.map(source => readLocal(source, repo.root, since, undefined, now).catch(() => {
    throw new CliError('Cannot read the ' + source + ' index. Check permissions and compatibility, or omit --' + source + '.', 'unavailable')
  })))
  const partial = pulls.more || pages.some(page => page.more)
  const { matches, unmatched } = collectSignals(repo.repo, pulls, pages)
  const revisions = new Map<number, { evidence: string, previous?: string }>()
  const items = pulls.items.map((pr): WorkDiscovery['items'][number] => {
    const hits = matches.get(pr.number) ?? []
    const evidence = hash('tb.work.source.v1', repo.repo, pr.number, pr.state, pr.head, pr.updatedAt, sources,
      hits.map(hit => hit.basis + ':' + hit.key).sort())
    const previous = saved.entries.find(ref => ref.number === pr.number)
    revisions.set(pr.number, { evidence, previous: previous?.id })
    return {
      number: pr.number,
      ...(prTitles && pr.title && { title: pr.title }),
      state: pr.state,
      updatedAt: new Date(pr.updatedAt).toISOString(),
      matches: {
        codex: hits.filter(hit => hit.source === 'codex').length,
        agy: hits.filter(hit => hit.source === 'agy').length,
      },
      basis: [...new Set(hits.map(hit => hit.basis))].sort(),
      status: !previous ? 'new' : previous.evidence === evidence ? 'saved' : 'changed',
      ...(previous && { goal: previous.goal }),
      ...(!partial && { approval: hash('tb.work.confirm.v1', scope, pulls.login, days, evidence, previous?.id, saved.barrier) }),
    }
  })
  const current = await resolveRepo(repo.repo)
  if (journalScope(current) !== scope) throw changed()
  const preview = parseWorkDiscovery({
    version: 1, kind: 'tb.work.discovery', repo: repo.repo, observedAt: new Date(now).toISOString(),
    days, sources, partial, unmatched, items,
  })
  return { repo, scope, preview, revisions, barrier: saved.barrier }
}

export async function discoverWork(selection: Selection) {
  const { repo, preview } = await scan(selection)
  return { root: repo.root, preview }
}

export async function rememberWork(selection: Selection, number: number, goal: string | undefined, approval: string) {
  const { repo, scope, preview, revisions, barrier } = await scan({ ...selection, prTitles: approval.startsWith('title-') })
  const ref = revisions.get(number)
  const item = preview.items.find(candidate => candidate.number === number)
  if (preview.partial || !ref || !item) throw changed()
  const expected = approval.includes('-') ? await workPreviewApproval(preview, item) : item.approval
  if (expected !== approval) throw changed()
  const chosen = goal ?? item.goal ?? 'PR-' + number
  const saved = saveReference(repo, scope, { number, goal: chosen, evidence: ref.evidence }, ref.previous, barrier)
  return { id: saved.id, goal: chosen, number, confirmedAt: saved.confirmedAt }
}

export async function journalBrief(countsOnly: boolean) {
  const repo = await resolveRepo()
  const items = readJournal(journalScope(repo)).entries
  const goals = new Map<string, { confirmedAt: string, id: string, number: number }[]>()
  for (const { id, goal, number, confirmedAt } of items) {
    const refs = goals.get(goal) ?? []
    refs.push({ id, number, confirmedAt })
    goals.set(goal, refs)
  }
  return {
    scope: 'checkout' as const,
    counts: { goals: goals.size, references: items.length },
    ...(!countsOnly && { repo: repo.repo, goals: Array.from(goals, ([goal, references]) => ({ goal, references })) }),
  }
}
