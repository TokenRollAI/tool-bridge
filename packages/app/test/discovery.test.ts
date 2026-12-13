import {
  KEY_DEVICE_META, NodeRegistryStore, type Scope, SKRegistryStore, TOOL_SEARCH_AUDIT_NODE_LIMIT,
} from '@tool-bridge/core'
import { type DiscoverInput, discoverResultSchema } from '@tool-bridge/core/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from './harness'
import { processDeviceHello } from '../src/deviceHello'
import { connectTestMcpClient } from './mcpClient'
import { TEST_ADMIN_SK } from './fixtures'

const origin = 'https://tb.test'
const now = new Date().toISOString()
const commands = ['read', 'grep', 'list', 'edit', 'run', 'info'].map(name => ({ name }))
let tb: TestApp
let registry: NodeRegistryStore
let keys: SKRegistryStore

beforeEach(async () => {
  tb = await createTestApp()
  registry = new NodeRegistryStore(tb.state)
  keys = new SKRegistryStore(tb.state)
})
afterEach(() => vi.unstubAllGlobals())

const request = (query: object, sk = TEST_ADMIN_SK) => tb.request(origin + '/~discover', {
  method: 'POST', headers: { 'content-type': 'application/json', 'authorization': 'Bearer ' + sk },
  body: JSON.stringify(query),
})

async function find(input: DiscoverInput, sk = TEST_ADMIN_SK) {
  const res = await request(input, sk)
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('no-store')
  return discoverResultSchema.parse(await res.json())
}

async function grant(scopes: Scope[], owner = 'user:reader') {
  return keys.write({ owner, scopes }, now)
}

async function device(id: string) {
  await processDeviceHello({
    authorization: TEST_ADMIN_SK, store: tb.state, deviceIdHint: id,
    hello: {
      deviceId: id, expose: { nodes: [
        { kind: 'tool', path: 'projects/bridge', description: 'remote project', cmds: commands },
        { kind: 'tool', path: 'tools/git', description: 'inspect changes', cmds: [{ name: 'diff' }] },
      ] },
    },
  })
}

