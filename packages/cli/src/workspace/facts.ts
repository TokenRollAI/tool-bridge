import { githubRepositoryPattern, isSensitiveWorkspaceText } from '@tool-bridge/sdk/client'
import { canonicalizePath, validatePath } from '@tool-bridge/core'
import { z } from 'zod/v4'
import type { Source } from '../journal/types'
import { observe, safeLabel, snapshot } from './factsCommon'
import { githubFacts, journalFacts } from './factsCheckout'
import { taskFacts, workFacts } from './factsTasks'
import { activityReport } from '../activity/store'
import { projectOrigin } from '../project/address'
import { CliError, type Target } from '../http'
import { topicFacts } from './factsTopic'
import { findManifest } from './manifest'

const flag = z.boolean().optional()
const selection = z.strictObject({
  tasks: flag, work: flag, journal: flag, countsOnly: flag,
  pages: z.int().min(1).max(10).optional(),
  github: z.string().regex(githubRepositoryPattern).optional(),
  days: z.int().min(1).max(90).optional(), codex: flag, agy: flag,
  topic: z.string().max(1024).refine(value => !validatePath(value) && !/[\p{C}\s\\?#]/u.test(value))
    .transform(canonicalizePath).optional(),
  after: z.string().max(2048).regex(/^[\w.-]+$/).optional(),
})

export type FactsOptions = z.infer<typeof selection>

function validate(options: FactsOptions, key?: string) {
  const parsed = selection.safeParse(options)
  if (!parsed.success) throw new CliError('Invalid source, range or cursor.', 'invalid_argument')
  const { tasks, pages, github, days, codex, agy, topic, after } = parsed.data
  if (!tasks && pages !== undefined) throw new CliError('--pages requires --tasks.', 'invalid_argument')
  if (!github && (days !== undefined || codex || agy)) throw new CliError('--days, --codex and --agy require --github.', 'invalid_argument')
  if (!topic && after !== undefined) throw new CliError('--after requires --topic.', 'invalid_argument')
  if ([github, topic, after].some(value => value && isSensitiveWorkspaceText(value, key))) {
    throw new CliError('Sensitive source selector.', 'invalid_argument')
  }
  return parsed.data
}

function activityFacts(workspace: string, countsOnly: boolean) {
  const counts = { running: 0, waiting: 0, idle: 0, ended: 0 }
  const items = activityReport(workspace, Infinity).items.map(({ state, updatedAt }) => {
    counts[state]++
    return { state, updatedAt }
  })
  return {
    ...snapshot(items, countsOnly), scope: 'label', counts: { total: items.length, ...counts },
    ...(!countsOnly && { workspace: safeLabel(workspace) }),
  }
}

function activityLabel(gitOnly: boolean, key?: string) {
  try {
    return findManifest(key).workspace
  } catch (error) {
    // An existing checkout needs no label to read explicitly selected Git
    // sources. A malformed, linked or otherwise unsafe manifest still blocks.
    if (gitOnly && error instanceof CliError && error.code === 'not_found') return
    throw error
  }
}

/** One read, no persistence. Only the local label is implicit. Remote callers
 * supply their already resolved account target, never a manifest credential. */
export async function workspaceFacts(options: FactsOptions = {}, target?: Target) {
  const { tasks, work, journal, pages, github, days, codex, agy, topic, after, countsOnly = false } = validate(options, target?.sk)
  const workspace = activityLabel(!!(github || journal) && !work && !tasks && !topic, target?.sk)
  const observedAt = new Date().toISOString()
  function account() {
    if (!target?.sk || !target.baseUrl) throw new CliError('Login required.', 'unauthenticated')
    return { ...target, baseUrl: projectOrigin(target.baseUrl) }
  }
  const indexes: Source[] = []
  if (codex) indexes.push('codex')
  if (agy) indexes.push('agy')
  // Each source has independent coverage. Keep output order stable even when a
  // slow source finishes last. Each box still follows its own cursor in order.
  const sources = (await Promise.all([
    ...(workspace ? [observe('activity', () => activityFacts(workspace, countsOnly))] : []),
    ...(work ? [observe('work', () => workFacts(account(), countsOnly))] : []),
    ...(tasks ? [observe('tasks', () => taskFacts(account(), pages ?? 1, countsOnly))] : []),
    ...(journal ? [observe('journal', () => journalFacts(countsOnly, target?.sk))] : []),
    ...(github ? [githubFacts(github, days ?? 14, indexes, countsOnly, target?.sk)] : []),
    ...(topic ? [observe('topic', () => topicFacts(account(), topic, after, countsOnly))] : []),
  ])).flat()
  return { version: 1 as const, observedAt, sources }
}

export type WorkspaceFacts = Awaited<ReturnType<typeof workspaceFacts>>
