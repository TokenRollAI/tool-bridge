/** Real CLI processes, isolated HTTPS gateway, no external credentials or model calls.
 * Set TB_VERIFY_CLI_ENTRYPOINT to an installed CLI's absolute dist/index.js path
 * to verify its package instead of the workspace build.
 */
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { getRequestListener } from '@hono/node-server'
import { SKRegistryStore } from '@tool-bridge/core'
import { execFile } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import { createServer } from 'node:https'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { createTestApp } from '../../app/test/harness'

const exec = promisify(execFile)
const cli = process.env.TB_VERIFY_CLI_ENTRYPOINT ?? fileURLToPath(new URL('../dist/index.js', import.meta.url))
assert(isAbsolute(cli) && (await stat(cli)).isFile(), 'Expected an absolute path to the CLI entry point')
const dir = await mkdtemp(join(tmpdir(), 'tb-collaboration-check-'))

try {
  const cert = join(dir, 'cert.pem')
  const key = join(dir, 'key.pem')
  const env = { PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: join(dir, 'config'), NODE_EXTRA_CA_CERTS: cert }
  await exec('openssl', [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1',
  ], { env })
  const tb = await createTestApp()
  const keys = new SKRegistryStore(tb.state)
  const pattern = 'system/agent/reviewer'
  const now = new Date().toISOString()
  const sender = await keys.write({ owner: 'user:sender', scopes: [{ pattern, actions: ['read', 'call'] }] }, now)
  // A distinct login name prevents mistaking the legacy agent:<owner> alias for registration.
  const receiver = await keys.write({ owner: 'user:receiver', scopes: [{ pattern, actions: ['register'] }] }, now)
  let creates = 0
  const server = createServer({ cert: await readFile(cert), key: await readFile(key), minVersion: 'TLSv1.3' },
    getRequestListener(async (request) => {
      const result = await tb.app.fetch(request)
      if (new URL(request.url).pathname === '/~tasks/create' && ++creates === 1 && result.ok) {
        // The gateway committed the task. Lose its receipt, without changing the state or the SDK.
        await result.body?.cancel()
        return new Response('{', { headers: { 'content-type': 'application/json' } })
      }
      return result
    }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert(address && typeof address !== 'string')
    const config = (sk: string) => ({ ...env, TB_BASE_URL: 'https://127.0.0.1:' + address.port, TB_SK: sk })
    const send = config(sender.secret)
    const receive = config(receiver.secret)
    const windows = ['a', 'b'].map(name => ({ ...receive, TB_AGENT_SESSION_FILE: join(dir, name + '.json') }))
    const credentials = [sender.secret, receiver.secret]
    async function invoke(environment: NodeJS.ProcessEnv, args: string[]) {
      const { stdout, stderr, exit } = await exec(process.execPath, [cli, ...args, '--json'], {
        cwd: dir, env: environment, timeout: 15_000,
      }).then(result => ({ ...result, exit: 0 }), (error) => {
        if (error.code !== 1) throw new Error('CLI process failed to execute')
        return { stdout: String(error.stdout), stderr: String(error.stderr), exit: 1 }
      })
      if (args[1] === 'open' && exit === 0) {
        const file = environment.TB_AGENT_SESSION_FILE!
        if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600)
        const { session } = JSON.parse(await readFile(file, 'utf8'))
        assert(typeof session.token === 'string' && session.token.length > 0)
        credentials.push(session.token)
      }
      assert(!credentials.some(secret => (stdout + stderr).includes(secret)), 'A credential appeared in CLI output')
      const reply = JSON.parse(stdout)
      assert.equal(exit, reply.ok === false ? 1 : 0, 'Unexpected CLI exit status')
      return reply
    }
    const run = async (environment: NodeJS.ProcessEnv, ...args: string[]) => {
      const reply = await invoke(environment, args)
      assert.notEqual(reply.ok, false, `${args[0]} failed (${reply.code})`)
      return reply
    }

    const name = 'reviewer'
    const to = 'agent://reviewer'
    assert.equal((await run(send, 'discover', to)).state, 'not_found')
    const agent = await run(receive, 'agent', 'register', name, '--description', '评审测试')
    assert.equal(agent.keyId, receiver.key.id)
    const found = await run(send, 'discover', to)
    assert.equal(found.state, 'found')
    assert.equal(found.items[0].agentId, agent.id)
    assert.equal(found.items[0].presence, 'offline')
    assert.equal((await invoke(send, ['agent', 'register', name])).code, 'permission_denied')

    const submit = ['delegate', to, '核查价格计算', '--reference', 'context://bridge', '--revision', 'a1b2c3']
    const lost = await invoke(send, submit)
    assert.equal(lost.outcome, 'unknown')
    assert.equal(creates, 1)
    const sent = await run(send, 'task', 'ls', '--box', 'sent')
    assert.equal(sent.items.length, 1)
    assert.equal(lost.requestId, sent.items[0].requestId)
    const replay = [...submit, '--request-id', lost.requestId]
    const task = await run(send, ...replay)
    assert.equal(task.id, sent.items[0].id)
    assert.equal(task.state, 'pending')
    assert.equal(task.version, 'a1b2c3')
    assert.equal(task.recipientId, agent.id)
    assert.equal((await invoke(send, ['delegate', to, '不同的要求', '--request-id', task.requestId])).code, 'conflict')
    assert.deepEqual((await run(receive, 'task', 'ls')).items, [task])

    const watch = ['agent', 'watch', name, '--once']
    assert.deepEqual(await run(receive, ...watch), { type: 'task.pending', ids: [task.id], more: false })
    assert.equal((await run(receive, 'task', 'get', task.id)).state, 'pending')

    const sessions = []
    for (const window of windows) sessions.push(await run(window, 'agent', 'open', name))
    assert.notEqual(sessions[0].sessionId, sessions[1].sessionId)
    const online = (await run(send, 'agent', 'ls', '--name', name)).items[0]
    assert.equal(online.presence, 'online')
    assert.equal(online.sessions.length, 2)
    const claims = await Promise.all(windows.map(window => invoke(window, ['task', 'claim', task.id])))
    assert.equal(claims.filter(c => c.state === 'claimed').length, 1)
    const winner = claims.findIndex(c => c.state === 'claimed')
    const other = 1 - winner
    assert.equal(claims[other].code, 'conflict')
    assert.equal(claims[winner].claimantId, sessions[winner].sessionId)
    const first = windows[winner]!
    const second = windows[other]!
    assert.equal((await invoke(second, ['task', 'complete', task.id, 'wrong window'])).code, 'conflict')
    assert.equal((await run(first, 'agent', 'heartbeat')).sessionId, sessions[winner].sessionId)
    const report = '已核对 a1b2c3。\n'
    await writeFile(join(dir, 'report.md'), report)
    const done = await run(first, 'task', 'complete', task.id, '--report-file', 'report.md')
    assert.equal(done.state, 'completed')
    assert.equal(done.report, report)
    assert.deepEqual(await run(send, 'task', 'get', task.id), done)
    assert.deepEqual(await run(send, ...replay), done)

    const targeted = await run(send, 'delegate', sessions[winner].uri, '只允许原窗口领取')
    assert.deepEqual((await run(receive, ...watch)).ids, [])
    assert.deepEqual((await run(second, ...watch)).ids, [])
    assert.deepEqual((await run(first, ...watch)).ids, [targeted.id])
    assert.equal((await invoke(second, ['task', 'claim', targeted.id])).code, 'not_found')
    await run(first, 'task', 'claim', targeted.id)
    assert.equal((await run(first, 'task', 'decline', targeted.id, '无目录授权')).state, 'declined')
    const pending = await run(send, 'delegate', to, '可取消', '--request-id', randomUUID())
    assert.equal((await run(send, 'task', 'cancel', pending.id)).state, 'cancelled')
    const interrupted = await run(send, 'delegate', to, '核查已执行的工作')
    await run(first, 'task', 'claim', interrupted.id)
    assert.equal((await run(first, 'agent', 'close')).closed, true)
    assert.equal((await run(send, 'task', 'get', interrupted.id)).state, 'needs_review')
    assert.equal((await invoke(second, ['task', 'claim', interrupted.id])).code, 'conflict')
    assert.equal((await run(second, 'agent', 'close')).closed, true)
    assert.equal((await run(send, 'discover', to)).items[0].presence, 'offline')
    console.log('PASS: HTTPS, registration, offline delegation, inbox hints, lost receipt recovery, two-window claim, report, decline, cancel, needs_review')
  } finally {
    server.closeAllConnections()
    server.close()
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
