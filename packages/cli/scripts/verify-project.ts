import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { getRequestListener } from '@hono/node-server'
import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
/** Local only: use the built CLI, loopback HTTPS gateway, WSS and a real Pi extension. No model turn. */
import { createServer } from 'node:https'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { TEST_ADMIN_SK } from '../../app/test/fixtures'
import { createTestApp } from '../../app/test/harness'
import { DeviceHub } from '../../server/src/deviceHub'

const exec = promisify(execFile)
const cli = process.env.TB_VERIFY_CLI_ENTRYPOINT ?? fileURLToPath(new URL('../dist/index.js', import.meta.url))
const dir = await mkdtemp(join(tmpdir(), 'tb-project-check-'))
const repo = await mkdtemp(join(dir, 'source-'))
const cert = join(dir, 'cert.pem')
const key = join(dir, 'key.pem')
const file = 'price test.cjs'
const commandPath = 'device/mac/projects/bridge'

try {
  const env = {
    PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: join(dir, 'config'),
    PI_CODING_AGENT_DIR: join(dir, 'pi'), NODE_EXTRA_CA_CERTS: cert, GIT_CONFIG_NOSYSTEM: '1',
  }
  await exec('openssl', [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1',
  ])
  await writeFile(join(repo, file), 'module.exports = n => n + 1\n')
  await writeFile(join(repo, 'price.test.cjs'), 'require(\'node:assert/strict\').equal(require(\'./price test.cjs\')(2), 4)\n')
  await writeFile(join(dir, file), 'LOCAL ONLY')
  await exec('git', ['init', '--quiet'], { cwd: repo, env })
  await exec('git', ['add', '--', file], { cwd: repo, env })

  const tb = await createTestApp()
  const hub = new DeviceHub({ store: tb.state, reclaimSec: 10, heartbeatMs: 500 })
  tb.deps.device = hub
  const server = createServer({ cert: await readFile(cert), key: await readFile(key), minVersion: 'TLSv1.3' },
    getRequestListener(tb.app.fetch))
  hub.attach(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const baseUrl = 'https://127.0.0.1:' + address.port

  let device: ReturnType<typeof spawn> | undefined
  try {
    const config = (sk: string) => ({ ...env, TB_BASE_URL: baseUrl, TB_SK: sk })
    const deviceHome = await mkdtemp(join(dir, 'device-'))
    const unpaired = { ...env, HOME: deviceHome, XDG_CONFIG_HOME: join(deviceHome, 'config') }
    const execute = async (args: string[], environment: NodeJS.ProcessEnv) => {
      const { stdout } = await exec(process.execPath, [cli, ...args, '--json'], {
        cwd: dir, env: environment, timeout: 40_000,
      })
      return JSON.parse(stdout)
    }
    const admin = (args: string[]) => execute(args, config(TEST_ADMIN_SK))
    const issue = (...args: string[]) => admin(['sk', 'create', ...args])
    const reviewer = (name: string) => issue('--owner', 'agent:reviewer', '--scope', commandPath + ':read,call',
      '--scope', 'system/agent/' + name + ':register')
    const actor = await reviewer('reviewer')
    const observer = await reviewer('standby')
    const run = (args: string[], sk = actor.secret) => execute(args, config(sk))
    const start = (id: string, args: string[], environment: NodeJS.ProcessEnv) => {
      const child = spawn(process.execPath, [cli, 'connect', ...args, '--device-id', id],
        { cwd: dir, env: environment, stdio: ['ignore', 'pipe', 'pipe'] })
      device = child
      return child
    }
    const waitFor = async (stream: NodeJS.ReadableStream, pattern: RegExp) => {
      const lines = createInterface({ input: stream, signal: AbortSignal.timeout(15_000) })
      for await (const line of lines) {
        const match = pattern.exec(line)
        if (match) return match[1]
      }
      throw new Error('Device did not report ' + pattern.source)
    }
    const stop = async () => {
      assert(device)
      const ended = once(device, 'exit', { signal: AbortSignal.timeout(5000) })
      device.kill('SIGINT')
      await ended
      device = undefined
    }

    // Keep legacy SK registration covered independently of the new default.
    const manual = await issue('--owner', 'device:manual', '--scope', 'device/manual/**:register', '--register-path', 'device/manual')
    await run(['login', '--profile', 'device'], manual.secret)
    await waitFor(start('manual', ['--allow', 'echo'], config(manual.secret)).stdout, /^connected manual -> device\/manual$/)
    await stop()

    // A fresh machine has neither a profile nor any TB_* variables. The public code alone goes to the administrator.
    const initial = start('mac', [baseUrl], unpaired)
    const code = await waitFor(initial.stderr, /tb device approve ([A-Z2-9]{4}-[A-Z2-9]{4})$/)
    assert(code)
    const review = await admin(['device', 'inspect', code])
    assert.equal(review.deviceId, 'mac')
    assert.equal(review.status, 'pending')
    assert(!('deviceCode' in review || 'secret' in review || 'ttlSeconds' in review))
    const approved = await admin(['device', 'approve', code, '--yes'])
    assert.equal(approved.requestId, review.requestId)
    assert.equal(approved.status, 'approved')
    await waitFor(initial.stdout, /^connected mac -> device\/mac$/)
    const tree = await admin(['tree', 'device/mac'])
    assert.equal(tree.kind, 'directory')
    assert.deepEqual(tree.children ?? [], [])
    assert.equal((await admin(['device', 'inspect', code])).status, 'consumed')
    await stop()

    // The registration is used only for connecting. A personal login resolves the recipient.
    const recipient = ['--device-id', 'mac', '--to', actor.key.id]
    // An administrator sees both keys with this owner. Only the authenticated
    // reviewer sees its one self-reference. The grant is persisted by UUID.
    assert.equal((await admin(['discover', 'agent://reviewer'])).state, 'ambiguous')
    await run(['agent', 'register', 'reviewer'])
    await run(['agent', 'register', 'standby'], observer.secret)
    const deviceUser = { ...unpaired, TB_BASE_URL: baseUrl, TB_SK: actor.secret }
    const shared = await execute(['share', repo, '--name', 'bridge', '--device-id', 'mac', '--to', 'agent://reviewer',
      '--edit', '--git-diff', '--node-test', '--yes'], deviceUser)
    assert.equal(shared.grant.keyId, actor.key.id)
    const projectDevice = start('mac', ['--projects'], unpaired)
    await waitFor(projectDevice.stdout, /^connected mac -> device\/mac$/)
    await run(['login', '--profile', 'reviewer'])
    const matches = await run(['discover', 'bridge', '--project', '--exact'])
    assert.equal(matches.state, 'found')
    assert.equal(matches.items[0].path, commandPath)
    assert.equal(matches.items[0].uri, 'context://bridge')
    assert.equal((await run(['assistant', 'name', 'list_calendars', 'get_free_busy'])).source, 'local')
    const info = await run(['project', 'info', 'bridge'])
    assert.equal(info.binding, (await run(['project', 'info', 'device://mac/projects/bridge'])).binding)
    const { binding } = info
    assert(binding && info.editable)
    const denied = async (args: string[], sk = actor.secret) => {
      await assert.rejects(run(args, sk), (error: { stdout: string }) =>
        JSON.parse(error.stdout).code === 'permission_denied')
    }
    // Sharing the task and knowing the gateway path do not substitute for the device's grant.
    const sendReview = (agent: string, revision: string) => admin(['delegate', 'agent://' + agent,
      'Check the change and test result', '--reference', 'context://bridge', '--revision', revision])
    const observerTask = await sendReview('standby', 'initial')
    assert.equal((await run(['task', 'get', observerTask.id], observer.secret)).state, 'pending')
    await denied(['project', 'info', commandPath], observer.secret)
    await admin(['task', 'cancel', observerTask.id])
    const call = (cmd: string, args: object) => ['call', commandPath + '/' + cmd, JSON.stringify({ binding, ...args })]
    assert.equal((await run(call('grep', { pattern: 'n + 1', literal: true }))).matches[0].path, file)
    const { version } = await run(call('read', { path: file }))
    await run(call('edit', { path: file, version, edits: [{ oldText: 'n + 1', newText: 'n + 2' }] }))
    const { version: revision } = await run(call('read', { path: file }))
    assert.notEqual(revision, version)
    const assignment = await sendReview('reviewer', revision)
    const session = ['--session-file', join(dir, 'window.json')]
    await run(['agent', 'open', 'reviewer', ...session])
    const claimed = await run(['task', 'claim', assignment.id, ...session])
    assert.equal(claimed.version, (await run(call('read', { path: file }))).version)
    assert.equal(claimed.reference, 'context://bridge')
    assert.match((await run(call('run', { command: 'git diff --stat' }))).stdout, /1 file changed/)
    assert.equal((await run(call('run', { command: 'node --test' }))).exitCode, 0)
    assert.equal(await readFile(join(dir, file), 'utf8'), 'LOCAL ONLY')
    assert.equal((await run(['project', 'open', 'context://bridge', '--check'])).ok, true)
    // Exercise real Pi user_bash routing without any model or API account, including a live revoke.
    const host = spawn('pi', [
      '--mode', 'rpc', '--offline', '--no-builtin-tools', '--no-extensions', '--no-mcp', '--no-skills',
      '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-approve', '--no-session',
      '-e', join(dirname(cli), 'project-pi.js'),
    ], {
      env: { ...env, TB_PROJECT_READY_FD: '3', TB_PROJECT_PATH: commandPath },
      cwd: dir, stdio: ['pipe', 'pipe', 'inherit', 'pipe', 'pipe'],
    })
    const deadline = AbortSignal.timeout(30_000)
    try {
      const [, , , status, secret] = host.stdio
      assert(status && secret && 'end' in secret)
      const ack = once(status, 'data', { signal: deadline })
      secret.end(JSON.stringify({ baseUrl, sk: actor.secret, binding }))
      assert.equal((await ack)[0].toString(), 'ready\n')
      const messages = createInterface({ input: host.stdout, signal: deadline })[Symbol.asyncIterator]()
      const bash = async (id: string, command: string) => {
        host.stdin.write(JSON.stringify({ id, type: 'bash', command }) + '\n')
        while (true) {
          const line = await messages.next()
          assert(!line.done, 'Pi closed before responding to ' + id)
          const message = JSON.parse(line.value)
          if (message.type === 'response' && message.id === id) return message
        }
      }
      const diff = await bash('diff', 'git diff --stat')
      assert.equal(diff.success, true)
      assert.match(diff.data.output, /1 file changed/)
      const report = diff.data.output.trim()
      await run(['task', 'complete', assignment.id, report, ...session])
      await run(['agent', 'close', ...session])
      const returned = await admin(['task', 'get', assignment.id])
      assert.equal(returned.report, report)
      assert.equal(returned.version, revision)
      assert.equal((await bash('deny', 'pwd')).success, false)
      await execute(['share', 'revoke', 'bridge', ...recipient], unpaired)
      assert.equal((await bash('revoked', 'git diff --stat')).success, false)
    } finally {
      host.kill('SIGKILL')
    }
    await denied(call('read', { path: file }))
    // Revocation also closes an idle connection, without a subsequent project request.
    const keys = await admin(['sk', 'list'])
    const pairedKey = keys.items.find((key: { owner: string }) => key.owner === 'device:mac')
    assert(pairedKey)
    const closed = once(projectDevice, 'exit', { signal: AbortSignal.timeout(5000) })
    await admin(['sk', 'disable', pairedKey.id])
    assert.equal((await closed)[0], 1)
    device = undefined
    console.log('PASS: discovery, agent URI, short project name, local naming, pairing, HTTPS/WSS, Pi, read/grep/edit, Git, test, delegated report, revoke, idle disconnect')
  } finally {
    device?.kill()
    await hub.close()
    server.closeAllConnections()
    server.close()
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
