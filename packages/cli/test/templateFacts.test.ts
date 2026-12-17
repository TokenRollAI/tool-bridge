import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initWorkspace } from '../src/workspace/starter'
import { workspaceFacts } from '../src/workspace/facts'
import { recordActivity } from '../src/activity/store'
import { resetFetch, setFetch } from '../src/http'
import { buildProgram } from '../src/program'
import { runMain } from '../src/main'

const fetcher = vi.fn<typeof fetch>()
let dir: string
let root: string

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'tb-template-facts-')))
  vi.stubEnv('XDG_CONFIG_HOME', join(dir, 'config'))
  vi.stubEnv('HOME', dir)
  vi.stubEnv('TB_SK', undefined)
  vi.stubEnv('TB_BASE_URL', undefined)
  root = initWorkspace(join(dir, 'manager'), false, 'sample-label').root
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  setFetch(fetcher.mockReset())
})

afterEach(() => {
  resetFetch()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

function copy(name: string) {
  return readFileSync(join(root, name), 'utf8')
}

describe('installed manager template', () => {
  it('uses all selected facts for management, leaving historic brief scripts as opt-in examples', () => {
    const instructions = copy('AGENTS.md')
    const skill = copy('.agents/skills/tb-manager/SKILL.md')
    expect(instructions).toContain('tb workspace facts')
    expect(skill).toContain('tb workspace facts --json')
    expect(skill).not.toMatch(/workspace brief|--attention|优先检查|自动重派/)
    for (const field of ['coverage.boxes', 'unavailable', 'pullCoverage', 'coverage.gap', 'coverage.nextCursor']) {
      expect(skill).toContain(field)
    }
    for (const role of ['worker', 'reviewer']) {
      expect(copy('.agents/subagents/' + role + '.md')).toMatch(/同版/)
      expect(copy('.agents/subagents/' + role + '.md')).toContain('不执行项目命令')
    }
    expect(copy('README.md')).toContain('tb activity record sample-label')
    expect(copy('README.md')).toContain('node scripts/brief.mjs --demo')
    expect(copy('cron/manager.crontab')).toContain('brief.mjs')
  })

  it('documents the CLI switches that are actually registered without executing any instructions from files', () => {
    const readme = copy('README.md')
    const program = buildProgram()
    const examples = [
      ['workspace facts', ['--tasks', '--pages', '--work', '--journal', '--github', '--days', '--codex', '--agy', '--topic', '--after', '--counts-only', '--json']],
      ['workspace pin', ['--expect', '--approve']],
      ['workspace call', ['--expect', '--args-file']],
      ['workspace material', ['--json']],
      ['workspace open', ['--json']],
      ['workspace mcp', ['--tools', '--materials']],
      ['delegate', ['--inputs']],
      ['task complete', ['--artifacts']],
    ] as const
    for (const [path, flags] of examples) {
      expect(readme).toContain('tb ' + path)
      const command = path.split(' ').reduce((parent, name) => parent.commands.find(cmd => cmd.name() === name)!, program)
      for (const flag of flags) {
        expect(readme).toContain(flag)
        expect(command.options.some(option => option.long === flag), path + ' ' + flag).toBe(true)
      }
    }
  })

  it('returns the same offline observations to CLI and programmatic readers without adding judgments', async () => {
    vi.setSystemTime(new Date('2026-01-02T00:00:00Z'))
    await recordActivity('sample-label', { session: 'local-only', state: 'running' })
    await recordActivity('another', { session: 'other', state: 'waiting' })
    vi.setSystemTime(new Date('2026-01-02T04:00:00Z'))
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const direct = await workspaceFacts()
    expect(await runMain(['workspace', 'facts', '--json'], { from: 'user' })).toEqual({ ok: true })
    const output = stdout.mock.calls.map(([value]) => String(value)).join('')
    expect(JSON.parse(output)).toEqual(direct)
    expect(direct.sources).toMatchObject([{
      source: 'activity', counts: { total: 1 }, items: [{ state: 'running', updatedAt: '2026-01-02T00:00:00.000Z' }],
    }])
    expect(output).not.toMatch(/local-only|session|stale|priority|attention|suggest/)
    expect(fetcher).not.toHaveBeenCalled()
  })
})
