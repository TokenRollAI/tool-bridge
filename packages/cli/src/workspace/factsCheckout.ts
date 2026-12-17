import { isSensitiveWorkspaceText } from '@tool-bridge/sdk/client'
import type { PullPage, Repo, Source } from '../journal/types'
import { failedSource, observe, safeLabel, snapshot, tally } from './factsCommon'
import { journalScope, readJournal } from '../journal/store'
import { readPulls, resolveRepo } from '../journal/github'
import { signalEvidence } from '../journal/discover'
import { readLocal } from '../journal/local'
import { CliError } from '../http'

async function checkout(requested?: string, key?: string) {
  const repo = await resolveRepo(requested)
  if (isSensitiveWorkspaceText(repo.repo, key)) throw new CliError('Invalid repository name.', 'invalid_argument')
  const scope = journalScope(repo)
  async function verify() {
    if (journalScope(await resolveRepo(repo.repo)) !== scope) throw new CliError('Checkout changed.', 'conflict')
  }
  return { repo, scope, verify }
}

export async function journalFacts(countsOnly: boolean, key?: string) {
  const { repo, scope, verify } = await checkout(undefined, key)
  const items = readJournal(scope).entries.map(({ id, number, goal, confirmedAt }) => ({
    id, number, goal: safeLabel(goal, key), confirmedAt,
  }))
  await verify()
  return { ...snapshot(items, countsOnly), scope: 'checkout', ...(!countsOnly && { repo: repo.repo }) }
}

function iso(ms: number) {
  return new Date(ms).toISOString()
}

function pullFacts(pulls: PullPage, countsOnly: boolean) {
  const items = pulls.items.map(({ number, state, head, createdAt, updatedAt, closedAt, fork }) => ({
    number, state, head, fork, createdAt: iso(createdAt), updatedAt: iso(updatedAt),
    ...(closedAt !== undefined && { closedAt: iso(closedAt) }),
  }))
  return {
    ...snapshot(items, countsOnly, !pulls.more),
    counts: { total: items.length, byState: tally(items.map(item => item.state)) },
  }
}

async function indexFacts(source: Source, repo: Repo, since: number, until: number, pulls: PullPage | undefined, countsOnly: boolean) {
  const page = await readLocal(source, repo.root, since, undefined, until)
  const items = signalEvidence(repo.repo, pulls, [page]).map(({ updatedAt, number, basis }) => ({
    updatedAt: iso(updatedAt), ...(basis && { number, basis }),
  }))
  return {
    ...snapshot(items, countsOnly, !page.more),
    counts: { total: items.length, matched: items.filter(item => item.basis).length },
    // A complete index sample does not imply complete PR coverage.
    pullCoverage: !pulls ? 'unavailable' : pulls.more ? 'partial' : 'complete',
  }
}

export async function githubFacts(requested: string, days: number, indexes: Source[], countsOnly: boolean, key?: string) {
  try {
    const { repo, verify } = await checkout(requested, key)
    const until = Date.now()
    const since = until - days * 86_400_000
    const range = { days, since: iso(since), ...(!countsOnly && { repo: repo.repo }) }
    let pulls: PullPage | undefined
    const github = await observe('github', async () => {
      pulls = await readPulls(repo, since)
      return { ...pullFacts(pulls, countsOnly), scope: 'repository', ...range }
    })
    const local = await Promise.all(indexes.map(source => observe(source, async () => ({
      ...await indexFacts(source, repo, since, until, pulls, countsOnly), scope: 'checkout', ...range, until: iso(until),
    }))))
    await verify()
    return [github, ...local]
  } catch (error) {
    return (['github', ...indexes] as const).map(source => failedSource(source, error))
  }
}
