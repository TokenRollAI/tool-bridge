import { dirname, join } from 'node:path'
import { unlinkSync } from 'node:fs'
import { z } from 'zod/v4'
import { type ActivityHistory, type HistoryDetails, historyDetails, type HistoryEvent, historyEvent } from './historyTypes'
import { hash, readPrivate, storage, storageError, withActivityLock, writePrivate } from './store'

const capacity = 4096
const maxBytes = 2 * 1024 * 1024
const maxAge = 30 * 24 * 60 * 60 * 1000
const record = z.strictObject({
  workspace: z.string(),
  truncated: z.boolean(),
  // Bound the array before creating validation errors for individual events.
  events: z.array(z.unknown()).max(capacity).pipe(z.array(historyEvent)),
})

function location(snapshot: string, workspace: string) {
  return join(dirname(snapshot), `history-${workspace}.json`)
}

function load(path: string, workspace: string, writing: boolean) {
  const raw = readPrivate(path, maxBytes, writing)
  if (raw === undefined) return
  const data = record.parse(JSON.parse(raw))
  if (data.workspace !== workspace) throw storageError()
  return data
}

function retained(data: ActivityHistory | undefined, now: number): ActivityHistory {
  if (!data) return { events: [], truncated: false }
  const events = data.events.filter(event => Date.parse(event.updatedAt) >= now - maxAge)
  return { events, truncated: data.truncated || events.length !== data.events.length }
}

export function readHistory(label: string): ActivityHistory {
  try {
    const snapshot = storage('read')
    const workspace = hash(label)
    return retained(snapshot ? load(location(snapshot, workspace), workspace, false) : undefined, Date.now())
  } catch {
    throw storageError()
  }
}

// Called only inside the snapshot lock. Preserve insertion order for timestamp ties.
export function prepareHistory(
  snapshot: string, workspace: string, details: HistoryDetails, row: Pick<HistoryEvent, 'session' | 'terminal' | 'state' | 'updatedAt'>,
) {
  const path = location(snapshot, workspace)
  const next = historyEvent.parse({ ...historyDetails.parse(details), ...row })
  const data = { workspace, ...retained(load(path, workspace, true), Date.parse(next.updatedAt)) }
  data.events.unshift(next)
  if (data.events.length > capacity) {
    data.events.pop()
    data.truncated = true
  }
  let json = JSON.stringify(data)
  let bytes = Buffer.byteLength(json)
  if (bytes > maxBytes) {
    // Include envelope, UTF-8, escaping and commas. Only serialize the whole
    // snapshot once more, regardless of how many old events must be dropped.
    if (!data.truncated) bytes-- // false -> true
    data.truncated = true
    do {
      if (data.events.length === 1) throw storageError()
      bytes -= Buffer.byteLength(JSON.stringify(data.events.pop())) + 1
    } while (bytes > maxBytes)
    json = JSON.stringify(data)
  }
  return () => writePrivate(path, json, maxBytes)
}

// Count all physically removed events, including expired ones. sessions.json stays intact.
export async function clearHistory(label: string): Promise<number> {
  return await withActivityLock('write', (snapshot) => {
    const workspace = hash(label)
    const path = location(snapshot, workspace)
    const data = load(path, workspace, true)
    if (!data) return 0
    unlinkSync(path)
    return data.events.length
  }) ?? 0
}
