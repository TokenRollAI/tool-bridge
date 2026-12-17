import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Readable } from 'node:stream'
import { Command } from 'commander'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activityCommand } from '../src/commands/activity'
import { history } from '../src/activity/query'
import { configDir } from '../src/config'

let home: string
let root: string
let cwd: string
let stdout: string

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'tb-announce-hook-')))
  root = join(home, 'project')
  cwd = join(root, 'src')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(join(root, '.git'))
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'local'))
  vi.spyOn(process, 'cwd').mockReturnValue(home)
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout += String(chunk)
    return true
  })
  writeFileSync(join(root, '.tbconfig'), JSON.stringify({
    version: 1, workspace: 'api', resources: ['tool://issues/find', 'context://spec/Hidden.md'],
  }))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

async function hook(source: string, parameters: string[], event = 'SessionStart', folder: unknown = cwd) {
  stdout = ''
  const payload = source === 'agy'
    ? { hookEventName: event, conversationId: 'private-session', cwd: folder }
    : { hook_event_name: event, session_id: 'private-session', cwd: folder }
  const stdin = Readable.from([JSON.stringify(payload)])
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as typeof process.stdin)
  await new Command('tb').addCommand(activityCommand())
    .parseAsync(['activity', ...parameters, '--source', source], { from: 'user' })
  return stdout && JSON.parse(stdout)
}

describe('workspace startup announcements', () => {
  it.each(['codex', 'claude', 'agy', 'pi'])('addresses the %s host from its actual start folder, without writing', async (source) => {
    const result = await hook(source, ['announce'])
    const context = source === 'agy'
      ? result.injectSteps[0].systemMessage.systemMessage
      : source === 'pi' ? result.message : result.hookSpecificOutput.additionalContext
    expect(context).toContain('api')
    expect(context).toContain('2 resources')
    expect(context).toContain('tb workspace show')
    expect(context).not.toContain(root)
    expect(context).not.toMatch(/Hidden|private-session|approval|\/find/)
    expect(existsSync(configDir())).toBe(false)
    expect(await hook(source, ['announce'], 'SessionStart', home)).toEqual(source === 'agy' ? {} : '')
  })

  it('keeps the host-chosen activity label separate from manifest text and leaves the raw cwd off disk', async () => {
    const args = ['record', 'coding', '--history', '--announce']
    expect(await hook('codex', args)).toMatchObject({ hookSpecificOutput: { hookEventName: 'SessionStart' } })
    expect(await hook('codex', args, 'Stop')).toBe('')
    expect(await hook('codex', ['record', 'coding', '--history'])).toBe('')
    expect(history('coding').items.map(item => item.kind)).toEqual(['SessionStart', 'Stop', 'SessionStart'])
    expect(history('api').items).toHaveLength(0)
    expect(readFileSync(join(configDir(), 'activity/sessions.json'), 'utf8')).not.toContain(home)
  })

  it('does not follow relative, empty or invalid start directories back to a different project', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(root)
    for (const folder of ['src', '', null, 5, '../project', '/tmp/\u0000/']) {
      expect(await hook('claude', ['announce'], 'SessionStart', folder)).toBe('')
    }
    await expect(hook('codex', ['announce'], 'UserPromptSubmit')).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(existsSync(configDir())).toBe(false)
  })
})
