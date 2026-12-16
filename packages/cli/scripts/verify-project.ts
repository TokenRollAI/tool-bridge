import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { getRequestListener } from '@hono/node-server'
import { Client } from '@modelcontextprotocol/client'
import { execFile, spawn } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
/** Local only: use the built CLI, loopback HTTPS gateway, WSS and a real Pi extension. No model turn. */
import { createServer } from 'node:https'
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
const testFile = join(repo, 'price.test.cjs')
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
  await writeFile(testFile, 'require(\'node:assert/strict\').equal(require(\'./price test.cjs\')(2), 4)\n')
  await writeFile(join(dir, file), 'LOCAL ONLY')
  await exec('git', ['init', '--quiet'], { cwd: repo, env })
  await exec('git', ['add', '--', file], { cwd: repo, env })

  const tb = await createTestApp()
  const hub = new DeviceHub({ store: tb.state, reclaimSec: 10, heartbeatMs: 500 })
  // Count real device revision calls so replay cannot silently rescan the project.
  let revisionCalls = 0
  let deviceCalls = 0
  tb.deps.device = {
    ws: hub.ws.bind(hub),
    invoke(deviceId, request) {
      deviceCalls++
      if (request.path.endsWith('/revision')) revisionCalls++
      return hub.invoke(deviceId, request)
    },
  }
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
    const execute = async (args: string[], environment: NodeJS.ProcessEnv, cwd = dir) => {
      const { stdout } = await exec(process.execPath, [cli, ...args, '--json'], {
        cwd, env: environment, timeout: 40_000,
      })
      return JSON.parse(stdout)
    }
    const admin = (args: string[]) => execute(args, config(TEST_ADMIN_SK))
    const issue = (...args: string[]) => admin(['sk', 'create', ...args])
    const reviewer = (name: string, ...extra: string[]) => issue('--owner', 'agent:reviewer', '--scope', commandPath + ':read,call',
      '--scope', 'system/agent/' + name + ':register', ...extra)
    const actor = await reviewer('reviewer', '--scope', 'guide/notes:read', '--scope', 'guide/team:read')
    const observer = await reviewer('standby')
    const author = await issue('--owner', 'user:author', '--scope', commandPath + ':read,call',
      '--scope', 'system/agent/*:read,call')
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

    // Exercise device-code access independently of project grants. Only the
    // administrator sees the decision. The device has no prior login.
    const share = await realpath(await mkdtemp(join(dir, 'shared-')))
    await writeFile(join(share, 'sample.txt'), 'device-only')
    const options = ['--allow', '*', '--fs', share, '--fs-readonly']
    const accessDevice = start('paired-shell', [baseUrl, '--pair', ...options], unpaired)
    const accessCode = await waitFor(accessDevice.stderr, /tb device approve ([A-Z2-9]{4}-[A-Z2-9]{4})$/)
    assert(accessCode)
    const inspected = await admin(['device', 'inspect', accessCode])
    assert.deepEqual(inspected.access, {
      runAs: process.geteuid?.() === 0 ? 'root' : 'user', shell: { allow: ['*'] }, fs: { roots: [share], readOnly: true },
    })
    await assert.rejects(admin(['device', 'approve', accessCode, '--yes']))
    await admin(['device', 'approve', accessCode, '--yes', '--request-id', inspected.requestId])
    await waitFor(accessDevice.stdout, /^connected paired-shell -> device\/paired-shell$/)
    const shell = ['call', 'device/paired-shell/shell/exec', JSON.stringify({ command: 'id -u' })]
    const targetFile = basename(share) + '/sample.txt'
    assert.equal((await admin(shell)).stdout.trim(), String(process.geteuid?.()))
    await assert.rejects(run(shell))
    assert.equal((await admin(['call', 'device/paired-shell/fs/get', JSON.stringify({ path: targetFile })])).content, 'device-only')
    await assert.rejects(admin(['call', 'device/paired-shell/fs/write', JSON.stringify({
      path: targetFile, entry: { content: 'not allowed', contentType: 'text/plain' },
    })]))
    assert.equal(await readFile(join(share, 'sample.txt'), 'utf8'), 'device-only')
    await stop()
    await waitFor(start('paired-shell', [baseUrl, ...options], unpaired).stdout, /^connected paired-shell -> device\/paired-shell$/)
    assert.equal((await admin(shell)).stdout.trim(), String(process.geteuid?.()))
    await stop()
    await waitFor(start('paired-shell', [baseUrl], unpaired).stdout, /^connected paired-shell -> device\/paired-shell$/)
    await assert.rejects(admin(shell))
    await stop()
    console.log('PASS: explicit device access, effective UID, read-only FS, caller checks, scoped and empty reconnect')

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
    const authorShare = await execute(['share', repo, '--name', 'bridge', '--device-id', 'mac',
      '--to', author.key.id, '--yes'], unpaired)
    assert.equal(authorShare.grant.keyId, author.key.id)
    assert.notEqual(authorShare.grant.binding, shared.grant.binding)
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

    // A host launched inside a local checkout needs only the saved login.
    // No task, session file, remote root or device credentials are passed.
    const checkout = await mkdtemp(join(dir, 'checkout-'))
    const nested = await mkdtemp(join(checkout, 'src-'))
    await writeFile(join(nested, file), 'LOCAL ONLY')
    const skillDir = await mkdtemp(join(dir, 'skill-'))
    const plan = 'Verify the price formula.'
    const guide = '---\nname: review\ndescription: Check prices.\n---\n# Review prices\n'
    await writeFile(join(skillDir, 'SKILL.md'), guide)
    await admin(['ctx', 'mount', 'guide/notes', '--provider', 'storage'])
    await admin(['ctx', 'put', 'guide/notes', 'plan.md', '--content', plan, '--content-type', 'text/markdown'])
    await admin(['skill', 'mount', 'guide/team'])
    await admin(['skill', 'publish', 'guide/team', skillDir])
    const contextUri = 'context://notes/plan.md'
    const skillUri = 'skill://team/review'
    const workspace = (...args: string[]) => execute(['workspace', ...args], env, checkout)
    assert.equal((await workspace('bind', 'bridge')).state, 'bound')
    await writeFile(join(checkout, '.tbconfig'), JSON.stringify({
      version: 1, workspace: 'review', resources: ['device://mac/projects/bridge', contextUri, skillUri],
    }))
    const reviewed = await execute(['workspace', 'plan'], env, nested)
    assert.equal(reviewed.root, await realpath(checkout))
    assert.equal(reviewed.existing.length, 1)
    assert.equal((await execute(['workspace', 'apply', '--approve', reviewed.approval], env, nested)).items.length, 3)
    assert.deepEqual(await workspace('get', contextUri), { uri: contextUri, content: plan })
    assert.deepEqual(await workspace('get', skillUri), { uri: skillUri, content: guide })
    const hostTools = new Client({ name: 'workspace-check', version: '1.0' })
    try {
      await hostTools.connect(new StdioClientTransport({
        command: process.execPath, args: [cli, 'workspace', 'mcp'], cwd: nested,
        env: { HOME: dir, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME, NODE_EXTRA_CA_CERTS: cert },
      }))
      const tools = (await hostTools.listTools()).tools
      assert.deepEqual(tools.map(t => t.name).sort(), ['get', 'grep', 'ls', 'read', 'resources'])
      assert(tools.every(t => t.annotations?.readOnlyHint === true))
      const text = async (name: string, args: Record<string, unknown> = {}) => {
        const result = await hostTools.callTool({ name, arguments: args })
        assert(!result.isError && Array.isArray(result.content) && result.content.length === 1)
        const row = result.content[0]
        assert(row?.type === 'text')
        assert(![actor.secret, binding, dir].some(value => row.text.includes(value)))
        return row.text
      }
      const resources = JSON.parse(await text('resources'))
      assert.equal(resources.state, 'bound')
      assert.deepEqual(resources.items.map((item: { uri: string }) => item.uri).sort(),
        [contextUri, 'device://mac/projects/bridge', skillUri])
      assert.deepEqual(JSON.parse(await text('get', { uri: skillUri })), { uri: skillUri, content: guide })
      assert.equal(await text('read', { path: file }), '1\tmodule.exports = n => n + 1')
      assert.equal(await text('grep', { pattern: 'n + 1', literal: true }), file + ':1:module.exports = n => n + 1')
      const sample = 'live-lines.txt'
      const live = join(repo, sample)
      await writeFile(live, 'match one\r\nmatch two\nmatch three')
      const before = deviceCalls
      const page = await workspace('read', sample, '--offset', '2', '--limit', '1')
      assert.equal(deviceCalls, before + 1)
      assert.equal(page.content, 'match two\n')
      assert.equal(page.nextOffset, 3)
      assert.equal((await workspace('read', sample, '--offset', '3', '--if-version', page.version)).content, 'match three')
      assert.match(await text('ls', { limit: 1 }), /offset=1/)
      assert.match(await text('ls', { offset: 1, limit: 1 }), /offset=2/)
      assert.match(await text('grep', { path: sample, pattern: 'match', limit: 1 }), /offset=1/)
      assert.match(await text('grep', { path: sample, pattern: 'match', offset: 1, limit: 1 }), /match two/)
      assert.match(await text('read', { path: sample, limit: 1 }), /offset=2/)
      await writeFile(live, 'new one\nnew two')
      const changed = await hostTools.callTool({ name: 'read', arguments: { path: sample, offset: 2 } })
      assert.equal(changed.isError, true)
      assert(!JSON.stringify(changed).includes('new two'))
      assert.equal(await text('read', { path: sample, offset: 1, limit: 2 }), '1\tnew one\n2\tnew two')
      await rm(live)
      const changedDir = await hostTools.callTool({ name: 'ls', arguments: { offset: 2 } })
      assert.equal(changedDir.isError, true)
      assert.equal((await workspace('unbind', '--all')).state, 'unbound')
      const detached = await hostTools.callTool({ name: 'read', arguments: { path: file } })
      assert.equal(detached.isError, true)
      assert(!JSON.stringify(detached).includes('LOCAL ONLY'))
      assert.deepEqual(JSON.parse(await text('resources')), { state: 'unbound', items: [] })
    } finally {
      await hostTools.close()
    }

    const expectFailure = async (args: string[], code: string, sk = actor.secret) => {
      await assert.rejects(run(args, sk), (error: { stdout: string }) =>
        JSON.parse(error.stdout).code === code)
    }
    // Sharing the task and knowing the gateway path do not substitute for the device's grant.
    const sendReview = (agent: string, revision: string) => admin(['delegate', 'agent://' + agent,
      'Check the change and test result', '--reference', 'context://bridge', '--revision', revision])
    const observerTask = await sendReview('standby', 'initial')
    assert.equal((await run(['task', 'get', observerTask.id], observer.secret)).state, 'pending')
    await expectFailure(['project', 'info', commandPath], 'permission_denied', observer.secret)
    await admin(['task', 'cancel', observerTask.id])
    // Both recipients have gateway scope. Only the reviewer has a local project grant.
    const submit = (name: string) => ['delegate', 'agent://' + name, 'Review the price change', '--project', 'bridge']
    const standby = ['--session-file', join(dir, 'standby.json')]
    await run(['agent', 'open', 'standby', ...standby], observer.secret)
    const blocked = await run(submit('standby'), author.secret)
    await expectFailure(['task', 'claim', blocked.id, ...standby], 'permission_denied', observer.secret)
    assert.equal((await run(['task', 'get', blocked.id], author.secret)).state, 'pending')
    assert.equal((await run(['task', 'cancel', blocked.id], author.secret)).state, 'cancelled')
    await run(['agent', 'close', ...standby], observer.secret)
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

    const beforeSubmit = revisionCalls
    const request = submit('reviewer')
    const pinned = await run(request, author.secret)
    assert.equal(revisionCalls, beforeSubmit + 1)
    assert.equal(pinned.senderId, author.key.id)
    assert.equal(pinned.project.uri, 'device://mac/projects/bridge')
    assert.equal(pinned.project.files, 2)
    assert.match(pinned.project.revision, /^tb-project-v1:[a-f0-9]{64}$/)
    assert(!('reference' in pinned || 'version' in pinned || 'binding' in pinned.project))
    const task = (action: string, ...args: string[]) => ['task', action, pinned.id, ...args, ...session]
    const accepted = await run(task('claim'))
    assert.equal(accepted.state, 'claimed')
    assert.deepEqual(accepted.project, pinned.project)
    assert.deepEqual(await run(task('check')), { action: 'check', project: pinned.project })
    assert.deepEqual(await run(task('open', '--check')), { ok: true, project: pinned.project })
    const listing = await run(task('ls-files'))
    assert.equal(listing.action, 'list')
    assert.equal(listing.revision, pinned.project.revision)
    assert(listing.entries.some((entry: { name: string }) => entry.name === file))
    const content = await readFile(join(repo, file), 'utf8')
    const read = task('read', file)
    const expected = { action: 'read', revision: pinned.project.revision, version: revision, content }
    assert.deepEqual(await run(read), expected)
    assert.deepEqual(await run(task('grep', 'n + 2', '.', '--literal')), {
      action: 'grep', revision: pinned.project.revision, truncated: false,
      matches: [{ path: file, line: 1, text: content.trimEnd() }],
    })

    // Both the edited formula and its test input contain 2. Each page must
    // return exactly one of them, in the same revision, without repeating it.
    const pattern = '2'
    const original = await readFile(testFile, 'utf8')
    const names = [file, basename(testFile)]
    const hits = [
      { path: file, line: 1, text: content.trimEnd() },
      { path: basename(testFile), line: 1, text: original.trimEnd() },
    ]
    for (const [args, action, field, rows] of [
      [task('ls-files'), 'list', 'entries', names.map(name => ({ name, kind: 'file' }))],
      [task('grep', pattern, '--literal'), 'grep', 'matches', hits],
    ] as const) {
      const first = await run([...args, '--limit', '1'])
      assert.deepEqual(first, {
        action, revision: pinned.project.revision, [field]: [rows[0]], truncated: true, nextOffset: 1,
      })
      const last = await run([...args, '--limit', '1', '--offset', String(first.nextOffset)])
      assert.deepEqual(last, { action, revision: pinned.project.revision, [field]: [rows[1]], truncated: false })
    }

    // Exercise the same stdio child Codex starts, without requiring a model
    // or giving the host the gateway key. The child uses the saved login.
    const stdio = new Client({ name: 'review-check', version: '1.0' })
    try {
      await stdio.connect(new StdioClientTransport({
        command: process.execPath, args: [cli, ...task('mcp')], cwd: dir,
        env: { HOME: dir, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME, NODE_EXTRA_CA_CERTS: cert },
      }))
      assert.deepEqual((await stdio.listTools()).tools.map(t => t.name).sort(), ['grep', 'ls', 'read'])
      const result = await stdio.callTool({ name: 'read', arguments: { path: file } })
      assert.deepEqual(result.content, [{ type: 'text', text: '1\t' + content.trimEnd() }])
      for (const [name, query, rows] of [
        ['ls', { limit: 1 }, names],
        ['grep', { limit: 1, pattern, literal: true }, hits.map(m => m.path + ':' + m.line + ':' + m.text)],
      ] as const) {
        const first = await stdio.callTool({ name, arguments: query })
        assert(Array.isArray(first.content) && first.content.length === 1 && first.content[0]?.type === 'text')
        assert.equal(first.content[0].text.split('\n')[0], rows[0])
        assert.match(first.content[0].text, /Continue with offset=1\b/)
        const last = await stdio.callTool({ name, arguments: { ...query, offset: 1 } })
        assert.deepEqual(last.content, [{ type: 'text', text: rows[1] }])
      }
    } finally {
      await stdio.close()
    }

    // A different file changes the reviewed tree, even if the requested file is unchanged.
    await writeFile(testFile, original + '// changed during review\n')
    const beforeReplay = revisionCalls
    const replay = await run([...request, '--request-id', pinned.requestId], author.secret)
    assert.equal(revisionCalls, beforeReplay)
    assert.deepEqual(replay, accepted)
    const complete = task('complete', 'Price change reviewed')
    await expectFailure(read, 'conflict')
    await expectFailure(complete, 'conflict')
    assert.deepEqual(await run(['task', 'get', pinned.id], author.secret), accepted)
    await writeFile(testFile, original)
    assert.deepEqual(await run(read), expected)
    const completed = await run(complete)
    assert.equal(completed.state, 'completed')
    assert.deepEqual(completed.project, pinned.project)
    await expectFailure(read, 'conflict')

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
      const { stdin, stdout } = host
      const [, , , status, secret] = host.stdio
      assert(stdin && stdout && status && secret && 'end' in secret)
      const ack = once(status, 'data', { signal: deadline })
      secret.end(JSON.stringify({ baseUrl, sk: actor.secret, binding }))
      assert.equal((await ack)[0].toString(), 'ready\n')
      const messages = createInterface({ input: stdout, signal: deadline })[Symbol.asyncIterator]()
      const bash = async (id: string, command: string) => {
        stdin.write(JSON.stringify({ id, type: 'bash', command }) + '\n')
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
    await expectFailure(call('read', { path: file }), 'permission_denied')
    // Revocation also closes an idle connection, without a subsequent project request.
    const keys = await admin(['sk', 'list'])
    const pairedKey = keys.items.find((key: { owner: string }) => key.owner === 'device:mac')
    assert(pairedKey)
    const closed = once(projectDevice, 'exit', { signal: AbortSignal.timeout(5000) })
    await admin(['sk', 'disable', pairedKey.id])
    assert.equal((await closed)[0], 1)
    device = undefined
    console.log('PASS: discovery, agent URI, short project name, local naming, pairing, HTTPS/WSS, workspace stdio, Context, Skill, unbind, Pi, read/grep/edit, Git, test, delegated report, verified project review, CLI and MCP pagination, Codex stdio, replay, revision conflict, revoke, idle disconnect')
  } finally {
    device?.kill()
    await hub.close()
    server.closeAllConnections()
    server.close()
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
