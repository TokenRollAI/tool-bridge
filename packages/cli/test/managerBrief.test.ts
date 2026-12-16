import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const script = fileURLToPath(new URL('../examples/manager/scripts/brief.mjs', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'tb-brief-'))
const cli = join(dir, 'fixture.mjs')
const local = {
  scope: 'local', atRoot: true, staleAfterMinutes: 30,
  counts: { running: 1, idle: 0, waiting: 0, ended: 0, stale: 0 },
}
const work = {
  scope: 'account', unavailable: 0,
  counts: { total: 2, attention: 1, active: 1, accepted: 0, closed: 0 },
}

writeFileSync(cli, `#!/usr/bin/env node
const args = ['workspace', 'brief', '--counts-only', '--json']
if (process.env.EXPECT_WORK === 'yes') args.push('--work')
if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(args)) process.exit(10)
process.stdout.write(process.env.SAMPLE)
`, { mode: 0o700 })
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function run(extra: string[], change: object = {}) {
  const sample = { version: 1, local, private: 'do-not-echo', ...change }
  return spawnSync(process.execPath, [script, '--tb', cli, ...extra], {
    encoding: 'utf8', cwd: dir,
    env: { PATH: process.env.PATH, EXPECT_WORK: extra.includes('--work') ? 'yes' : 'no', SAMPLE: JSON.stringify(sample) },
  })
}

describe.skipIf(process.platform === 'win32')('manager cron example', () => {
  it('is local by default and only suppresses a successful read with nothing to surface', () => {
    expect(run([]).stdout).toContain('本机活动简报')
    expect(run(['--only-alerts'])).toMatchObject({ stdout: '', stderr: '', status: 0 })
    expect(run(['--only-alerts'], { local: { ...local, counts: { ...local.counts, waiting: 1 } } }).stdout).toContain('需要输入')
    expect(run([], { work }).status).toBe(1)
    expect(run(['--work', '--demo']).status).toBe(1)
  })

  it('reads only opted-in counts, treats incomplete results as an alert and keeps details out of stdout', () => {
    const flags = ['--work', '--only-alerts']
    const visible = run(flags, { work })
    expect(visible.status).toBe(2)
    expect(visible.stdout).toContain('待判断 1')
    expect(visible.stdout + visible.stderr).not.toContain('do-not-echo')
    const quiet = { ...work, counts: { ...work.counts, active: 2, attention: 0 } }
    expect(run(flags, { work: quiet })).toMatchObject({ stdout: '', stderr: '', status: 0 })
    const hidden = run(flags, { work: { ...quiet, unavailable: 1 } })
    expect(hidden.status).toBe(2)
    expect(hidden.stdout).toContain('已不可见')
  })

  it('does not silently report missing, mismatched or malformed results as zero', () => {
    for (const sample of [{}, { work, version: 2 }, { work, local: { ...local, atRoot: false } },
      { work: { ...work, scope: 'other' } }, { work: { ...work, counts: { ...work.counts, total: 0 } } }]) {
      const result = run(['--work', '--only-alerts'], sample)
      expect(result).toMatchObject({ status: 1, stdout: '' })
      expect(result.stderr).not.toContain('do-not-echo')
    }
  })
})
