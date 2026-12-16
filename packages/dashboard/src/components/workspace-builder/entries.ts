import { formatResourceUri } from '@tool-bridge/sdk/client'
import { type Connection, getHelp, invoke, withClient } from '@/lib/api'
import { type Candidate, checkMatch, exactInput, publicUri } from './resources'

interface Entry {
  directory: boolean
  row: Candidate
}

export interface Entries {
  cursor?: string
  items: Entry[]
}

function visibleEntries(value: unknown, parent: Candidate, folder: string, sk: string): Entries {
  if (!value || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items)) throw new Error()
  const cursor = 'cursor' in value ? value.cursor : undefined
  if (cursor !== undefined && (typeof cursor !== 'string' || !cursor)) throw new Error()
  const prefix = 'node://' + parent.hit.path + '/'
  const items = new Map<string, Entry>()
  for (const item of value.items) {
    if (typeof item?.uri !== 'string' || !item.uri.startsWith(prefix)) continue
    const relative = item.uri.slice(prefix.length)
    const directory = relative.endsWith('/')
    if (!directory && item.contentType === 'application/x-directory') continue
    const selector = directory ? relative.slice(0, -1) : relative
    if (!selector || selector.length > 512 || (folder && !selector.startsWith(folder + '/'))) continue
    // Node URIs contain raw entry paths. The SDK rejects traversal, encoded
    // separators and empty segments. Never resolve paths through URL().
    try {
      const uri = formatResourceUri('context', parent.hit.name, selector)
      if (!publicUri(uri, sk)) continue
      const hit = { ...parent.hit, uri, selector }
      items.set(relative, { directory, row: { hit, uri, reason: '' } })
    } catch {
      continue
    }
  }
  return { items: Array.from(items.values()), cursor }
}

export async function listEntries(conn: Connection, row: Candidate, folder: string, cursor: string | undefined, signal: AbortSignal) {
  const { hit } = row
  const path = hit.path
  if (row.reason || !path || hit.kind !== 'context' || hit.project || hit.selector !== undefined) throw new Error()
  const exact = await withClient(conn, client => client.discover(exactInput(row.uri), { signal }))
  if (signal.aborted || checkMatch(row, exact, conn.sk)) throw new Error()

  // A name alone cannot establish the command's target or its permissions.
  const help = await getHelp(conn, path, signal)
  const commands = help.cmds.filter(cmd => cmd.name === 'list' || cmd.path === '/' + path + '/list')
  const list = commands[0]
  if (signal.aborted || help.node.kind !== 'context' || help.node.path !== path
    || commands.length !== 1 || !list || list.name !== 'list' || list.path !== '/' + path + '/list'
    || list.scope !== 'read' || list.effect !== 'read' || list.confirm || list.delivery === 'mailbox') throw new Error()

  const result = await invoke(conn, path + '/list', {
    path: folder, opts: { limit: 30, cursor },
  }, 'json', { signal })
  if (signal.aborted || result.delivery === 'mailbox') throw new Error()
  return visibleEntries(result.json, row, folder, conn.sk)
}
