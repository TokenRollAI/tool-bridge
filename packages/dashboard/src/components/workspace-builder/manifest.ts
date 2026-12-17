import { type Connection, withClient } from '@/lib/api'
import { candidates, exactInput, limit, publicUri, validWorkspace } from './resources'

export interface Draft {
  resources: string[]
  workspace: string
}

// Accept the Dashboard's JSON subset only. Its names and canonical URIs
// have no literal whitespace or escapes. Round-trip to reject duplicate keys.
export async function readDraft(file: File, sk: string): Promise<Draft> {
  if (!file.size || file.size > 16 * 1024) throw new Error()
  const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  const data = JSON.parse(source)
  if (data?.version !== 1 || Object.keys(data).length !== 3 || typeof data.workspace !== 'string'
    || !validWorkspace(data.workspace, sk) || !Array.isArray(data.resources)
    || !data.resources.length || data.resources.length > limit
    || new Set(data.resources).size !== data.resources.length
    || source.replace(/\s/g, '') !== JSON.stringify(data)) throw new Error()
  for (const uri of data.resources) {
    if (typeof uri !== 'string' || publicUri(uri, sk) !== uri) throw new Error()
    exactInput(uri)
  }
  return { workspace: data.workspace, resources: data.resources }
}

export async function verifySource(conn: Connection, uri: string, signal: AbortSignal) {
  const page = await withClient(conn, client => client.discover(exactInput(uri), { signal }))
  if (page.partial || page.state !== 'found' || page.items.length !== 1) throw new Error()
  const match = candidates(page, conn.sk)[0]
  if (!match || match.reason || match.uri !== uri) throw new Error()
  return match.hit
}
