import { taskResults, workspaceMaterialSchema } from '@tool-bridge/core/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { SKRegistryStore } from '@tool-bridge/core'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { callDirect, resetFetch, setFetch } from '../src/http'
import { TEST_ADMIN_SK } from '../../app/test/fixtures'
import { createTestApp } from '../../app/test/harness'
import { runMain } from '../src/main'

const previousExit = process.exitCode
const baseUrl = 'https://tb.test'
const target = { baseUrl, sk: TEST_ADMIN_SK }
const to = 'agent://reviewer'
let home: string
let file: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb-task-materials-'))
  file = join(home, 'refs.json')
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'config'))
  vi.stubEnv('TB_BASE_URL', baseUrl)
  vi.stubEnv('TB_SK', target.sk)
  vi.stubEnv('TB_AGENT_SESSION_FILE', join(home, 'session.json'))
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
})

afterEach(() => {
  process.exitCode = previousExit
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  resetFetch()
  rmSync(home, { force: true, recursive: true })
})

async function run(...args: string[]) {
  const out = vi.mocked(process.stdout.write)
  const err = vi.mocked(process.stderr.write)
  out.mockClear()
  err.mockClear()
  const result = await runMain(args, { from: 'user' })
  const output = [...out.mock.calls, ...err.mock.calls].map(([s]) => String(s)).join('')
  expect(output).not.toContain(process.env.TB_SK)
  expect(output).not.toContain('Private fixture text')
  expect(output).not.toContain('"token"')
  return { ...result, output }
}

describe('CLI material files', () => {
  it('passes selected inputs and artifacts between two logins through SDK and the in-memory gateway', async () => {
    const tb = await createTestApp()
    setFetch((url, init) => tb.request(String(url), init))
    const path = 'ctx/notes'
    const worker = await new SKRegistryStore(tb.state).write({
      owner: 'agent:reviewer', scopes: [
        { pattern: 'system/agent/reviewer', actions: ['register'] }, { pattern: path, actions: ['read'] },
      ],
    }, new Date().toISOString())
    await callDirect(target, path + '/~register', { path, kind: 'context', description: 'Fixture', config: { kind: 'context', provider: 'storage' } })
    async function material(name: string) {
      await callDirect(target, path + '/write', { path: name, entry: { contentType: 'text/plain', content: 'Private fixture text' } })
      const response = await tb.request(baseUrl + '/~workspace/materials/resolve', {
        method: 'POST', headers: { 'content-type': 'application/json', 'authorization': 'Bearer ' + target.sk },
        body: JSON.stringify({ path, uri: 'context://notes/' + name }),
      })
      return workspaceMaterialSchema.parse(await response.json())
    }
    const inputs = [await material('a'), await material('b')]
    const artifact = await material('report')
    vi.stubEnv('TB_SK', worker.secret)
    expect(await run('agent', 'register', 'reviewer')).toMatchObject({ ok: true })
    expect(await run('agent', 'open', 'reviewer')).toMatchObject({ ok: true })
    vi.stubEnv('TB_SK', target.sk)
    writeFileSync(file, JSON.stringify(inputs))
    const delegate = ['delegate', to, 'Review', '--inputs', file, '--request-id', crypto.randomUUID()]
    const created = await run(...delegate, '--json')
    expect(created.ok, created.output).toBe(true)
    const { id } = taskResults.create.parse(JSON.parse(created.output))
    const replay = await run(...delegate)
    for (const ref of inputs) expect(replay.output).toContain('Input: ' + ref.uri + ' @ ' + ref.version)
    writeFileSync(file, JSON.stringify(inputs[0]))
    expect(await run(...delegate)).toMatchObject({ ok: false, code: 'conflict' })
    vi.stubEnv('TB_SK', worker.secret)
    expect(await run('task', 'claim', id)).toMatchObject({ ok: true })
    const complete = ['task', 'complete', id, 'Reviewed', '--artifacts', file]
    writeFileSync(file, JSON.stringify({ ...artifact, version: 'changed' }))
    expect(await run(...complete)).toMatchObject({ ok: false, code: 'conflict' })
    writeFileSync(file, JSON.stringify(artifact))
    const result = await run(...complete)
    expect(result.ok, result.output).toBe(true)
    expect(result.output).toContain('Artifact: ' + artifact.uri + ' @ ' + artifact.version)
    writeFileSync(file, JSON.stringify([artifact]))
    expect(await run(...complete)).toMatchObject({ ok: true })
    vi.stubEnv('TB_SK', target.sk)
    const receipt = await run('task', 'get', id, '--json')
    expect(JSON.parse(receipt.output)).toMatchObject({ id, inputs, artifacts: [artifact], report: 'Reviewed' })
  })

  it('rejects malformed files and conflicting flags before discovery, session access or delivery', async () => {
    const fetcher = vi.fn<typeof fetch>()
    setFetch(fetcher)
    const ref = { uri: 'context://notes/a', path: 'ctx/notes', sourceId: 'b'.repeat(64), version: 'v1' }
    const delegate = ['delegate', to, 'Review', '--inputs', file]
    const id = crypto.randomUUID()
    for (const value of ['[', '[]', '{}', JSON.stringify([ref, ref]), JSON.stringify({ ...ref, token: 'Private fixture text' })]) {
      writeFileSync(file, value)
      expect(await run(...delegate, '--project', 'bridge')).toMatchObject({ ok: false, code: 'invalid_argument' })
      expect(await run('task', 'complete', id, 'Done', '--artifacts', file)).toMatchObject({ ok: false, code: 'invalid_argument' })
    }
    writeFileSync(file, JSON.stringify(ref))
    expect(await run(...delegate, '--reference', ref.uri, '--revision', ref.version)).toMatchObject({ ok: false, code: 'invalid_argument' })
    expect(await run('task', 'decline', id, 'No', '--artifacts', file)).toMatchObject({ ok: false, kind: 'commander' })
    expect(await run('delegate', to, '--instruction-file', '-', '--inputs', '-')).toMatchObject({ ok: false, code: 'invalid_argument' })
    expect(fetcher).not.toHaveBeenCalled()
  })
})