describe('typed resource discovery', () => {
  it('resolves projects through the actual device relation, including a least-privilege leaf grant', async () => {
    await device('mac')
    await device('linux')
    const path = 'device/mac/projects/bridge'
    const { secret } = await grant([
      { pattern: path, actions: ['read', 'call'] },
      { pattern: 'device/linux/**', actions: ['read'] },
    ])
    const project = { kind: 'context', name: 'bridge', uri: 'context://bridge', path, project: true, deviceId: 'mac', presence: 'online' }
    for (const input of [
      { query: 'bridge', project: true, exact: true }, { query: 'context://Bridge' }, { query: 'device://mac/projects/bridge' },
    ]) {
      const result = await find(input, secret)
      expect(result).toMatchObject({ state: 'found', partial: false, items: [project] })
      expect(JSON.stringify(result)).not.toContain('linux')
    }
    expect((await find({ query: 'device://mac' }, secret)).state).toBe('not_found')
    expect((await find({ query: 'context://bridge', limit: 1 })).state).toBe('partial')
    await registry.setOnline('device/mac', false, now)
    expect(await find({ query: 'bridge', exact: true })).toMatchObject({
      state: 'ambiguous', items: [{ deviceId: 'linux' }, { deviceId: 'mac', presence: 'offline' }],
    })
    expect((await find({ query: 'context://bridge', path })).items[0]?.presence).toBe('offline')
    expect(await find({ query: 'device://linux/tools/git/diff' })).toMatchObject({
      items: [{ kind: 'tool', path: 'device/linux/tools/git', uri: 'tool://git/diff', selector: 'diff' }],
    })
  })

  it('drops stale device roots even if the replacement is not readable', async () => {
    await device('mac')
    const { registeredBy: keyId } = await registry.get('device/mac')
    await registry.write({ path: 'lab/current', kind: 'directory', description: 'new' }, keyId, now, { deviceId: 'mac', online: true, lastSeenAt: now })
    await tb.state.put(KEY_DEVICE_META + 'mac', { deviceId: 'mac', keyId, mountPath: 'lab/current', advertisedPaths: [] })
    const { secret } = await grant([{ pattern: 'device/mac', actions: ['read'] }])
    expect((await find({ query: 'device://mac' }, secret)).state).toBe('not_found')
    expect(await find({ query: 'device://mac' })).toMatchObject({ state: 'found', items: [{ path: 'lab/current' }] })
  })

  it('lets exact tool recipients inspect a command, without widening access to real children or denied paths', async () => {
    await device('mac')
    const path = 'device/mac/tools/git'
    const grants: Scope[] = [{ pattern: path, actions: ['read', 'call'] }]
    const { secret } = await grant(grants)
    const help = (sk: string) => tb.request(origin + '/' + path + '/diff/~help', {
      headers: { authorization: 'Bearer ' + sk, accept: 'application/json' },
    })
    expect((await help(secret)).status).toBe(200)
    const blocked = await grant([...grants, { pattern: path + '/diff', actions: ['read'], effect: 'deny' }])
    expect((await help(blocked.secret)).status).toBe(404)
    await registry.write({ kind: 'directory', path: path + '/diff', description: 'private' }, 'test', now)
    expect((await help(secret)).status).toBe(404)
  })

  it.each([
    ['device/mac/shell', 'exec', 'device://mac/shell/exec'],
    ['system/sk', 'list', 'tool://sk/list'],
  ])('keeps discovered commands usable from exact grants on %s', async (path, tool, query) => {
    await processDeviceHello({
      authorization: TEST_ADMIN_SK, store: tb.state, deviceIdHint: 'mac',
      hello: { deviceId: 'mac', expose: { shell: { description: 'shell' } } },
    })
    const scopes: Scope[] = [{ pattern: path, actions: ['read', 'call'] }]
    const { secret } = await grant(scopes)
    const detail = path + '/' + tool
    const help = (sk: string) => tb.request(origin + '/' + detail + '/~help', {
      headers: { authorization: 'Bearer ' + sk, accept: 'application/json' },
    })
    expect(await find({ query }, secret)).toMatchObject({ state: 'found', items: [{ path, selector: tool }] })
    expect((await help(secret)).status).toBe(200)
    const client = await connectTestMcpClient(origin + '/~mcp', secret, (input, init) => tb.request(input, init))
    try {
      const result = await client.callTool({ name: 'tb_help', arguments: { path, tool } })
      expect(result.structuredContent).toMatchObject({ node: { path: detail }, cmds: [{ name: tool }] })
    } finally {
      await client.close()
    }
    const blocked = await grant([...scopes, { pattern: detail, actions: ['read'], effect: 'deny' }])
    expect((await help(blocked.secret)).status).toBe(404)
    expect((await help((await grant([])).secret)).status).toBe(404)
    if (path === 'device/mac/shell') {
      expect((await help((await grant([{ pattern: path, actions: ['read'] }])).secret)).status).toBe(404)
    }
    await registry.write({ kind: 'directory', path: detail, description: 'private' }, 'test', now)
    expect((await help(secret)).status).toBe(404)
  })

  it('hides withdrawn device exports and never accepts a device-looking provider as a project', async () => {
    await device('mac')
    const mountPath = 'device/mac'
    const { registeredBy: keyId } = await registry.get(mountPath)
    await tb.state.put(KEY_DEVICE_META + 'mac', { deviceId: 'mac', mountPath, keyId, advertisedPaths: [] })
    await registry.write({
      path: 'device/other/projects/bridge', kind: 'tool', description: 'not a device',
      config: { kind: 'tool', provider: 'notes' },
    }, keyId, now)
    expect(await find({ query: 'bridge', project: true })).toEqual({ state: 'not_found', partial: false, items: [] })
  })

  it('preserves file and skill selectors without invoking plugins, network, storage or commands', async () => {
    const network = vi.fn(() => {
      throw new Error('Unexpected upstream request')
    })
    vi.stubGlobal('fetch', network)
    tb.deps.objects = () => {
      throw new Error('Unexpected storage access')
    }
    for (const kind of ['skillhub', 'context'] as const) {
      await registry.write({ path: kind + '/team', kind, description: 'shared', config: { kind, provider: 'storage' } }, 'test', now)
    }
    await registry.write({
      path: 'tools/build', kind: 'mcp', description: 'compiler',
      config: { kind: 'mcp', url: 'https://private.example', authRef: 'never-display-this' },
    }, 'test', now)
    for (const kind of ['skill', 'context'] as const) {
      const query = kind + '://team/src/Total%20Cost.ts'
      expect(await find({ query })).toMatchObject({ state: 'found', items: [{ uri: query, selector: 'src/Total Cost.ts' }] })
    }
    const result = await find({ query: 'tool://BUILD/Compile' })
    expect(result.items).toEqual([{ kind: 'tool', path: 'tools/build', description: 'compiler', name: 'build', uri: 'tool://build/compile', selector: 'compile' }])
    expect(network).not.toHaveBeenCalled()
    expect((await find({ query: 'COMPILER' })).items[0]?.name).toBe('build')
    expect((await find({ query: 'compiler', exact: true })).items).toEqual([])
  })

  it('does not disclose other agents, disabled credentials, hidden paths or private key metadata', async () => {
    const a = await grant([], 'agent:reviewer')
    const b = await grant([], 'agent:reviewer')
    const other = await grant([], 'agent:writer')
    const query = 'agent://reviewer'
    expect((await find({ query })).state).toBe('ambiguous')
    expect(await find({ query }, a.secret)).toEqual({
      state: 'found', partial: false, items: [{ kind: 'agent', uri: query, name: 'reviewer', keyId: a.key.id }],
    })
    expect((await find({ query }, other.secret)).items).toEqual([])
    await keys.update(b.key.id, { disabled: true })
    expect((await find({ query })).items).toEqual([{ kind: 'agent', uri: query, name: 'reviewer', keyId: a.key.id }])
    await keys.update(a.key.id, { expiresAt: '2001-01-01T00:00:00.000Z' })
    expect((await find({ query })).state).toBe('not_found')
    expect((await request({ query }, a.secret)).status).toBe(401)
  })

  it('keeps TTL filtering read-only, and never infers absence from a truncated snapshot', async () => {
    await registry.write({
      path: 'old', kind: 'context', description: 'expired',
      config: { kind: 'context', provider: 'storage', ttl: 1 },
    }, 'test', '2001-01-01T00:00:00.000Z')
    expect((await find({ query: 'context://old' })).state).toBe('not_found')
    expect((await registry.get('old')).kind).toBe('context')
    for (let i = 0; i <= TOOL_SEARCH_AUDIT_NODE_LIMIT; i++) {
      await registry.write({ path: 'a' + i, kind: 'directory', description: '' }, 'test', now)
    }
    await registry.write({ path: 'zz/docs', kind: 'context', description: 'docs', config: { kind: 'context', provider: 'storage' } }, 'test', now)
    expect(await find({ query: 'context://docs' })).toMatchObject({ partial: true, state: 'partial' })
    expect(await find({ query: 'context://docs', path: 'zz/docs' })).toMatchObject({ state: 'found', partial: false })
  })

  it('offers the same resource operation on MCP without an index or unrequested effects', async () => {
    await device('mac')
    const client = await connectTestMcpClient(origin + '/~mcp', TEST_ADMIN_SK, (input, init) => tb.request(input, init))
    try {
      expect((await client.listTools()).tools.find(tool => tool.name === 'tb_discover')?.annotations?.readOnlyHint).toBe(true)
      const args = { query: 'context://bridge' }
      expect((await client.callTool({ name: 'tb_discover', arguments: args })).structuredContent).toEqual(await find(args))
    } finally {
      await client.close()
    }
  })

  it('rejects malformed requests without reflecting credentials', async () => {
    for (const query of ['context://key:secret@host/a', 'device://mac/%2e%2e', 'node://ambiguous']) {
      const res = await request({ query })
      expect(res.status).toBe(400)
      expect(await res.text()).not.toContain(query)
    }
    expect((await request({ path: 'a', unknown: true })).status).toBe(400)
    expect((await request({ limit: 0 })).status).toBe(400)
  })
})
