import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resetFetch, setFetch } from '../src/http'
import { runMain } from '../src/main'

const origin = 'https://bridge.example'
const actor = 'tbk_fixture_personal'
const mount = 'tools/deepseek'
const operations = ['list_calendars', 'get_free_busy']
const local = { name: 'calendar', source: 'local' }
const external = { name: 'calendar', source: 'deepseek' }
const previousExit = process.exitCode
let home: string

function invoke(...args: string[]) {
  process.exitCode = 0
  return runMain(['assistant', 'name', ...args, '--json'], { from: 'user' })
}

function output(stream = process.stdout) {
  return vi.mocked(stream.write).mock.calls.map(([text]) => String(text)).join('')
}

function reply(value: unknown) {
  const request = vi.fn<typeof fetch>(async () => value instanceof Response ? value : Response.json(value))
  setFetch(request)
  return request
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb-lookup-'))
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'config'))
  vi.stubEnv('TB_BASE_URL', origin)
  vi.stubEnv('TB_SK', actor)
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  reply(local)
})

afterEach(() => {
  const logs = output() + output(process.stderr)
  process.exitCode = previousExit
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  resetFetch()
  rmSync(home, { force: true, recursive: true })
  expect(logs).not.toContain(actor)
  expect(logs).not.toContain('hidden_file_field')
  expect(logs).not.toContain('sk-hidden-credential')
})

describe('tb assistant name', () => {
  it('defaults to one gateway preview without selecting an external provider or registering anything', async () => {
    const request = reply(local)
    expect(await invoke(...operations)).toEqual({ ok: true })
    expect(request).toHaveBeenCalledTimes(1)
    const [url, init] = request.mock.calls[0]!
    expect(url).toBe(origin + '/~assistant/name')
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + actor)
    expect(JSON.parse(String(init?.body))).toEqual({ operations })
    expect(JSON.parse(output())).toEqual(local)
    expect(output(process.stderr)).toBe('')
  })

  it('requires approval before any request and displays the destination, fields and cost notice', async () => {
    const request = reply(external)
    expect(await invoke(...operations, '--deepseek', mount)).toMatchObject({ code: 'permission_denied' })
    expect(request).not.toHaveBeenCalled()
    for (const value of [origin, mount, ...operations, 'charges']) expect(output(process.stderr)).toContain(value)
    expect(JSON.parse(output()).error).toContain('--yes')
  })

  it('submits only approved operation names from the HTTP mount file', async () => {
    const file = join(home, 'tools.json')
    writeFileSync(file, JSON.stringify(operations.map(name => ({
      name, description: 'hidden_file_field', pathTemplate: '/private', method: 'GET', inputSchema: { token: actor },
    }))))
    const request = reply(external)
    expect(await invoke('--tools-file', file, '--deepseek', mount, '--yes')).toEqual({ ok: true })
    expect(request).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(request.mock.calls[0]![1]!.body))).toEqual({
      operations, deepseekPath: mount, allowExternal: true,
    })
    expect(JSON.parse(output())).toEqual(external)
  })

  it('preserves a local fallback reason and never replays an external request', async () => {
    const result = { ...local, reason: 'timeout' }
    const request = reply(result)
    expect(await invoke(...operations, '--deepseek', mount, '--yes')).toEqual({ ok: true })
    expect(JSON.parse(output())).toEqual(result)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('rejects missing, invalid, oversized and sensitive names before any output preview or network request', async () => {
    const file = join(home, 'tools.json')
    writeFileSync(file, JSON.stringify([{ name: 'foo', description: 'd', pathTemplate: '/', method: 'hidden_file_field' }]))
    const request = reply(local)
    for (const args of [
      [], ['--tools-file', file], ['foo', '--tools-file', file], ['--yes', 'foo'],
      ['no spaces'], ['x'.repeat(65)], Array.from({ length: 17 }, (_, i) => 'x' + i),
      [actor, '--deepseek', mount, '--yes'], ['sk-hidden-credential', '--deepseek', mount],
      ['foo', '--deepseek', 'tools/' + actor], ['foo', '--deepseek', 'https://not-a-mount.example'],
    ]) {
      expect(await invoke(...args)).toMatchObject({ ok: false, code: 'invalid_argument' })
    }
    expect(request).not.toHaveBeenCalled()
    expect(output(process.stderr)).toBe('')
  })

  it('will not switch away from the logged-in account even with --yes', async () => {
    const request = reply(external)
    const args = [...operations, '--deepseek', mount, '--yes']
    for (const flags of [['--base-url', 'https://other.example'], ['--sk', 'other'], ['--sk', 'other', '--base-url', 'https://other.example']]) {
      expect(await invoke(...args, ...flags)).toMatchObject({ ok: false, code: 'permission_denied' })
    }
    expect(request).not.toHaveBeenCalled()
  })

  it('does not echo raw provider or gateway errors', async () => {
    const request = reply(Response.json({ code: 'permission_denied', message: 'sk-hidden-credential', retryable: false }, { status: 403 }))
    expect(await invoke(...operations, '--deepseek', mount, '--yes')).toMatchObject({ code: 'permission_denied' })
    expect(request).toHaveBeenCalledTimes(1)
  })
})
