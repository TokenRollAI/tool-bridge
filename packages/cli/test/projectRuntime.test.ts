import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { revokeProjectGrant, saveProjectGrant } from '../src/project/grants'
import { openProject, projectPath } from '../src/project/client'
import { createProjectRuntime } from '../src/project/runtime'
import { prepareConnect } from '../src/commands/connect'
import { projectOrigin } from '../src/project/address'
import { resetFetch, setFetch } from '../src/http'

const baseUrl = 'https://gateway.example'
const deviceId = 'mac'
const mount = 'projects/bridge'
const keyId = randomUUID()
let home: string
let root: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb-project-'))
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'config'))
  root = join(home, 'files')
  mkdirSync(root)
  writeFileSync(join(root, 'file.txt'), 'hello')
})

afterEach(() => {
  resetFetch()
  vi.unstubAllEnvs()
  vi.useRealTimers()
  rmSync(home, { force: true, recursive: true })
})

async function approve(id = keyId, editable = false, expiresAt?: string) {
  return saveProjectGrant(baseUrl, deviceId, {
    name: 'bridge', root, keyId: id, editable, commands: [], expiresAt,
  }, async () => {})
}

function invocation(args: Record<string, unknown>, id = keyId) {
  return {
    arguments: args, signal: new AbortController().signal,
    context: {
      caller: { owner: 'agent:review', keyId: id }, traceId: 'test',
      createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 30_000).toISOString(),
    },
  }
}

