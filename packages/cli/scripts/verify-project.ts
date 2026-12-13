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
const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url))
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
  const hub = new DeviceHub({ store: tb.state, reclaimSec: 10 })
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
    const execute = async (args: string[], sk: string) => {
      const { stdout } = await exec(process.execPath, [cli, ...args, '--json'], {
        cwd: dir, env: config(sk), timeout: 40_000,
      })
      return JSON.parse(stdout)
    }
    // Exercise the two least-privilege keys from the user guide, including the actual CLI parser.
    const issue = (...args: string[]) => execute(['sk', 'create', ...args], TEST_ADMIN_SK)
    const reviewer = () => issue('--owner', 'agent:reviewer', '--scope', commandPath + ':read,call')
    const actor = await reviewer()
    const observer = await reviewer()
    const machine = await issue('--owner', 'device:mac', '--scope', 'device/mac/**:register', '--register-path', 'device/mac')
    const run = (args: string[], sk = actor.secret) => execute(args, sk)
    await run(['login', '--profile', 'device'], machine.secret)
    const recipient = ['--device-id', 'mac', '--to', actor.key.id]
    await run(['share', repo, '--name', 'bridge', ...recipient, '--edit', '--git-diff', '--node-test', '--yes'], machine.secret)
    device = spawn(process.execPath, [cli, 'connect', '--device-id', 'mac', '--projects'],
      { cwd: dir, env: config(machine.secret), stdio: ['ignore', 'pipe', 'inherit'] })
    const events = createInterface({ input: device.stdout!, signal: AbortSignal.timeout(12_000) })
    let ready = false
    for await (const line of events) {
      if (line === 'connected mac -> device/mac') {
        ready = true
        break
      }
    }
    assert(ready, 'Device did not register')
    await run(['login', '--profile', 'reviewer'])
    const info = await run(['project', 'info', commandPath])
    const { binding } = info
    assert(binding && info.editable)
    const denied = async (args: string[], sk = actor.secret) => {
      await assert.rejects(run(args, sk), (error: { stdout: string }) =>
        JSON.parse(error.stdout).code === 'permission_denied')
    }
    await denied(['project', 'info', commandPath], observer.secret)
    const call = (cmd: string, args: object) => ['call', commandPath + '/' + cmd, JSON.stringify({ binding, ...args })]
    assert.equal((await run(call('grep', { pattern: 'n + 1', literal: true }))).matches[0].path, file)
    const { version } = await run(call('read', { path: file }))
    await run(call('edit', { path: file, version, edits: [{ oldText: 'n + 1', newText: 'n + 2' }] }))
    assert.match((await run(call('run', { command: 'git diff --stat' }))).stdout, /1 file changed/)
    assert.equal((await run(call('run', { command: 'node --test' }))).exitCode, 0)
    assert.equal(await readFile(join(dir, file), 'utf8'), 'LOCAL ONLY')
    assert.equal((await run(['project', 'open', commandPath, '--check'])).ok, true)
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
      assert.equal((await bash('deny', 'pwd')).success, false)
      await run(['share', 'revoke', 'bridge', ...recipient], machine.secret)
      assert.equal((await bash('revoked', 'git diff --stat')).success, false)
    } finally {
      host.kill('SIGKILL')
    }
    await denied(call('read', { path: file }))
    console.log('PASS: scoped keys, login, HTTPS, WSS, Pi handshake and RPC, read/grep/edit, Git, test, live revoke')
  } finally {
    device?.kill()
    await hub.close()
    server.closeAllConnections()
    server.close()
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
