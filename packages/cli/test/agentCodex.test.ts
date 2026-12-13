import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { queueCodexHint } from '../src/agent/codex'

const thread = '019c4e19-5e44-7dd1-a46d-06ede5b3156f'
const task = randomUUID()
let dir: string
let capture: string

// Use a real child to exercise argv boundaries, cancellation and the env whitelist.
// Fully replace PATH so a broken test can never contact an installed Codex.
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tb-codex-hint-'))
  capture = join(dir, 'capture.json')
  vi.stubEnv('HOME', dir)
  vi.stubEnv('CODEX_HOME', join(dir, 'isolated'))
  vi.stubEnv('PATH', dir)
  for (const name of ['TB_SK', 'TB_BASE_URL', 'TB_AGENT_SESSION_FILE', 'OPENAI_API_KEY', 'CODEX_REMOTE', 'TB_CUSTOM']) {
    vi.stubEnv(name, 'private-' + name)
  }
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

function executable(extra = '') {
  writeFileSync(join(dir, 'codex'), `#!${process.execPath}
const fs = require('node:fs')
fs.writeFileSync(${JSON.stringify(capture)}, JSON.stringify({args: process.argv.slice(2), env: process.env}))
${extra}
`, { mode: 0o700 })
}

describe('Codex hint', () => {
  it.each(['', 'reviewer', '--resume', task + '\n', 'thread/' + task, 'tbk_sensitive'])('rejects non-UUIDs before starting Codex (%j)', async (id) => {
    const signal = new AbortController().signal
    for (const args of [[id, task], [thread, id]] as const) {
      await expect(queueCodexHint(args[0], args[1], signal)).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    expect(existsSync(capture)).toBe(false)
  })

  it('reports missing CLI without echoing input or environment', async () => {
    await expect(queueCodexHint(thread, task, new AbortController().signal)).rejects.toMatchObject({
      code: 'unavailable', retryable: false, message: expect.stringContaining('Codex CLI not found'),
    })
  })

  it('respects pre-cancelled subscriptions without exposing the abort reason', async () => {
    const signal = AbortSignal.abort(new Error('secret'))
    await expect(queueCodexHint(thread, task, signal)).rejects.toMatchObject({
      name: 'AbortError', message: 'Codex notification cancelled.',
    })
    expect(existsSync(capture)).toBe(false)
  })

  describe.skipIf(process.platform === 'win32')('local CLI', () => {
    it('addresses an exact thread with only a fixed notification and a task ID', async () => {
      executable()
      await queueCodexHint(thread.toUpperCase(), task.toUpperCase(), new AbortController().signal)
      const text = readFileSync(capture, 'utf8')
      const { args, env } = JSON.parse(text)
      expect(args).toEqual(['queue', '--thread', thread, '--message', expect.stringContaining(task)])
      expect(args[4]).toContain('Notification only.')
      expect(env.CODEX_HOME).toBe(join(dir, 'isolated'))
      expect(text).not.toMatch(/private-|--resume|--remote|TB_SK|TB_BASE_URL|TB_AGENT_SESSION_FILE/)
    })

    it('suppresses Codex stderr and treats a failed receipt as unknown', async () => {
      executable('process.stderr.write(\'private-error\'); process.exitCode = 9')
      const result = queueCodexHint(thread, task, new AbortController().signal)
      await expect(result).rejects.toMatchObject({ code: 'unavailable', outcome: 'unknown', retryable: false })
      await expect(result).rejects.not.toThrow(/private-error/)
    })

    it('stops in-flight delivery without replay or disclosure', async () => {
      executable('setInterval(() => {}, 500)')
      const controller = new AbortController()
      const result = queueCodexHint(thread, task, controller.signal)
      await vi.waitFor(() => expect(existsSync(capture)).toBe(true), { timeout: 3000 })
      controller.abort(new Error('private-cancellation'))
      await expect(result).rejects.toMatchObject({ code: 'unavailable', outcome: 'unknown', retryable: false })
      await expect(result).rejects.not.toThrow(/private-cancellation/)
    })
  })
})
