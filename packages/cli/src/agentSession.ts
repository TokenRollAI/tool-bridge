import { type AgentSession, parseAgentSession, type SessionProof, sessionProofOf } from '@tool-bridge/sdk/client'
import { lstatSync, mkdirSync, readFileSync, type Stats, unlinkSync } from 'node:fs'
import writeFileAtomic from 'write-file-atomic'
import { dirname, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import lockfile from 'proper-lockfile'
import { z } from 'zod/v4'
import type { deviceApiTarget } from './pairingCredentials'
import { CliError, withClient } from './http'

type Account = ReturnType<typeof deviceApiTarget>
const kind = 'tool-bridge.agent-session.v1'
const savedSession = z.strictObject({
  kind: z.literal(kind),
  origin: z.string(),
  identity: z.string().length(64),
  session: z.unknown(),
})

// Recognize only our own private file, including if a user accidentally places
// it inside a shared project. Ordinary JSON files never need to be parsed.
export function isAgentSessionFile(text: string): boolean {
  if (!text.includes(kind)) return false
  try {
    return savedSession.safeParse(JSON.parse(text)).success
  } catch {
    return false
  }
}

function scope(target: Account) {
  if (!target.sk) throw new CliError('Log in to this gateway first.', 'permission_denied')
  return {
    kind, origin: target.baseUrl,
    identity: createHash('sha256').update(target.sk).digest('hex'),
  }
}

function checkPrivate(stat: Stats, directory: boolean) {
  if ((directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size > 8192)
    || (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))) {
    throw new CliError('Use a private session directory (0700) and a regular, private file (0600).', 'permission_denied')
  }
}

// One path per receiving window. Keep the same path locked across the request
// so a concurrent heartbeat cannot resurrect a closed session.
async function locked<T>(path: string | undefined, create: boolean, fn: (file: string) => Promise<T>): Promise<T> {
  const requested = path ?? process.env.TB_AGENT_SESSION_FILE
  if (!requested?.trim() || requested === '-') {
    throw new CliError('Set --session-file or TB_AGENT_SESSION_FILE to a private file for this window.', 'invalid_argument')
  }
  const file = resolve(requested)
  const dir = dirname(file)
  try {
    if (create) mkdirSync(dir, { recursive: true, mode: 0o700 })
    checkPrivate(lstatSync(dir), true)
    const release = await lockfile.lock(file, { realpath: false })
    try {
      return await fn(file)
    } finally {
      await release()
    }
  } catch (error) {
    if (error instanceof CliError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ELOCKED') {
      throw new CliError('Another operation is using this session file.', 'conflict')
    }
    throw new CliError('Cannot access the private session file. Check its path, contents and permissions.', 'unavailable')
  }
}

function existing(file: string) {
  try {
    const stat = lstatSync(file)
    checkPrivate(stat, false)
    return stat
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
}

function assertUnchanged(file: string, before?: Stats) {
  checkPrivate(lstatSync(dirname(file)), true)
  const after = existing(file)
  if (after?.ino !== before?.ino || after?.dev !== before?.dev || after?.ctimeMs !== before?.ctimeMs) {
    throw new CliError('Session file changed. Inspect tb agent ls before continuing.', 'conflict')
  }
}

function save(file: string, target: Account, session: AgentSession) {
  try {
    writeFileAtomic.sync(file, JSON.stringify({ ...scope(target), session }), { mode: 0o600 })
  } catch {
    throw new CliError('Gateway accepted the session but saving it failed. Check tb agent ls before opening another.', 'unavailable')
  }
  const { name, sessionId, expiresAt } = session
  return { name, sessionId, expiresAt, uri: `session://${name}/${sessionId}` }
}

export function openSession(target: Account, path: string | undefined, name: string) {
  return locked(path, true, async (file) => {
    if (existing(file)) throw new CliError('Session file exists. Use a separate file for each window.', 'conflict')
    const session = await withClient(target, client => client.agents.open({ name }))
    assertUnchanged(file)
    return save(file, target, session)
  })
}

function readProof(file: string, target: Account) {
  const stat = existing(file)
  if (!stat) throw new CliError('Session file missing. Open a session with tb agent open.', 'not_found')
  const record = savedSession.parse(JSON.parse(readFileSync(file, 'utf8')))
  const current = scope(target)
  if (record.origin !== current.origin || record.identity !== current.identity) {
    throw new CliError('This session belongs to another gateway or login.', 'permission_denied')
  }
  const proof = sessionProofOf(parseAgentSession(record.session))
  return { stat, proof }
}

// Long-running subscribers and Pi must not hold the lock used by claim, heartbeat and close.
export function readSessionProof(target: Account, file?: string) {
  return locked(file, false, async path => readProof(path, target).proof)
}

export function withSession<T>(
  target: Account, path: string | undefined, fn: (session: SessionProof, file: string, stat: Stats) => Promise<T>,
) {
  return locked(path, false, async (file) => {
    const { stat, proof } = readProof(file, target)
    const result = await fn(proof, file, stat)
    if (JSON.stringify(result).includes(proof.token)) {
      throw new CliError('Refusing to display a response containing a session credential.', 'unavailable')
    }
    return result
  })
}

export function renewSession(target: Account, path?: string) {
  return withSession(target, path, async (proof, file, stat) => {
    const renewed = await withClient(target, client => client.agents.heartbeat(proof))
    assertUnchanged(file, stat)
    return save(file, target, renewed)
  })
}

export function closeSession(target: Account, path?: string) {
  return withSession(target, path, async (proof, file, stat) => {
    const result = await withClient(target, client => client.agents.close(proof))
    assertUnchanged(file, stat)
    unlinkSync(file)
    return result
  })
}
