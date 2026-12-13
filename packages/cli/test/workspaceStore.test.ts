import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import lockfile from 'proper-lockfile'
import { tmpdir } from 'node:os'
import {
  forgetWorkspace, isWorkspaceFile, loadWorkspace, removeWorkspace, saveWorkspace, type WorkspaceEntry,
} from '../src/workspace/store'
import { ProjectFiles } from '../src/project/files'
import { configDir } from '../src/config'

const target = { baseUrl: 'https://gateway.example', sk: 'tbk_fixture_workspace' }
const tool: WorkspaceEntry = { uri: 'tool://issues', kind: 'tool', path: 'work/issues' }
const agent: WorkspaceEntry = { uri: 'agent://reviewer', kind: 'agent', keyId: randomUUID(), agentId: randomUUID() }
const project = (deviceId: string): WorkspaceEntry => ({
  uri: `device://${deviceId}/projects/bridge`, kind: 'context', deviceId,
  path: `device/${deviceId}/projects/bridge`, binding: randomUUID(),
})

let temp: string
let root: string
let sub: string

beforeEach(() => {
  temp = realpathSync(mkdtempSync(join(tmpdir(), 'tb-ws-')))
  root = join(temp, 'checkout')
  sub = join(root, 'src')
  mkdirSync(sub, { recursive: true })
  vi.stubEnv('XDG_CONFIG_HOME', join(temp, 'config'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(temp, { recursive: true, force: true })
})

function onlyFile() {
  const dir = join(configDir(), 'workspaces')
  const files = readdirSync(dir)
  expect(files).toHaveLength(1)
  return join(dir, files[0]!)
}

describe('workspace records', () => {
  it('uses the canonical directory, keeps secrets and project files out, and recognises a copied record', async () => {
    const alias = join(temp, 'alias')
    symlinkSync(root, alias, 'dir')
    writeFileSync(join(root, 'workspace.json'), '{"entries":[]}')
    expect(loadWorkspace(target, sub)).toBeUndefined()
    expect(existsSync(configDir())).toBe(false)
    const entries = [project('mac'), project('pc'), tool, agent,
      { uri: 'skill://team/Review', kind: 'skill', path: 'team' } as const]
    const first = saveWorkspace(target, entries, alias)
    expect(first).toMatchObject({ root, entries })
    expect(loadWorkspace({ ...target, baseUrl: 'https://GATEWAY.example:443/' }, sub)).toEqual(first)
    expect(readdirSync(root).sort()).toEqual(['src', 'workspace.json'])
    const file = onlyFile()
    const raw = readFileSync(file, 'utf8')
    expect(raw).not.toContain(target.sk)
    expect(isWorkspaceFile(raw)).toBe(true)
    expect(isWorkspaceFile('this mentions tool-bridge.workspace.v1')).toBe(false)
    expect(isWorkspaceFile('{"kind":"other"}')).toBe(false)
    writeFileSync(join(root, 'copied.json'), raw)
    await expect(new ProjectFiles(root).read('copied.json')).rejects.toMatchObject({ code: 'invalid_argument' })
    if (process.platform !== 'win32') {
      expect(statSync(dirname(file)).mode & 0o777).toBe(0o700)
      expect(statSync(file).mode & 0o777).toBe(0o600)
    }
    expect(loadWorkspace(target, temp)).toBeUndefined()
  })

  it('merges atomically by URI and changes the id only when the association changes', () => {
    const mac = project('mac')
    const first = saveWorkspace(target, [tool, mac], root)
    expect(saveWorkspace(target, [mac, tool, tool], root)).toEqual(first)
    for (const changed of [{ ...tool, path: 'elsewhere/issues' }, project('mac')]) {
      expect(() => saveWorkspace(target, [agent, changed], root)).toThrow(expect.objectContaining({ code: 'conflict' }))
      expect(loadWorkspace(target, root)).toEqual(first)
    }
    const second = saveWorkspace(target, [agent], root)
    expect(second.entries).toEqual([tool, mac, agent])
    expect(second.id).not.toBe(first.id)
    const third = removeWorkspace(target, tool.uri, root)
    expect(third?.entries).toEqual([mac, agent])
    expect(third?.id).not.toBe(second.id)
    expect(() => removeWorkspace(target, tool.uri, root)).toThrow(expect.objectContaining({ code: 'not_found' }))
    expect(removeWorkspace(target, undefined, root)).toBeUndefined()
    expect(loadWorkspace(target, sub)).toBeUndefined()
  })

  it('selects the nearest binding without modifying a parent or crossing a nested repository', () => {
    const first = saveWorkspace(target, [tool], root)
    const nested = join(sub, 'nested')
    mkdirSync(nested)
    expect(loadWorkspace(target, nested)).toEqual(first)
    expect(() => removeWorkspace(target, undefined, sub)).toThrow(expect.objectContaining({ code: 'not_found' }))
    const second = saveWorkspace(target, [agent], sub)
    expect(second.entries).toEqual([agent])
    expect(loadWorkspace(target, nested)).toEqual(second)
    expect(loadWorkspace(target, root)).toEqual(first)
    writeFileSync(join(nested, '.git'), 'gitdir: ../somewhere')
    expect(loadWorkspace(target, nested)).toBeUndefined()
    rmSync(join(nested, '.git'))
    mkdirSync(join(nested, '.git'))
    expect(loadWorkspace(target, nested)).toBeUndefined()
    const third = saveWorkspace(target, [project('mac')], nested)
    expect(loadWorkspace(target, nested)).toEqual(third)
    expect(removeWorkspace(target, third.entries[0]!.uri, nested)).toBeUndefined()
    expect(loadWorkspace(target, nested)).toBeUndefined()
  })

  it('never silently switches to a different login or inherits across a foreign record', () => {
    const other = { ...target, sk: 'tbk_other' }
    const wrongOrigin = { ...target, baseUrl: 'https://other.example' }
    saveWorkspace(other, [tool], root)
    const first = saveWorkspace(target, [project('mac')], sub)
    for (const account of [other, wrongOrigin, { ...target, sk: undefined }]) {
      const denied = expect.objectContaining({ code: 'permission_denied' })
      expect(() => loadWorkspace(account, sub)).toThrow(denied)
      expect(() => saveWorkspace(account, [agent], sub)).toThrow(denied)
      expect(() => removeWorkspace(account, undefined, sub)).toThrow(denied)
    }
    expect(loadWorkspace(target, sub)).toEqual(first)
  })

  it('rejects directory replacement even at an identical path until explicitly unbound', () => {
    saveWorkspace(target, [tool], root)
    const first = saveWorkspace(target, [agent], sub)
    renameSync(sub, join(temp, 'old'))
    mkdirSync(sub)
    const stale = expect.objectContaining({ code: 'conflict' })
    expect(() => loadWorkspace(target, sub)).toThrow(stale)
    expect(() => saveWorkspace(target, [tool], sub)).toThrow(stale)
    expect(() => removeWorkspace(target, agent.uri, sub)).toThrow(stale)
    expect(() => forgetWorkspace(sub)).toThrow(stale)
    removeWorkspace(target, undefined, sub)
    expect(saveWorkspace(target, [agent], sub).id).not.toBe(first.id)
  })

  it('forgets only an exact local binding after credential loss without returning it', () => {
    const missing = expect.objectContaining({ code: 'not_found' })
    expect(() => forgetWorkspace(root)).toThrow(missing)
    expect(existsSync(configDir())).toBe(false)
    const first = saveWorkspace(target, [agent], root)
    expect(() => forgetWorkspace(sub)).toThrow(missing)
    expect(loadWorkspace(target, root)).toEqual(first)
    const other = { ...target, sk: 'tbk_replacement_key' }
    saveWorkspace(target, [project('mac')], sub)
    expect(() => removeWorkspace(other, undefined, sub)).toThrow(expect.objectContaining({ code: 'permission_denied' }))
    expect(forgetWorkspace(sub)).toBeUndefined()
    expect(loadWorkspace(target, root)).toEqual(first)
    expect(() => forgetWorkspace(sub)).toThrow(missing)
    expect(saveWorkspace(other, [tool], sub).entries).toEqual([tool])
    expect(loadWorkspace(target, root)).toEqual(first)
  })

  it('rejects unauthenticated recovery on a different record root, malformed data or a directory symlink', () => {
    const original = saveWorkspace(target, [agent], root)
    const file = onlyFile()
    const alias = join(temp, 'alias')
    symlinkSync(root, alias, 'dir')
    expect(() => forgetWorkspace(alias)).toThrow()
    expect(loadWorkspace(target, root)).toEqual(original)
    const wrong = { ...JSON.parse(readFileSync(file, 'utf8')), root: sub }
    writeFileSync(file, JSON.stringify(wrong))
    expect(() => forgetWorkspace(root)).toThrow(expect.objectContaining({ code: 'conflict' }))
    expect(existsSync(file)).toBe(true)
    writeFileSync(file, '{malformed')
    expect(() => forgetWorkspace(root)).toThrow(expect.objectContaining({ code: 'unavailable' }))
    expect(readFileSync(file, 'utf8')).toBe('{malformed')
  })

  it('rejects malformed records and a valid JSON rewrite of the physical target', () => {
    saveWorkspace(target, [tool], root)
    const file = onlyFile()
    const data = JSON.parse(readFileSync(file, 'utf8'))
    data.entries[0].path = 'attacker/issues'
    writeFileSync(file, JSON.stringify(data))
    expect(() => loadWorkspace(target, sub)).toThrow(expect.objectContaining({ code: 'permission_denied' }))
    writeFileSync(file, '{broken')
    expect(() => loadWorkspace(target, sub)).toThrow(expect.objectContaining({ code: 'unavailable' }))
    expect(() => saveWorkspace(target, [tool], root)).toThrow(expect.objectContaining({ code: 'unavailable' }))
    expect(readFileSync(file, 'utf8')).toBe('{broken')
  })

  it('refuses a busy record and links, including links to private files', () => {
    const first = saveWorkspace(target, [tool], root)
    const file = onlyFile()
    const unlock = lockfile.lockSync(file, { realpath: false })
    try {
      expect(() => saveWorkspace(target, [agent], root)).toThrow(expect.objectContaining({ code: 'conflict' }))
      expect(() => forgetWorkspace(root)).toThrow(expect.objectContaining({ code: 'conflict' }))
    } finally {
      unlock()
    }
    expect(loadWorkspace(target, root)).toEqual(first)
    const other = join(temp, 'copy')
    linkSync(file, other)
    const denied = expect.objectContaining({ code: 'permission_denied' })
    expect(() => loadWorkspace(target, root)).toThrow(denied)
    expect(() => forgetWorkspace(root)).toThrow(denied)
    rmSync(file)
    symlinkSync(other, file)
    expect(() => removeWorkspace(target, undefined, root)).toThrow(denied)
    expect(() => forgetWorkspace(root)).toThrow(denied)
    expect(() => loadWorkspace(target, root)).toThrow(denied)
  })

  it.skipIf(process.platform === 'win32')('requires private storage and refuses to replace unsafe files', () => {
    saveWorkspace(target, [tool], root)
    const file = onlyFile()
    for (const item of [file, dirname(file), configDir()]) {
      const original = statSync(item).mode & 0o777
      chmodSync(item, original | 0o004)
      expect(() => loadWorkspace(target, sub)).toThrow(expect.objectContaining({ code: 'permission_denied' }))
      expect(() => saveWorkspace(target, [agent], root)).toThrow(expect.objectContaining({ code: 'permission_denied' }))
      expect(() => forgetWorkspace(root)).toThrow(expect.objectContaining({ code: 'permission_denied' }))
      chmodSync(item, original)
    }
  })

  it('refuses to create config in a project or under a symlink to it', () => {
    const alias = join(temp, 'alias')
    symlinkSync(root, alias, 'dir')
    for (const xdg of [join(root, '.config'), join(alias, 'other'), 'relative']) {
      vi.stubEnv('XDG_CONFIG_HOME', xdg)
      expect(() => saveWorkspace(target, [tool], root)).toThrow(expect.objectContaining({ code: 'invalid_argument' }))
    }
    expect(readdirSync(root)).toEqual(['src'])
  })

  it('validates resource identifiers and limits the final number after a merge', () => {
    const bad = expect.objectContaining({ code: 'invalid_argument' })
    for (const candidate of [
      { ...tool, uri: 'tool://../invalid' }, { ...tool, uri: 'tool://issues?secret=foo' },
      { ...tool, description: 'not persisted' }, { ...tool, path: target.sk },
      { ...project('mac'), deviceId: 'pc' }, { ...project('mac'), binding: 'invalid' },
    ]) expect(() => saveWorkspace(target, [candidate], root)).toThrow(bad)
    const entries = Array.from({ length: 24 }, (_, i) => ({ ...tool, uri: 'tool://test' + i, path: 'test' + i }))
    const first = saveWorkspace(target, entries, root)
    expect(() => saveWorkspace(target, [agent], root)).toThrow(bad)
    expect(loadWorkspace(target, root)).toEqual(first)
  })
})
