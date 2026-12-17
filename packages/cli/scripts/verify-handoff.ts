import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { type Scope, SKRegistryStore } from '@tool-bridge/core'
/** Exercise two independent users, a read-only tool, verified Context and the actual stdio host. Loopback only. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { getRequestListener } from '@hono/node-server'
import { Client } from '@modelcontextprotocol/client'
import { createServer, type Server } from 'node:http'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bearer, createTestApp } from '../../app/test/harness'

const cli = process.env.TB_VERIFY_CLI_ENTRYPOINT ?? fileURLToPath(new URL('../dist/index.js', import.meta.url))
const dir = await mkdtemp(join(tmpdir(), 'tb-handoff-'))
const exec = promisify(execFile)
const tb = await createTestApp({ allowInsecureHttp: true })
const keys = new SKRegistryStore(tb.state)
let reads = 0
const upstream = createServer((request, response) => {
  assert.equal(request.method, 'GET')
  assert.equal(request.url, '/issues/47')
  reads++
  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify({ number: 47, state: 'open' }))
})
const server = createServer(getRequestListener(tb.app.fetch))
const listen = async (socket: Server) => {
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const address = socket.address()
  assert(address && typeof address !== 'string')
  return 'http://127.0.0.1:' + address.port
}
const input = 'context://spec/Release.md'
const output = 'context://reports/Result.md'
const tool = 'tool://issues/find'

try {
  const origin = await listen(server)
  const endpoint = await listen(upstream)
  async function post(route: string, body: unknown) {
    const response = await tb.request(origin + '/' + route, bearer(undefined, {
      method: 'POST', headers: { 'content-type': 'application/json', 'accept': 'application/json' },
      body: JSON.stringify(body),
    }))
    assert(response.ok, route + ' ' + response.status)
  }
  const mount = (path: string) => post(path + '/~register', {
    path, kind: 'http', description: 'Lookup a release issue', config: {
      kind: 'http', endpoint, tools: [{
        method: 'GET', name: 'find', pathTemplate: '/issues/{id}', description: 'Read one issue',
        inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'], additionalProperties: false },
      }],
    },
  })
  for (const path of ['inputs/spec', 'outputs/reports']) {
    await post(path + '/~register', { path, kind: 'context', description: path, config: { kind: 'context', provider: 'storage' } })
  }
  await mount('prod/issues')
  await mount('test/issues')
  await post('inputs/spec/write', { path: 'Release.md', entry: { contentType: 'text/markdown', content: 'Verify issue 47' } })
  const target = 'system/agent/reviewer'
  const account = async (name: string, scopes: Scope[]) => {
    const { secret } = await keys.write({ owner: 'user:' + name, scopes }, new Date().toISOString())
    const home = await mkdtemp(join(dir, name + '-'))
    const cwd = await mkdtemp(join(dir, 'checkout-'))
    const env = { HOME: home, PATH: process.env.PATH, XDG_CONFIG_HOME: join(home, 'cfg'), TB_AGENT_SESSION_FILE: join(home, 'window.json') }
    async function invoke(args: string[], login = false) {
      const result = await exec(process.execPath, [cli, ...args, '--json'], {
        cwd, env: login ? { ...env, TB_BASE_URL: origin, TB_SK: secret } : env, timeout: 25_000,
      }).catch((error) => {
        if (!error.stdout) throw error
        return error as { stdout: string }
      })
      assert(!result.stdout.includes(secret))
      return JSON.parse(result.stdout)
    }
    async function run(...args: string[]) {
      const result = await invoke(args)
      assert.notEqual(result.ok, false, args.slice(0, 2).join(' ') + ' ' + result.code + ' ' + result.error)
      return result
    }
    assert.notEqual((await invoke(['login', '--profile', 'handoff'], true)).ok, false)
    await run('workspace', 'init', '.', '--config-only', '--name', 'handoff')
    return { run, invoke, cwd, env }
  }
  const inputScope: Scope = { pattern: 'inputs/spec', actions: ['read'] }
  const lookup: Scope = { pattern: 'prod/issues', actions: ['read', 'call'] }
  const manager = await account('manager', [
    { pattern: target, actions: ['read', 'call'] }, lookup, inputScope, { pattern: 'outputs/reports', actions: ['read'] },
  ])
  const worker = await account('worker', [
    { pattern: target, actions: ['register'] }, lookup, inputScope, { pattern: 'outputs/reports', actions: ['read', 'write'] },
  ])
  const other = await account('other', [{ pattern: 'test/issues', actions: ['read', 'call'] }])
  for (const actor of [manager, worker]) await actor.run('workspace', 'bind', tool, input, output)
  await other.run('workspace', 'bind', tool)
  const { sourceId } = await manager.run('workspace', 'pin', tool)
  const pin = ['workspace', 'pin', tool, '--expect', sourceId]
  assert.equal((await other.invoke(pin)).code, 'conflict')
  const preview = await worker.run(...pin)
  await worker.run(...pin, '--approve', preview.approval)
  assert.equal(reads, 0)
  const refFile = join(dir, 'review.json')
  const plan = await manager.run('workspace', 'material', input)
  await writeFile(refFile, JSON.stringify(plan))
  await worker.run('agent', 'register', 'reviewer', '--description', 'Review')
  await worker.run('agent', 'open', 'reviewer')
  const task = await manager.run('delegate', 'agent://reviewer', 'Review the selected change', '--inputs', refFile)
  const claimed = await worker.run('task', 'claim', task.id)
  assert.deepEqual(claimed.inputs, [plan])
  const host = new Client({ name: 'independent-worker', version: '1.0' })
  try {
    await host.connect(new StdioClientTransport({
      command: process.execPath, args: [cli, 'workspace', 'mcp', '--tools', '--materials', '--facts', '--tasks'],
      cwd: worker.cwd, env: { HOME: worker.env.HOME, XDG_CONFIG_HOME: worker.env.XDG_CONFIG_HOME },
    }))
    async function call(name: string, args: Record<string, unknown>) {
      const response = await host.callTool({ name, arguments: args })
      assert(!response.isError && Array.isArray(response.content))
      const first = response.content[0]
      assert(first && first.type === 'text')
      return JSON.parse(first.text)
    }
    const observations = await call('facts', {})
    assert.deepEqual(observations.sources.map((row: { source: string }) => row.source), ['activity', 'tasks'])
    assert.equal(observations.sources[1].items[0].id, task.id)
    assert.equal((await host.callTool({ name: 'facts', arguments: { github: 'other/repo' } })).isError, true)
    assert.equal((await call('open', claimed.inputs[0])).content, 'Verify issue 47')
    assert.deepEqual((await call('call', { uri: tool, sourceId, arguments: { id: 47 } })).content, { number: 47, state: 'open' })
  } finally {
    await host.close()
  }
  const publish = (content: string) => worker.run('ctx', 'put', 'outputs/reports', 'Result.md', '--content', content, '--content-type', 'text/markdown')
  await publish('# Issue 47 is open')
  const ref = await worker.run('workspace', 'material', output)
  await writeFile(refFile, JSON.stringify(ref))
  await worker.run('task', 'complete', task.id, 'Checked', '--artifacts', refFile)
  const receipt = await manager.run('task', 'get', task.id)
  assert.deepEqual(receipt.artifacts, [ref])
  assert.equal((await manager.run('workspace', 'open', refFile)).content, '# Issue 47 is open')
  const facts = await manager.run('workspace', 'facts', '--tasks')
  assert.equal(facts.sources.find((entry: { source: string }) => entry.source === 'tasks').items[0].id, task.id)
  const left = join(dir, 'left.json')
  await writeFile(left, JSON.stringify(plan))
  const links = (...args: string[]) => manager.run('workspace', 'links', ...args)
  assert.equal((await links('ls')).revision, 0)
  const proposal = await links('propose', left, refFile, '--if-revision', '0')
  const link = proposal.items[0]
  assert.equal(link.status, 'proposed')
  assert.equal((await worker.run('workspace', 'links', 'ls')).items.length, 0)
  const confirmation = await links('confirm', link.id, '--if-revision', String(proposal.revision))
  assert.equal(confirmation.items[0].status, 'confirmed')
  assert.equal((await links('ls')).items[0].confirmedBy, confirmation.items[0].proposedBy)
  assert.equal((await links('remove', link.id, '--if-revision', String(confirmation.revision))).items.length, 0)
  assert.equal((await manager.run('workspace', 'open', refFile)).content, '# Issue 47 is open')
  await publish('# New contents')
  assert.equal((await manager.invoke(['workspace', 'open', refFile])).code, 'conflict')
  await mount('prod/issues')
  assert.equal((await worker.invoke(['workspace', 'call', tool, '{"id":47}'])).code, 'conflict')
  assert.equal(reads, 1)
  console.log('PASS: independent accounts, same-name mismatch, pinned stdio query, exact input, artifact delivery, private links, facts, stale source and changed content')
} finally {
  server.close()
  upstream.close()
  await rm(dir, { recursive: true, force: true })
}
