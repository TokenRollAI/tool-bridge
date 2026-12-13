import type { DiscoverResult, ResourceHit } from '@tool-bridge/sdk/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listProjectGrants } from '../src/project/grants'
import { storePairing } from '../src/pairingCredentials'
import { resetFetch, setFetch } from '../src/http'
import { writeConfig } from '../src/config'
import { runMain } from '../src/main'

const origin = 'https://bridge.example'
const personal = 'tbk_fixture_personal'
const deviceKey = 'tbk_fixture_device'
const deviceId = 'mac'
const path = 'device/mac/projects/bridge'
const project: ResourceHit = { kind: 'context', uri: 'context://bridge', name: 'bridge', project: true, path, deviceId, presence: 'online' }
const agent: ResourceHit = { kind: 'agent', uri: 'agent://reviewer', name: 'reviewer', keyId: randomUUID() }
const info = { name: 'bridge', binding: randomUUID(), deviceId, editable: false, commands: [] }
const previousExit = process.exitCode
const found = (...items: ResourceHit[]): DiscoverResult => ({ state: 'found', partial: false, items })
let home: string
let root: string

function mock(...results: unknown[]) {
  const fetcher = vi.fn<typeof fetch>(async () => {
    const next = results.shift()
    if (next === undefined) throw new Error('Unexpected request')
    return next instanceof Response ? next : Response.json(next)
  })
  setFetch(fetcher)
  return fetcher
}

function invoke(...args: string[]) {
  process.exitCode = 0
  vi.mocked(process.stdout.write).mockClear()
  vi.mocked(process.stderr.write).mockClear()
  return runMain(args, { from: 'user' })
}

function output(stream = process.stdout) {
  return vi.mocked(stream.write).mock.calls.map(([text]) => String(text)).join('')
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb-discover-'))
  root = join(home, 'bridge')
  mkdirSync(root)
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'config'))
  vi.stubEnv('TB_BASE_URL', origin)
  vi.stubEnv('TB_SK', personal)
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  mock()
})

afterEach(() => {
  const logs = output() + output(process.stderr)
  process.exitCode = previousExit
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  resetFetch()
  rmSync(home, { force: true, recursive: true })
  expect(logs).not.toContain(deviceKey)
  expect(logs).not.toContain(personal)
})

describe('tb discover', () => {
  it('maps filters to a single authenticated request and returns the unchanged partial page', async () => {
    const page = { ...found(project), state: 'partial', partial: true }
    const request = mock(page)
    expect(await invoke('--json', 'discover', 'bridge', '--kind', 'context', '--project', '--path', path,
      '--exact', '--limit', '10')).toEqual({ ok: true })
    expect(request).toHaveBeenCalledTimes(1)
    const [url, init] = request.mock.calls[0]!
    expect(url).toBe(origin + '/~discover')
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + personal)
    expect(JSON.parse(String(init?.body))).toEqual({
      query: 'bridge', kind: 'context', project: true, exact: true, path, limit: 10,
    })
    expect(JSON.parse(output())).toEqual(page)
    expect(output(process.stderr)).toBe('')
  })

  it('keeps the configured proxy prefix on ordinary resource requests', async () => {
    vi.stubEnv('TB_BASE_URL', origin + '/gateway/')
    const request = mock(found(agent))
    expect(await invoke('discover', '--json')).toEqual({ ok: true })
    expect(request.mock.calls[0]![0]).toBe(origin + '/gateway/~discover')
  })

  it('shows paths, presence and the reason a visible result is not sufficient', async () => {
    const request = mock({ ...found(project), state: 'partial', partial: true })
    expect(await invoke('discover')).toEqual({ ok: true })
    expect(JSON.parse(String(request.mock.calls[0]![1]!.body))).toEqual({})
    expect(output()).toContain('context://bridge')
    expect(output()).toContain(path)
    expect(output()).toContain('online')
    expect(output()).toContain('Incomplete')
  })

  it('rejects invalid options, address syntax and extra arguments before making a request', async () => {
    const request = mock()
    for (const args of [
      ['--kind', 'project'], ['--limit', '101'], ['--limit', '0'], ['--limit', '1.2'], ['--path', ' '],
      ['--exact'], ['--kind', 'agent', '--project'], ['one', 'two'], ['tool://foo/../bar'],
      [`agent://${personal}@example`],
    ]) {
      expect((await invoke('discover', ...args, '--json')).ok).toBe(false)
    }
    expect(request).not.toHaveBeenCalled()
  })
})

