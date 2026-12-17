import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import type { LocalPage, LocalSignal, Source } from './types'
import { CliError } from '../cliError'

const limit = 1000
const indexes = {
  codex: { dirs: ['.codex'], file: 'state_5.sqlite', table: 'threads' },
  agy: { dirs: ['.gemini', 'antigravity-cli'], file: 'conversation_summaries.db', table: 'conversation_summaries' },
}

type Row = Record<string, unknown>
interface Database {
  close(): void
  exec(sql: string): void
  prepare(sql: string): { all(...args: (number | string)[]): Row[] }
}

function unavailable() {
  return new CliError('Cannot read local session metadata. Check index compatibility and permissions.', 'unavailable')
}

// Resolve the runtime before checking the files. Keep both native bindings out of CLI startup.
async function reader(): Promise<(uri: string) => Database> {
  if (process.versions.bun) {
    const module = 'bun:sqlite'
    const { Database } = await import(module)
    return uri => new Database(uri, { readonly: true })
  }
  // tsup strips the node: prefix from literal imports, leaving a bare "sqlite" package.
  const module = 'node:sqlite'
  const { DatabaseSync }: typeof import('node:sqlite') = await import(module)
  return uri => new DatabaseSync(uri, { readOnly: true, allowExtension: false })
}

function snapshot(home: string, source: Source) {
  const { dirs, file } = indexes[source]
  const uid = process.getuid?.()
  if (uid === undefined || !isAbsolute(home)) throw unavailable()
  let path = home
  for (const dir of ['', ...dirs]) {
    path = join(path, dir)
    const info = lstatSync(path)
    if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o002)) throw unavailable()
  }
  path = join(path, file)
  const info = lstatSync(path, { bigint: true })
  if (!info.isFile() || info.nlink !== 1n || info.uid !== BigInt(uid) || (info.mode & 0o002n) || !info.size) throw unavailable()
  // Even SQLITE_OPEN_READONLY can create sidecars. Only use a live read
  // transaction with an existing pair. immutable would ignore committed WAL rows.
  function sidecar(suffix: string) {
    const side = lstatSync(path + suffix, { throwIfNoEntry: false })
    if (side && (!side.isFile() || side.nlink !== 1 || side.uid !== uid || (side.mode & 0o002))) throw unavailable()
    return side
  }
  const wal = sidecar('-wal')
  const shm = sidecar('-shm')
  if (sidecar('-journal')?.size || (wal?.size && !shm)) throw unavailable()
  const mode = wal && shm ? '?mode=ro' : '?mode=ro&immutable=1'
  return { uri: pathToFileURL(path).href + mode, info }
}

// Check schema metadata before preparing any query against the supplied relation.
// Views, virtual tables and generated columns could redirect a read to other data.
function checkTable(db: Database, table: string) {
  const [entry] = db.prepare(`SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=? AND rootpage>0`).all(table)
  if (!entry || db.prepare(`PRAGMA main.table_list('${table}')`).all()[0]?.type !== 'table'
    || db.prepare(`PRAGMA main.table_xinfo('${table}')`).all().some(column => column.hidden !== 0)) throw unavailable()
}

// Bound bytes before sorting or crossing the native boundary. Keep invalid
// values (integer 0) distinct from absent ones (NULL).
function bounded(column: string, bytes: number) {
  return `CASE WHEN typeof(${column})='text' AND octet_length(${column}) <= ${bytes}
                    AND instr(${column},char(0))=0 THEN ${column}
               WHEN typeof(${column})!='null' THEN 0 END`
}

const codex = `
  SELECT ${bounded('id', 512)} AS signalId, updated_at * 1000 AS updatedAt,
         ${bounded('git_origin_url', 4096)} AS origin, ${bounded('git_branch', 1024)} AS branch,
         ${bounded('title', 8192)} AS title
    FROM main.threads NOT INDEXED
   WHERE ${bounded('cwd', 16384)} COLLATE BINARY = ?
     AND typeof(updated_at)='integer'`

// SQLite rounds subsecond timestamps to milliseconds. Preserve the lower bound
// exactly for fractional seconds with more than three digits.
const agy = `
  SELECT ${bounded('conversation_id', 512)} AS signalId,
         unixepoch(substr(stamp, 1, 19)) * 1000 +
           CASE WHEN substr(stamp,20,1)='.' THEN CAST(substr(substr(stamp,21,length(stamp)-26)||'000',1,3) AS INTEGER)
                ELSE 0 END AS updatedAt,
         NULL AS origin, NULL AS branch, ${bounded('title', 8192)} AS title
    FROM (SELECT conversation_id, title, ${bounded('workspace_uris', 65536)} AS uris,
                 ${bounded('last_modified_time', 48)} AS stamp FROM main.conversation_summaries NOT INDEXED)
   WHERE CASE WHEN json_valid(uris) THEN json_array_length(uris)=1 AND json_type(uris,'$[0]')='text'
              AND json_extract(uris,'$[0]') COLLATE BINARY = ? END
     AND substr(stamp,-6)='+00:00'
     AND datetime(substr(stamp,1,19), '+0 seconds')=replace(substr(stamp,1,19),'T',' ')
     AND (length(stamp)=25 OR (length(stamp)>26 AND substr(stamp,20,1)='.'
          AND substr(stamp,21,length(stamp)-26) NOT GLOB '*[^0-9]*'))`

function page(db: Database, source: Source, root: string, since: number, until: number): LocalPage {
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN')
  checkTable(db, indexes[source].table)
  const rows = db.prepare(`
    SELECT signalId, updatedAt, origin, branch, title FROM (${source === 'codex' ? codex : agy})
     WHERE typeof(signalId)='text' AND signalId <> '' AND updatedAt BETWEEN ? AND ?
     ORDER BY updatedAt DESC, signalId COLLATE BINARY LIMIT ${limit + 1}
  `).all(source === 'codex' ? root : pathToFileURL(root).href, since, until)
  const items = rows.slice(0, limit).map(({ signalId, updatedAt, origin, branch, title }) => {
    if (typeof signalId !== 'string' || typeof updatedAt !== 'number' || !Number.isSafeInteger(updatedAt)) throw unavailable()
    const item: LocalSignal = { source, id: signalId, updatedAt }
    // A missing origin or title could conceal a conflict and allow a false match.
    if (origin === 0 || branch === 0 || title === 0) return item
    if (typeof origin === 'string') item.origin = origin
    if (typeof branch === 'string') item.branch = branch
    if (typeof title === 'string') item.title = title
    return item
  })
  return { items, more: rows.length > limit }
}

export async function readLocal(source: Source, root: string, since: number, home = homedir(), until = Date.now()): Promise<LocalPage> {
  try {
    if (!isAbsolute(root) || !Number.isSafeInteger(since)) throw unavailable()
    const open = await reader()
    const { uri, info } = snapshot(home, source)
    const db = open(uri)
    try {
      const result = page(db, source, root, since, until)
      const { info: after, uri: current } = snapshot(home, source)
      if (current !== uri) throw unavailable()
      if (info.dev !== after.dev || info.ino !== after.ino || info.ctimeNs !== after.ctimeNs) throw unavailable()
      return result
    } finally {
      db.close()
    }
  } catch {
    throw unavailable()
  }
}
