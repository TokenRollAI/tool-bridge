import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/client'
import { PassThrough } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bindResources, workspaceReader, workspaceSummary } from '../src/workspace/resources'
import { loadWorkspace, removeWorkspace, saveWorkspace } from '../src/workspace/store'
import { callDirect, resetFetch, setFetch } from '../src/http'
import { TEST_ADMIN_SK } from '../../app/test/fixtures'
import { workspaceServer } from '../src/workspace/mcp'
import { createTestApp } from '../../app/test/harness'
import { runMain } from '../src/main'

const target = { baseUrl: 'https://tb.test', sk: TEST_ADMIN_SK }
const path = 'device/mac/projects/bridge'
const uri = 'device://mac/projects/bridge'
const binding = randomUUID()
const registration = randomUUID()
const project = { uri, kind: 'context', binding, registration, deviceId: 'mac', path } as const
const hit = { kind: 'context', deviceId: 'mac', name: 'bridge', project: true, path, uri: 'context://bridge', presence: 'online' }
const info = { deviceId: 'mac', name: 'bridge', binding, registration, commands: ['node --test'], editable: true }
const found = (...items: unknown[]) => ({ items, partial: false, state: items.length > 1 ? 'ambiguous' : 'found' })
let dir: string
let root: string
const code = process.exitCode

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'tb-window-')))
  root = join(dir, 'repo')
  mkdirSync(join(root, 'src'), { recursive: true })
  vi.stubEnv('XDG_CONFIG_HOME', join(dir, 'config'))
  vi.stubEnv('TB_BASE_URL', target.baseUrl)
  vi.stubEnv('TB_SK', target.sk)
  vi.spyOn(process, 'cwd').mockReturnValue(root)
})
afterEach(() => {
  process.exitCode = code
  resetFetch()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

function mock(...responses: unknown[]) {
  const fetcher = vi.fn<typeof fetch>(async () => {
    const next = responses.shift()
    if (!next) throw new Error('Unexpected request')
    return Response.json(next)
  })
  setFetch(fetcher)
  return fetcher
}

async function json(...args: string[]) {
  const log = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  log.mockClear()
  await runMain(['workspace', ...args, '--json'], { from: 'user' })
  const text = log.mock.calls.map(([s]) => String(s)).join('')
  expect(text).not.toContain(target.sk)
  expect(text).not.toContain(binding)
  expect(text).not.toContain(registration)
  return JSON.parse(text)
}

describe('directory workspace CLI', () => {
  it('binds once, uses the pinned device without registering an agent and removes only the local association', async () => {
    const request = mock(found(hit), info, { content: 'REMOTE', version: 'v1' })
    expect(await json('bind', 'bridge')).toMatchObject({ state: 'bound', items: [{ uri, project: true, path }] })
    expect(await json('show')).toMatchObject({ state: 'bound', root })
    writeFileSync(join(root, 'file'), 'LOCAL')
    expect(await json('read', 'file')).toEqual({ content: 'REMOTE', version: 'v1' })
    expect(request.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/~discover', '/~workspace/' + path + '/info', '/~workspace/' + path + '/read',
    ])
    expect(JSON.parse(String(request.mock.calls[2]![1]?.body))).toEqual({ binding, registration, path: 'file' })
    expect(await json('unbind', uri)).toEqual({ state: 'unbound', items: [] })
    expect(await json('read', 'file')).toMatchObject({ code: 'not_found' })
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('never saves a partial batch or assumes a winner for ambiguous or incomplete discovery', async () => {
    const other = { ...hit, deviceId: 'pc', path: 'device/pc/projects/bridge' }
    mock(found(hit), info, found(hit, other))
    expect(await json('bind', uri, 'bridge')).toMatchObject({ code: 'conflict' })
    expect(loadWorkspace(target)).toBeUndefined()
    const incomplete = mock({ ...found(hit), partial: true, state: 'partial' })
    expect(await json('bind', 'bridge')).toMatchObject({ code: 'unavailable' })
    expect(incomplete).toHaveBeenCalledTimes(1)
    expect(loadWorkspace(target)).toBeUndefined()
    mock(found(hit), info)
    expect(await json('bind', 'context://bridge', '--path', path)).toMatchObject({ items: [{ uri }] })
    expect(await json('unbind')).toMatchObject({ code: 'invalid_argument' })
    expect(await json('unbind', uri, '--all')).toMatchObject({ code: 'invalid_argument' })
    expect(await json('unbind', '--all')).toMatchObject({ state: 'unbound' })
  })

  it('never silently picks one of two projects or follows a new directory grant', async () => {
    saveWorkspace(target, [project, { ...project, deviceId: 'pc', uri: 'device://pc/projects/bridge', path: 'device/pc/projects/bridge' }])
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({
      code: 'conflict', message: 'Grant changed', retryable: false,
    }, { status: 409 }))
    setFetch(fetcher)
    expect(await json('read', 'file')).toMatchObject({ code: 'conflict' })
    expect(fetcher).not.toHaveBeenCalled()
    expect(await json('read', 'file', '--project', uri)).toMatchObject({ code: 'conflict' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({ binding, registration, path: 'file' })
  })

  it('requires explicit confirmation of old bindings without a pinned device registration', async () => {
    saveWorkspace(target, [{ ...project, registration: undefined }])
    const fetcher = mock()
    expect(await json('read', 'file')).toMatchObject({ code: 'conflict', error: expect.stringContaining('verify the device') })
    expect(fetcher).not.toHaveBeenCalled()
    expect(await json('unbind', uri)).toMatchObject({ state: 'unbound' })
  })

  it('reports the effective inherited root and limits lost-login recovery to the local record', async () => {
    saveWorkspace(target, [project])
    const child = join(root, 'src')
    const own = { ...project, deviceId: 'pc', uri: 'device://pc/projects/bridge', path: 'device/pc/projects/bridge' }
    saveWorkspace(target, [own], child)
    vi.mocked(process.cwd).mockReturnValue(child)
    const effective = await json('unbind', '--all')
    expect(effective).toMatchObject({ root, state: 'bound', localCleared: true, inherited: true, items: [{ uri }] })
    expect(await json('show')).toMatchObject({ root, items: effective.items })
    saveWorkspace(target, [own], child)
    expect(await json('unbind', '--all', '--forget-local')).toEqual({ localCleared: true })
  })

  it('requests live ranges and carries version information through CLI pagination', async () => {
    saveWorkspace(target, [project])
    const listingVersion = 'a'.repeat(64)
    const requests = mock(
      { content: 'second', offset: 2, version: 'v1' },
      { content: 'changed', offset: 2, version: 'v2' },
      { entries: [{ name: 'second', kind: 'file' }], listingVersion, truncated: false },
      { matches: [], truncated: false },
    )
    const read = ['read', 'file', '--offset', '2', '--limit', '1', '--if-version', 'v1']
    expect(await json(...read)).toMatchObject({ content: 'second' })
    expect(await json(...read)).toMatchObject({ code: 'conflict' })
    expect(await json('ls', '--offset', '1')).toMatchObject({ code: 'invalid_argument' })
    expect(await json('ls', '--offset', '1', '--listing-version', listingVersion)).toMatchObject({ listingVersion })
    expect(await json('grep', 'word', '--offset', '4')).toMatchObject({ matches: [] })
    const bodies = requests.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
    expect(bodies[0]).toEqual({ binding, registration, path: 'file', offset: 2, limit: 1 })
    expect(bodies[2]).toEqual({ binding, registration, path: '.', listingVersion, offset: 1 })
    expect(bodies[3]).toMatchObject({ binding, registration, path: '.', pattern: 'word', offset: 4 })
  })

  it('resolves exact Context, Skill and tool URIs through discovery while deferring content reads', async () => {
    const tb = await createTestApp()
    const paths: string[] = []
    setFetch(async (url, init) => {
      paths.push(new URL(String(url)).pathname)
      return tb.request(String(url), init)
    })
    for (const [kind, path] of [['context', 'team/notes'], ['skillhub', 'team/guides']]) {
      await callDirect(target, path + '/~register', { path, kind, description: 'sample', config: { kind, provider: 'storage' } })
    }
    await callDirect(target, 'team/notes/write', { path: '目录/price.ts', entry: { content: 'context body', contentType: 'text/plain' } })
    const skill = '---\nname: review\ndescription: Verify prices.\n---\n# Price review\n'
    await callDirect(target, 'team/guides/publish', { files: [{ path: 'SKILL.md', content: skill }] })
    paths.length = 0
    const context = 'context://notes/目录/price.ts'
    const items = [context, 'skill://guides/review', 'tool://sk/list']
    const ws = await bindResources(target, items)
    expect(paths).toEqual(items.map(() => '/~discover'))
    expect(workspaceSummary(ws).items).toHaveLength(3)
    const reader = workspaceReader(() => target)
    await expect(reader.get('context://notes/other')).rejects.toMatchObject({ code: 'not_found' })
    expect(paths).toHaveLength(3)
    expect(await reader.get(context)).toMatchObject({ content: 'context body' })
    expect(await reader.get(items[1]!)).toMatchObject({ content: skill })
    expect(await reader.get(items[2]!)).toMatchObject({ commands: [{ path: '/system/sk/list' }] })
    expect(paths).not.toContain('/system/sk/list')
  })
})

async function withHost(account: () => typeof target, run: (call: (name: string, args?: object) => Promise<string>) => Promise<void>) {
  const client = new Client({ name: 'host', version: '1' })
  const server = workspaceServer(workspaceReader(account))
  const left = new PassThrough()
  const right = new PassThrough()
  await server.connect(new StdioServerTransport(left, right))
  await client.connect(new StdioServerTransport(right, left))
  try {
    await run(async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: { ...args } })
      const text = JSON.stringify(result)
      for (const secret of [binding, target.sk, root]) expect(text).not.toContain(secret)
      return text
    })
  } finally {
    await client.close()
    await server.close()
  }
}

describe('existing host sessions', () => {
  it('pins the actual starting directory even when refreshing after a symlink replacement', () => {
    const sub = join(root, 'src')
    saveWorkspace(target, [project])
    const reader = workspaceReader(() => target, sub)
    const other = join(dir, 'other')
    mkdirSync(other)
    saveWorkspace(target, [{ kind: 'tool', path: 'tools/private', uri: 'tool://private' }], other)
    renameSync(sub, join(root, 'old'))
    symlinkSync(other, sub, 'dir')
    expect(() => reader.resources()).toThrow('starting directory changed')
  })

  it('can explicitly pick up the first login, never a second login, in the same host', () => {
    let loggedIn = false
    const reader = workspaceReader(() => loggedIn ? target : {})
    expect(reader.resources().state).toBe('unbound')
    loggedIn = true
    saveWorkspace(target, [project])
    expect(reader.resources().items[0]?.uri).toBe(uri)
    loggedIn = false
    expect(() => reader.resources()).toThrow('changed')
  })

  it('discards late replies on unbind or identity change and refuses switching projects until refreshed', async () => {
    let account = target
    saveWorkspace(target, [project])
    const reader = workspaceReader(() => account)
    const read = () => reader.project(undefined, async () => {
      removeWorkspace(target)
      return 'late response'
    })
    await expect(read()).rejects.toMatchObject({ code: 'conflict' })
    saveWorkspace(target, [project])
    await expect(read()).rejects.toMatchObject({ code: 'conflict' })
    expect(reader.resources().state).toBe('bound')
    await expect(reader.project(uri, async () => {
      account = { ...target, sk: 'another-login' }
      return 'late response'
    })).rejects.toMatchObject({ code: 'conflict' })
    expect(() => reader.resources()).toThrow('changed')
  })

  it('explains login recovery without closing the stdio handshake or switching accounts', async () => {
    saveWorkspace(target, [project])
    let account = target
    await withHost(() => account, async (call) => {
      account = { ...target, sk: 'other-login' }
      expect(await call('resources')).toContain('Saved login changed')
    })
    await withHost(() => account, async (call) => {
      expect(await call('resources')).toContain('Restore the original login')
      expect(await call('read', { path: 'file' })).toContain('Cannot verify')
    })
  })

  it('keeps whole-file versions across range reads, including older devices, and scopes them to one project', async () => {
    saveWorkspace(target, [project, { ...project, deviceId: 'pc', uri: 'device://pc/projects/bridge', path: 'device/pc/projects/bridge' }])
    const requests = mock(
      { content: 'start v1\n', version: 'v1', offset: 1, nextOffset: 2 },
      { content: 'start v2\nend v2', version: 'v2' },
      { content: 'end v2', version: 'v2', offset: 2 },
      { content: 'start v2\nend v2', version: 'v2' },
      { content: 'end v2', version: 'v2', offset: 2 },
    )
    await withHost(() => target, async (call) => {
      const read = (offset: number, project = uri) => call('read', { project, path: 'file', limit: 1, offset })
      expect(await read(1)).toContain('offset=2')
      expect(await read(2, 'device://pc/projects/bridge')).toContain('end v2')
      const conflict = await call('read', { project: uri, path: './file', offset: 2, limit: 1 })
      expect(conflict).toContain('Restart read at offset=1')
      expect(conflict).not.toContain('end v2')
      expect(await read(1)).toContain('start v2')
      expect(await read(2)).toContain('end v2')
    })
    expect(requests).toHaveBeenCalledTimes(5)
  })

  it('returns usable rows below the output budget and continues after the last displayed row', async () => {
    saveWorkspace(target, [project])
    const listingVersion = 'b'.repeat(64)
    const entries = Array.from({ length: 480 }, (_, n) => ({ name: n + '界'.repeat(55), kind: 'file' }))
    const matches = Array.from({ length: 100 }, (_, n) => ({ path: 'a', line: n + 1, text: 'é'.repeat(300) }))
    const requests = mock(
      { entries, listingVersion, truncated: false },
      { entries: [{ name: 'tail', kind: 'file' }], listingVersion, truncated: false },
      { matches, truncated: false },
      { matches: [{ path: 'a', line: 101, text: 'tail' }], truncated: false },
    )
    await withHost(() => target, async (call) => {
      const page = async (tool: string, args: object, index: number) => {
        const first = await call(tool, args)
        expect(Buffer.byteLength(first)).toBeLessThan(48 * 1024)
        const offset = Number(first.match(/offset=(\d+)/)?.[1])
        expect(offset).toBeGreaterThan(0)
        expect(await call(tool, { ...args, offset })).toContain('tail')
        const body = JSON.parse(String(requests.mock.calls[index]![1]?.body))
        expect(body.offset).toBe(offset)
        if (tool === 'ls') expect(body.listingVersion).toBe(listingVersion)
      }
      await page('ls', {}, 1)
      await page('grep', { pattern: 'é' }, 3)
    })
  })

  it('serves only scoped reads, never accepts host-supplied paths to another root, grants, or commands', async () => {
    const client = new Client({ name: 'host', version: '1' })
    const server = workspaceServer(workspaceReader(() => target, join(root, 'src')))
    const left = new PassThrough()
    const right = new PassThrough()
    await server.connect(new StdioServerTransport(left, right))
    await client.connect(new StdioServerTransport(right, left))
    const call = (name: string, args: object) => client.callTool({ name, arguments: { ...args } })
    try {
      const { tools } = await client.listTools()
      expect(tools.map(t => t.name).sort()).toEqual(['get', 'grep', 'ls', 'read', 'resources'])
      for (const tool of tools) expect(tool.annotations?.readOnlyHint).toBe(true)
      expect(JSON.stringify(await call('resources', {}))).toContain('unbound')
      saveWorkspace(target, [project])
      const visible = JSON.stringify(await call('resources', {}))
      expect(visible).toContain(uri)
      for (const value of [binding, target.sk, root, target.baseUrl]) expect(visible).not.toContain(value)
      const fetcher = mock({ content: 'remote file', version: 'v1' })
      for (const path of ['../local', '/etc/hosts']) expect((await call('read', { path })).isError).toBe(true)
      for (const args of [{ id: 'other' }, { binding }, { root }, { action: 'edit' }, { sk: 'other' }]) {
        expect((await call('read', { ...args, path: 'file' })).isError).toBe(true)
      }
      expect(fetcher).not.toHaveBeenCalled()
      expect(JSON.stringify(await call('read', { path: 'file' }))).toContain('remote file')
      removeWorkspace(target)
      expect((await call('read', { path: 'file' })).isError).toBe(true)
    } finally {
      await client.close()
      await server.close()
    }
  })
})