describe('project resolution', () => {
  it.each(['bridge', 'context://bridge'])('checks the local grant after exactly resolving %s', async (name) => {
    const request = mock(found(project), info)
    expect(await invoke('project', 'info', name, '--json')).toEqual({ ok: true })
    expect(request.mock.calls.map(([url]) => url)).toEqual([origin + '/~discover', origin + '/' + path + '/info'])
    expect(JSON.parse(String(request.mock.calls[0]![1]!.body))).toEqual({
      query: name, exact: true, kind: 'context', project: true,
    })
    expect(JSON.parse(output())).toEqual(info)
  })

  it.each([path, 'device://mac/projects/bridge', 'device://MAC/projects/BRIDGE'])('keeps the explicit project route %s direct', async (name) => {
    const request = mock(info)
    expect(await invoke('project', 'info', name, '--json')).toEqual({ ok: true })
    expect(request.mock.calls.map(([url]) => url)).toEqual([origin + '/' + path + '/info'])
  })

  it('never probes candidates or opens Pi for ambiguous, partial, missing, unverified or unavailable projects', async () => {
    const other = { ...project, path: 'device/lab/projects/bridge', deviceId: 'lab', presence: 'offline' as const }
    for (const [page, code] of [
      [{ ...found(project, other), state: 'ambiguous' }, 'conflict'],
      [{ ...found(project), state: 'partial', partial: true }, 'unavailable'],
      [{ state: 'not_found', items: [], partial: false }, 'not_found'],
      [found(other), 'unavailable'],
      [found({ ...project, presence: 'stale' }), 'unavailable'],
      [found({ ...project, deviceId: 'other' }), 'conflict'],
      [found({ ...project, project: undefined }), 'conflict'],
    ] as const) {
      const request = mock(page)
      expect(await invoke('project', 'open', 'bridge', '--check', '--json')).toMatchObject({ ok: false, code })
      if (page.state === 'ambiguous') {
        expect(JSON.parse(output()).hint).toContain('device/mac/projects/bridge')
        expect(JSON.parse(output()).hint).toContain('device/lab/projects/bridge')
      }
      expect(request).toHaveBeenCalledTimes(1)
    }
  })

  it('does not accept a context file or another scheme as a project', async () => {
    const request = mock()
    for (const query of ['context://bridge/README.md', 'agent://reviewer', 'tool://bridge', 'device://mac', 'device/mac/shell']) {
      expect(await invoke('project', 'info', query, '--json')).toMatchObject({ ok: false, code: 'invalid_argument' })
    }
    expect(request).not.toHaveBeenCalled()
  })

  it('continues to enforce the device grant after a visible match', async () => {
    const request = mock(found(project), Response.json({ code: 'permission_denied', message: 'No grant', retryable: false }, { status: 403 }))
    expect(await invoke('project', 'info', 'bridge', '--json')).toMatchObject({ ok: false, code: 'permission_denied' })
    expect(request).toHaveBeenCalledTimes(2)
  })
})

