import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SKRegistryStore } from '@tool-bridge/core'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeWorkspace, saveWorkspace } from '../src/workspace/store'
import { callDirect, resetFetch, setFetch } from '../src/http'
import { workspaceReader } from '../src/workspace/resources'
import { TEST_ADMIN_SK } from '../../app/test/fixtures'
import { createTestApp } from '../../app/test/harness'
import { runMain } from '../src/main'

const admin = { baseUrl: 'https://tb.test', sk: TEST_ADMIN_SK }
const path = 'team/issues'
const uri = 'tool://issues/find'
const inputSchema = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false }
const config = {
  kind: 'http', endpoint: 'https://upstream.test',
  tools: [{ method: 'GET', name: 'find', pathTemplate: '/issues/{id}', description: 'lookup', inputSchema }],
}
const exit = process.exitCode
const upstream = vi.fn<typeof fetch>()
let dir: string
let key: string
let requests: string[]
let duringDiscovery: (() => void) | undefined

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'tb-pinned-')))
  const app = await createTestApp()
  const keys = new SKRegistryStore(app.state)
  key = (await keys.write({ owner: 'user:worker', scopes: [
    { pattern: path, actions: ['read', 'call'] }, { pattern: 'team/specs', actions: ['read'] },
  ] }, new Date().toISOString())).secret
  requests = []
  duringDiscovery = undefined
  vi.stubEnv('XDG_CONFIG_HOME', join(dir, 'profile'))
  vi.stubEnv('TB_SK', key)
  vi.stubEnv('TB_BASE_URL', admin.baseUrl)
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.stubGlobal('fetch', upstream.mockReset().mockResolvedValue(Response.json({ ok: true })))
  setFetch((url, init) => {
    requests.push(new URL(String(url)).pathname)
    const result = app.request(String(url), init)
    if (new URL(String(url)).pathname === '/~discover') duringDiscovery?.()
    return result
  })
})
afterEach(() => {
  resetFetch()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  process.exitCode = exit
  rmSync(dir, { recursive: true, force: true })
})

async function run(...args: string[]) {
  const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  out.mockClear()
  await runMain(['workspace', ...args, '--json'], { from: 'user' })
  const text = out.mock.calls.map(([value]) => value).join('')
  out.mockRestore()
  expect(text).not.toContain(key)
  expect(text).not.toContain(admin.sk)
  return JSON.parse(text)
}
function mountTool() {
  return callDirect(admin, path + '/~register', { path, kind: 'http', description: 'fixture', config })
}
describe('workspace transfers via the real CLI, client and gateway', () => {
  it('requires review in addition to a declaration, rechecks the source and never falls back', async () => {
    await mountTool()
    const workspace = join(dir, 'work')
    vi.mocked(process.cwd).mockReturnValue(dir)
    await run('init', 'work')
    vi.mocked(process.cwd).mockReturnValue(workspace)
    writeFileSync(join(workspace, '.tbconfig'), JSON.stringify({ version: 1, workspace: 'sample', resources: [uri] }))
    const plan = await run('plan')
    expect((await run('apply', '--approve', plan.approval)).state).toBe('bound')
    const call = ['call', uri, '--arg', 'id=abc']
    expect((await run(...call)).code).toBe('conflict')
    const preview = await run('pin', uri)
    expect(preview).toMatchObject({ effect: 'read', uri, path, provider: 'http' })
    expect((await run('pin', uri, '--expect', '0'.repeat(64))).code).toBe('conflict')
    expect((await run('pin', uri, '--approve', preview.approval)).pinned).toBe(true)
    expect(upstream).not.toHaveBeenCalled()
    expect((await run(...call, '--expect', 'f'.repeat(64))).code).toBe('conflict')
    const again = await run('plan')
    expect((await run('apply', '--approve', again.approval)).items[0].sourceId).toBe(preview.sourceId)
    expect(await run(...call, '--expect', preview.sourceId)).toMatchObject({ sourceId: preview.sourceId, content: { ok: true } })
    expect(upstream).toHaveBeenCalledTimes(1)
    await mountTool()
    expect((await run(...call)).code).toBe('conflict')
    expect((await run('pin', uri, '--approve', preview.approval)).code).toBe('conflict')
    expect(requests).not.toContain('/team/issues/find')
    expect(upstream).toHaveBeenCalledTimes(1)
  })

  it('cannot dispatch an earlier call across unbind plus concurrent MCP resources refresh', async () => {
    await mountTool()
    await run('init', 'checkout')
    vi.mocked(process.cwd).mockReturnValue(join(dir, 'checkout'))
    const target = { baseUrl: admin.baseUrl, sk: key }
    await run('bind', uri)
    const preview = await run('pin', uri)
    expect((await run('pin', uri, '--approve', preview.approval)).pinned).toBe(true)
    const reader = workspaceReader(() => target)
    duringDiscovery = () => {
      removeWorkspace(target, uri)
      saveWorkspace(target, [{ kind: 'tool', path, uri }])
      expect(reader.resources().items[0]).not.toHaveProperty('sourceId')
    }
    await expect(reader.call(uri, { id: 'test' }, preview.sourceId)).rejects.toMatchObject({ code: 'conflict' })
    expect(requests).not.toContain('/~workspace/tools/call')
    expect(upstream).not.toHaveBeenCalled()
  })

  it('verifies the exact Context entry on every read and rejects replacement under the same URI', async () => {
    const spec = 'context://specs/Release.md'
    const mount = () => callDirect(admin, 'team/specs/~register', {
      path: 'team/specs', kind: 'context', description: 'example', config: { kind: 'context', provider: 'storage' },
    })
    const write = (content: string) => callDirect(admin, 'team/specs/write', {
      path: 'Release.md', entry: { content, contentType: 'text/markdown' },
    })
    await mount()
    await write('First version')
    const root = join(dir, 'worker')
    await run('init', 'worker')
    vi.mocked(process.cwd).mockReturnValue(root)
    expect((await run('material', spec)).code).toBe('not_found')
    expect((await run('bind', spec)).state).toBe('bound')
    const ref = await run('material', spec)
    expect(ref).toMatchObject({ uri: spec, path: 'team/specs', version: expect.any(String) })
    expect(ref).not.toHaveProperty('content')
    const file = join(dir, 'ref.json')
    writeFileSync(file, JSON.stringify(ref))
    expect(await run('open', file)).toMatchObject({ ...ref, content: 'First version' })
    await write('Later version')
    expect((await run('open', file)).code).toBe('conflict')
    await write('First version')
    await mount()
    expect((await run('open', file)).code).toBe('conflict')
    expect(upstream).not.toHaveBeenCalled()
  })
})
