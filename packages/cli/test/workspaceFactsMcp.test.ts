import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { factsReader } from '../src/workspace/factsMcp'
import { recordActivity } from '../src/activity/store'
import { resetFetch, setFetch } from '../src/http'

let dir: string
let manifest: string
const target = { baseUrl: 'https://gateway.test', sk: 'tbk_fake_mcp_secret' }
const transport = vi.fn<typeof fetch>()
function declare(label: string) {
  writeFileSync(manifest, 'version: 1\nworkspace: ' + label + '\nresources: []\n')
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'tb-facts-host-')))
  vi.stubEnv('XDG_CONFIG_HOME', join(dir, 'config'))
  const cwd = join(dir, 'checkout')
  mkdirSync(cwd)
  manifest = join(cwd, '.tbconfig')
  vi.spyOn(process, 'cwd').mockReturnValue(cwd)
  setFetch(transport.mockReset().mockRejectedValue(new Error('private network error')))
})
afterEach(() => {
  resetFetch()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

describe('workspace MCP fact scope', () => {
  it('pins the host and label with no access to a saved account by default', async () => {
    declare('sample')
    await recordActivity('sample', { session: 'never-share', state: 'waiting' })
    await recordActivity('elsewhere', { session: 'other', state: 'running' })
    const login = vi.fn(() => target)
    const reader = await factsReader(login, {})
    expect(reader.sources).toEqual(['activity'])
    const output = await reader.read(false)
    expect(JSON.parse(output).sources[0].items).toEqual([{ state: 'waiting', updatedAt: expect.any(String) }])
    expect(output).not.toMatch(/never-share|other|secret/)
    expect(await reader.read(true)).not.toMatch(/sample|items|updatedAt/)
    expect(login).not.toHaveBeenCalled()
    expect(transport).not.toHaveBeenCalled()
    declare('another')
    await expect(reader.read(false)).rejects.toMatchObject({ code: 'conflict' })
  })

  it('discards a late result if the saved login or checked-out directory is replaced', async () => {
    declare('sample')
    let current = target
    const reader = await factsReader(() => current, { work: true })
    const reply = Promise.withResolvers<Response>()
    transport.mockImplementationOnce(async () => reply.promise)
    const pending = reader.read(false)
    await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce())
    current = { ...target, sk: 'different' }
    reply.resolve(Response.json({ revision: 1, observedAt: new Date().toISOString(), items: [], unavailable: 0 }))
    await expect(pending).rejects.toMatchObject({ code: 'conflict' })
    current = target
    renameSync(process.cwd(), process.cwd() + '-old')
    mkdirSync(process.cwd())
    declare('sample')
    await expect(reader.read(false)).rejects.toMatchObject({ code: 'conflict' })
    expect(transport).toHaveBeenCalledOnce()
  })
})