describe('resource help and grants', () => {
  it.each([
    ['tool://git/diff', { name: 'git', uri: 'tool://git/diff', kind: 'tool', selector: 'diff', path: 'tools/git' }, 'tools/git/diff'],
    ['device://mac/projects/bridge', project, path],
    ['device://mac', { name: 'mac', uri: 'device://mac', kind: 'device', path: 'device/mac' }, 'device/mac'],
    ['skill://team/review', { name: 'team', kind: 'skill', selector: 'review', uri: 'skill://team/review', path: 'skills/team' }, 'skills/team'],
    ['context://bridge/Work.ts', { ...project, selector: 'Work.ts', uri: 'context://bridge/Work.ts' }, path],
  ] as const)('looks up the correct node or command for %s without invoking it', async (uri, hit, expected) => {
    const request = mock(found(hit), new Response('visible help'))
    expect(await invoke('help', uri, '--md')).toEqual({ ok: true })
    expect(request.mock.calls.map(([url]) => url)).toEqual([origin + '/~discover', origin + '/' + expected + '/~help'])
    expect(request.mock.calls[1]![1]?.method).toBe('GET')
    expect(output()).toBe('visible help\n')
  })

  it('shows a visible agent identity without treating it as a callable node', async () => {
    const request = mock(found(agent))
    expect(await invoke('help', agent.uri, '--json')).toEqual({ ok: true })
    expect(JSON.parse(output())).toEqual(agent)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('checks the actor before approval, persists only the resolved key, and revokes by ID without rediscovery', async () => {
    const request = mock(found(agent), found(agent))
    const args = ['share', root, '--device-id', deviceId, '--to', agent.uri, '--json']
    expect(await invoke(...args)).toMatchObject({ ok: false, code: 'permission_denied' })
    expect(JSON.parse(output()).error).toContain(agent.uri)
    expect(JSON.parse(output()).error).toContain(agent.keyId)
    expect(listProjectGrants(origin, deviceId)).toHaveLength(0)
    expect(await invoke(...args, '--yes')).toEqual({ ok: true })
    expect(JSON.parse(String(request.mock.calls[1]![1]!.body))).toEqual({ kind: 'agent', query: agent.uri, exact: true })
    const grants = listProjectGrants(origin, deviceId)
    expect(grants).toMatchObject([{ keyId: agent.keyId }])
    expect(JSON.stringify(grants)).not.toContain(agent.uri)
    const revoke = ['share', 'revoke', 'bridge', '--device-id', deviceId, '--to']
    expect((await invoke(...revoke, agent.uri, '--json')).ok).toBe(false)
    expect(await invoke(...revoke, agent.keyId!, '--json')).toEqual({ ok: true })
    expect(request).toHaveBeenCalledTimes(2)
    expect(listProjectGrants(origin, deviceId)).toHaveLength(0)
  })

  it('grants a registered offline agent access by its key ID, never its profile ID', async () => {
    const agentId = randomUUID()
    mock(found({ ...agent, agentId, presence: 'offline' }))
    expect(await invoke('share', root, '--to', agent.uri, '--device-id', deviceId, '--json', '--yes')).toEqual({ ok: true })
    const grants = listProjectGrants(origin, deviceId)
    expect(grants).toMatchObject([{ keyId: agent.keyId }])
    expect(JSON.stringify(grants)).not.toContain(agentId)
  })

  it('does not grant access from incomplete, ambiguous or mismatched identities even with --yes', async () => {
    for (const page of [
      { ...found(agent, { ...agent, keyId: randomUUID() }), state: 'ambiguous' },
      { ...found(agent), state: 'partial', partial: true },
      found({ ...agent, name: 'other', uri: 'agent://other' }),
      found({ ...agent, keyId: undefined }),
      found({ ...agent, presence: 'offline' }),
    ]) {
      const request = mock(page)
      expect((await invoke('share', root, '--to', agent.uri, '--device-id', deviceId, '--json', '--yes')).ok).toBe(false)
      expect(request).toHaveBeenCalledTimes(1)
      expect(listProjectGrants(origin, deviceId)).toHaveLength(0)
    }
  })

  it('never sends a paired device credential or an implicit personal key to a different gateway', async () => {
    vi.stubEnv('TB_SK', undefined)
    vi.stubEnv('TB_BASE_URL', undefined)
    storePairing({ origin, deviceId, keyId: randomUUID(), secret: deviceKey })
    const request = mock()
    const share = ['share', root, '--to', agent.uri, '--device-id', deviceId, '--json', '--yes']
    expect(await invoke(...share)).toMatchObject({ code: 'permission_denied' })
    vi.stubEnv('TB_SK', personal)
    expect(await invoke(...share)).toMatchObject({ code: 'permission_denied' })
    vi.stubEnv('TB_SK', undefined)
    writeConfig({ current: 'admin', profiles: { admin: { baseUrl: 'https://other.example', sk: personal } } })
    for (const args of [share, ['discover', 'bridge', '--base-url', origin], ['help', project.uri, '--base-url', origin]]) {
      expect(await invoke(...args)).toMatchObject({ code: 'permission_denied' })
    }
    expect(request).not.toHaveBeenCalled()
    expect(listProjectGrants(origin, deviceId)).toHaveLength(0)
  })
})
