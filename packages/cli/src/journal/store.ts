import { isValidWorkGoal } from '@tool-bridge/sdk/client'
import { createHash, randomUUID } from 'node:crypto'
import writeFileAtomic from 'write-file-atomic'
import lockfile from 'proper-lockfile'
import { join } from 'node:path'
import { z } from 'zod/v4'
import type { Repo } from './types'
import { directory, maxBytes, privateRecord, protect, separate, stat, storage } from '../workspace/files'
import { CliError } from '../cliError'

// Local user + physical checkout + origin. No automated collection and no
// copies of remote content. Rechecking a different login invalidates approval.
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const entry = z.strictObject({
  id: z.uuid(),
  number: z.int().positive(),
  goal: z.string().refine(value => isValidWorkGoal(value)),
  confirmedAt: z.iso.datetime({ precision: 3 }),
  evidence: digest,
})
const record = z.strictObject({
  version: z.literal(1),
  scope: digest,
  barrier: z.uuid().optional(),
  entries: z.array(entry).max(256).refine(items => new Set(items.map(i => i.number)).size === items.length
    && new Set(items.map(i => i.id)).size === items.length),
})
export type Reference = z.infer<typeof entry>

export function hash(...data: unknown[]) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}

export function journalScope({ repo, root }: Repo) {
  return protect(() => {
    separate(root)
    return hash('tb.journal.v1', root, directory(root), repo)
  })
}

function location(scope: string, root?: string) {
  return join(storage(root, 'journal'), digest.parse(scope) + '.json')
}

export function readJournal(scope: string) {
  return protect(() => {
    const data = privateRecord(location(scope), record)?.data
    if (data && data.scope !== scope) throw new CliError('Local references belong to another checkout.', 'conflict')
    return { entries: data?.entries ?? [], barrier: data?.barrier }
  })
}

export function changed() {
  return new CliError('Checkout, account, local record or evidence changed. Review tb work discover again.', 'conflict')
}

function edit<T>(repo: Repo, scope: string, change: (state: ReturnType<typeof readJournal>) => T) {
  return protect(() => {
    if (journalScope(repo) !== scope) throw changed()
    const path = location(scope, repo.root)
    if (stat(path + '.lock')?.isSymbolicLink()) throw changed()
    const release = lockfile.lockSync(path, { realpath: false })
    try {
      const state = readJournal(scope)
      const result = change(state)
      const data = JSON.stringify(record.parse({ version: 1, scope, ...state }))
      if (Buffer.byteLength(data) > maxBytes) throw new CliError('Local journal full. Forget an old reference first.', 'invalid_argument')
      if (journalScope(repo) !== scope || location(scope) !== path) throw changed()
      writeFileAtomic.sync(path, data, { mode: 0o600 })
      return result
    } finally {
      release()
    }
  })
}

export function saveReference(repo: Repo, scope: string, approved: Pick<Reference, 'number' | 'goal' | 'evidence'>, previous?: string, barrier?: string) {
  return edit(repo, scope, (state) => {
    if (state.barrier !== barrier) throw changed()
    const items = state.entries
    const current = items.findIndex(item => item.number === approved.number)
    if (items[current]?.id !== previous) throw changed()
    if (current >= 0) items.splice(current, 1)
    if (items.length >= 256) throw new CliError('Local journal full. Forget an old reference first.', 'invalid_argument')
    const result = { id: randomUUID(), ...approved, confirmedAt: new Date().toISOString() }
    items.unshift(result)
    return result
  })
}

export function forgetReference(repo: Repo, id: string) {
  return edit(repo, journalScope(repo), (state) => {
    const items = state.entries
    const index = items.findIndex(item => item.id === id)
    if (index < 0) throw new CliError('No such local reference in this checkout. Check tb work journal.', 'not_found')
    items.splice(index, 1)
    // Revoke previews issued before this removal without retaining the removed PR.
    state.barrier = randomUUID()
  })
}