describe('project isolation', () => {
  it('validates HTTPS origins and forbids legacy exposure combinations', () => {
    for (const url of ['http://x.example', 'https://u:p@gateway', 'https://gateway/path', 'https://gateway/?cred=1']) {
      expect(() => projectOrigin(url)).toThrow()
    }
    expect(projectOrigin('http://[::1]:8787/')).toBe('http://[::1]:8787')
    const opts = { projects: true, baseUrl, deviceId, sk: 'fixture' }
    expect(prepareConnect(opts)).toMatchObject({ projects: true, expose: {} })
    for (const extra of [{ path: 'alt' }, { allow: ['pwd'] }, { fs: [root] }, { commandProfile: ['p'] }]) {
      expect(() => prepareConnect({ ...opts, ...extra })).toThrow(/projects/)
    }
  })

  it('requires a live authenticated caller and never advertises the root or credentials', async () => {
    const grant = await approve()
    const runtime = createProjectRuntime(baseUrl, deviceId)
    for (const token of [grant.binding, root, keyId]) expect(JSON.stringify(runtime.nodes)).not.toContain(token)
    const denied = { code: 'permission_denied' }
    const req = invocation({})
    await expect(runtime.invoke(mount, 'info', { ...req, context: undefined })).rejects.toMatchObject(denied)
    req.context.expiresAt = '2000-01-01T00:00:00.000Z'
    await expect(runtime.invoke(mount, 'info', req)).rejects.toMatchObject(denied)
    await expect(runtime.invoke(mount, 'info', invocation({ keyId }, randomUUID()))).rejects.toMatchObject(denied)
    await expect(runtime.invoke(mount, 'info', invocation({}))).resolves.toEqual({
      binding: grant.binding, editable: false, commands: [], name: 'bridge', deviceId,
    })
  })

  it('pins the binding, rechecks caller rights and does not allow widening via arguments', async () => {
    const first = await approve()
    const other = await approve(randomUUID(), true)
    const runtime = createProjectRuntime(baseUrl, deviceId)
    const invoke = (cmd: string, body: object) => runtime.invoke(mount, cmd, invocation({ binding: first.binding, ...body }))
    const file = { path: 'file.txt' }
    const edits = [{ oldText: 'hello', newText: 'changed' }]
    await expect(invoke('edit', { ...file, version: 'x', edits })).rejects.toMatchObject({ code: 'permission_denied' })
    await expect(invoke('run', { command: 'node --test' })).rejects.toMatchObject({ code: 'permission_denied' })
    await expect(invoke('run', { command: 'git diff --stat', cwd: '.' })).rejects.toMatchObject({ code: 'invalid_argument' })
    await expect(invoke('run', { command: 'pwd' })).rejects.toMatchObject({ code: 'invalid_argument' })
    await expect(invoke('read', { ...file, binding: other.binding })).rejects.toMatchObject({ code: 'conflict' })
    revokeProjectGrant(baseUrl, deviceId, 'bridge', first.keyId)
    await expect(invoke('read', file)).rejects.toMatchObject({ code: 'permission_denied' })
    await approve()
    await expect(invoke('read', file)).rejects.toMatchObject({ code: 'conflict' })
    await expect(runtime.invoke(mount, 'read', invocation({ binding: other.binding, ...file }, other.keyId)))
      .resolves.toMatchObject({ content: 'hello' })
  })

  it('does not commit pending edits on revocation or abort', async () => {
    for (const action of ['abort', 'revoke']) {
      const { binding } = await approve(keyId, true)
      const runtime = createProjectRuntime(baseUrl, deviceId)
      const file = { binding, path: 'file.txt' }
      const { version } = await runtime.invoke(mount, 'read', invocation(file)) as { version: string }
      const controller = new AbortController()
      const request = invocation({ ...file, version, edits: [{ oldText: 'hello', newText: 'changed' }] })
      const pending = runtime.invoke(mount, 'edit', { ...request, signal: controller.signal })
      if (action === 'abort') controller.abort()
      else revokeProjectGrant(baseUrl, deviceId, 'bridge', keyId)
      await expect(pending).rejects.toMatchObject({ code: 'permission_denied' })
      expect(readFileSync(join(root, 'file.txt'), 'utf8')).toBe('hello')
    }
  })

  it('identifies the same tree across grants but requires each recipient’s own binding', async () => {
    const writer = await approve(keyId, true)
    const reader = await approve(randomUUID())
    const runtime = createProjectRuntime(baseUrl, deviceId)
    const invoke = (cmd: string, body: object = {}) => runtime.invoke(mount, cmd, invocation({ binding: writer.binding, ...body }))
    const summary = await invoke('revision') as { revision: string }
    expect(summary).toEqual({ files: 1, bytes: 5, revision: expect.stringMatching(/^tb-project-v1:[0-9a-f]{64}$/) })
    const { revision } = summary
    await expect(invoke('revision', { binding: reader.binding })).rejects.toMatchObject({ code: 'conflict' })
    await expect(runtime.invoke(mount, 'revision', invocation({ binding: reader.binding }, reader.keyId))).resolves.toEqual(summary)
    await expect(invoke('list', { revision })).resolves.toEqual({
      revision, entries: [{ name: 'file.txt', kind: 'file' }], truncated: false,
    })
    const path = 'file.txt'
    const read = await runtime.invoke(mount, 'read', invocation({ binding: reader.binding, path, revision }, reader.keyId))
    expect(read).toEqual({ revision, content: 'hello', version: expect.any(String) })
    await expect(invoke('list', { revision: revision.toUpperCase() })).rejects.toMatchObject({ code: 'invalid_argument' })
    const edit = { path, revision, version: (read as { version: string }).version, edits: [{ oldText: 'hello', newText: 'other' }] }
    await expect(invoke('edit', edit)).rejects.toMatchObject({ code: 'invalid_argument' })
    await expect(invoke('run', { revision, command: 'node --test' })).rejects.toMatchObject({ code: 'invalid_argument' })
    writeFileSync(join(root, 'other'), 'hello')
    await expect(invoke('read', { revision, path })).rejects.toMatchObject({ code: 'conflict' })
    rmSync(join(root, 'other'))
    writeFileSync(join(root, path), 'world')
    await expect(invoke('list', { revision })).rejects.toMatchObject({ code: 'conflict' })
    await expect(invoke('grep', { revision, pattern: 'world' })).rejects.toMatchObject({ code: 'conflict' })
    await expect(invoke('read', { path })).resolves.toEqual({ content: 'world', version: expect.any(String) })
  })

  it('does not reuse a revision after a root replacement, even for identical bytes', async () => {
    const current = async () => {
      const { binding } = await approve()
      return createProjectRuntime(baseUrl, deviceId).invoke(mount, 'revision', invocation({ binding }))
    }
    const before = await current()
    revokeProjectGrant(baseUrl, deviceId, 'bridge', keyId)
    renameSync(root, join(home, 'previous'))
    mkdirSync(root)
    writeFileSync(join(root, 'file.txt'), 'hello')
    expect(await current()).not.toEqual(before)
  })

  it('stops a pending project review on abort or revocation', async () => {
    for (const action of ['abort', 'revoke']) {
      const { binding } = await approve()
      const runtime = createProjectRuntime(baseUrl, deviceId)
      const controller = new AbortController()
      const request = { ...invocation({ binding }), signal: controller.signal }
      const pending = runtime.invoke(mount, 'revision', request)
      if (action === 'abort') controller.abort()
      else revokeProjectGrant(baseUrl, deviceId, 'bridge', keyId)
      await expect(pending).rejects.toMatchObject({ code: 'permission_denied' })
    }
  })

  it('returns only requested lines, keeps line endings and pins the full file version', async () => {
    const { binding } = await approve()
    const runtime = createProjectRuntime(baseUrl, deviceId)
    const path = 'file.txt'
    const full = 'hello\r\n\n世界\nlast'
    writeFileSync(join(root, path), full)
    const read = (range: object) => runtime.invoke(mount, 'read', invocation({ binding, path, ...range }))
    const { version } = await read({}) as { version: string }
    expect(await read({ offset: 1, limit: 1 })).toEqual({ content: 'hello\r\n', version, offset: 1, nextOffset: 2 })
    expect(await read({ offset: 2, limit: 2 })).toEqual({ content: '\n世界\n', version, offset: 2, nextOffset: 4 })
    expect(await read({ offset: 4 })).toEqual({ content: 'last', version, offset: 4 })
    expect(await read({ offset: 5 })).toEqual({ content: '', version, offset: 5 })
    await expect(read({ offset: 0 })).rejects.toMatchObject({ code: 'invalid_argument' })
    await expect(read({ limit: 501 })).rejects.toMatchObject({ code: 'invalid_argument' })
    writeFileSync(join(root, path), full + ' updated')
    expect(await read({ limit: 1 })).toMatchObject({ version: expect.not.stringMatching(version) })
  })

  it('rejects an expired binding even while the socket remains connected', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { binding } = await approve(keyId, false, new Date(Date.now() + 1000).toISOString())
    const runtime = createProjectRuntime(baseUrl, deviceId)
    vi.setSystemTime(Date.now() + 1001)
    await expect(runtime.invoke(mount, 'list', invocation({ binding }))).rejects.toMatchObject({ code: 'permission_denied' })
  })

  it('only opens exact device project paths and rejects changed identities', async () => {
    const path = 'device/mac/projects/bridge'
    expect(projectPath('device://mac/projects/bridge')).toBe(path)
    for (const address of ['projects/bridge', 'device/mac/projects/..', path + '/read', 'device/mac/shell', 'device/mac/projects/x%2Fy']) {
      expect(() => projectPath(address)).toThrow()
    }
    const { binding } = await approve()
    const target = { baseUrl, sk: 'fixture' }
    const info = { name: 'bridge', deviceId, editable: false, commands: [], binding }
    setFetch(async () => Response.json(info))
    await expect(openProject(target, path, randomUUID())).rejects.toMatchObject({ code: 'conflict' })
    await expect(openProject(target, 'device/mac/projects/other')).rejects.toMatchObject({ code: 'conflict' })
    const project = await openProject(target, path)
    setFetch(async () => Response.json({ content: 'missing version' }))
    await expect(project.read('file')).rejects.toMatchObject({ code: 'internal' })
  })
})
