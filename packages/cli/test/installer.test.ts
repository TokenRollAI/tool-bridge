import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pkg from '../package.json' with { type: 'json' }

const platforms = [
  ['Linux', 'x86_64', 'tb-linux-x64'],
  ['Linux', 'aarch64', 'tb-linux-arm64'],
  ['Darwin', 'arm64', 'tb-darwin-arm64'],
  ['Darwin', 'x86_64', 'tb-darwin-x64'],
] as const
const token = 'fake-claim-$HOME * %s `whoami`'
const args = ['https://gateway', '--device-id', 'id', '--run-as', 'root', '--allow', '*', '--yes']
const render = join(import.meta.dirname, '../scripts/render-installer.mjs')

let home: string
let installed: string
let bin: string
let installer: string
const read = (name: string) => readFileSync(join(home, name), 'utf8')

function run(argv: string[], env: Record<string, string> = {}) {
  return spawnSync('/bin/sh', ['-axs', '--', ...argv], {
    input: installer,
    cwd: home,
    encoding: 'utf8',
    env: {
      HOME: home,
      PATH: bin,
      OS: 'Linux',
      CPU: 'x86_64',
      tb_join_secret: 'exported-variable-collision',
      ...env,
    },
    timeout: 5000,
  })
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tb install-'))
  installed = join(home, '.local/share/tool-bridge/cli', pkg.version)
  bin = join(home, 'bin')
  mkdirSync(bin)
  // No inherited credentials, real curl, Node or tb on the installer's PATH.
  const tools = ['id', 'stat', 'mkdir', 'mktemp', 'ln', 'chmod', 'rm', 'env', 'cat', 'cp']
  tools.push(process.platform === 'darwin' ? 'shasum' : 'sha256sum')
  for (const tool of tools) {
    const path = existsSync(`/usr/bin/${tool}`) ? `/usr/bin/${tool}` : `/bin/${tool}`
    symlinkSync(path, join(bin, tool))
  }
  const spy = `#!/bin/sh
env >> "$HOME/environment"
printf '%s\\n' "$0" "$@" >> "$HOME/commands"
`
  writeFileSync(join(bin, 'uname'), `${spy}
case "$1" in -s) echo "$OS" ;; -m) echo "$CPU" ;; esac
`, { mode: 0o700 })
  writeFileSync(join(bin, 'curl'), `${spy}
[ "$1" = -q ] || exit 2
while [ "$1" != -o ]; do shift || exit 2; done
printf '%s\\n' "$3" >> "$HOME/urls"
cp "$HOME/\${3##*/}" "$2" || exit 3
case "$FAULT" in
  corrupt) echo corrupt >> "$2" ;;
  interrupted) exit 22 ;;
  race) echo unrelated > "\${2%/*}/../tb" ;;
esac
`, { mode: 0o700 })
  for (const [, , name] of platforms) {
    writeFileSync(join(home, name), `${spy}
# ${name}
printf '%s\\n' "$@" > "$HOME/join-args"
cat > "$HOME/stdin"
exit "\${JOIN_STATUS:-0}"
`)
  }
  execFileSync(process.execPath, [render, home])
  installer = read('install.sh')
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

describe('release install.sh through sh -s --', () => {
  it.each(platforms)('installs and reuses %s %s without initiating join', (OS, CPU, asset) => {
    writeFileSync(join(bin, 'tb'), 'keep')
    const first = run([], { OS, CPU, TB_JOIN_TOKEN: token })
    expect(first.status, first.stderr).toBe(0)
    const binary = join(installed, 'tb')
    expect(first.stdout).toContain(binary)
    expect(readFileSync(binary, 'utf8')).toBe(read(asset))
    expect(statSync(binary).mode & 0o777).toBe(0o700)
    expect(statSync(installed).mode & 0o777).toBe(0o700)
    rmSync(join(bin, 'curl'))
    expect(run([], { OS, CPU }).status).toBe(0)
    expect(read('urls')).toBe(`https://github.com/TokenRollAI/tool-bridge/releases/download/cli-v${pkg.version}/${asset}\n`)
    expect(read('bin/tb')).toBe('keep')
    expect(readdirSync(installed)).toEqual(['tb'])
    expect(existsSync(join(home, 'join-args'))).toBe(false)
  })

  it('passes the token only on stdin under xtrace and allexport, preserving join exit status', () => {
    const result = run(args, { TB_JOIN_TOKEN: token, JOIN_STATUS: '17' })
    expect(result.status, result.stderr).toBe(17)
    expect(read('join-args').trimEnd().split('\n')).toEqual(['join', ...args, '--token-stdin'])
    expect(read('stdin')).toBe(token + '\n')
    expect(read('environment')).not.toMatch(/TB_JOIN_TOKEN=|tb_join_secret=/)
    expect(result.stdout + result.stderr + read('commands') + read('environment')).not.toContain('fake-claim')
  })

  it('leaves the device-code flow and permissions to join', () => {
    const result = run(['https://gateway'])
    expect(result.status, result.stderr).toBe(0)
    expect(read('join-args')).toBe('join\nhttps://gateway\n')
    expect(read('stdin')).toBe('')
  })

  it.each([
    ['interrupted', 'download failed'],
    ['corrupt', 'SHA-256 mismatch'],
    ['race', 'refusing to replace'],
  ])('cleans up a failed download (%s) and never runs it', (FAULT, message) => {
    const result = run(args, { FAULT, TB_JOIN_TOKEN: token })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(message)
    expect(result.stderr + read('environment') + read('commands')).not.toContain('fake-claim')
    expect(readdirSync(installed)).toEqual(FAULT === 'race' ? ['tb'] : [])
    if (FAULT === 'race') expect(readFileSync(join(installed, 'tb'), 'utf8')).toBe('unrelated\n')
    expect(existsSync(join(home, 'join-args'))).toBe(false)
  })

  it('refuses changed bytes and symlinks even on repeat installs', () => {
    expect(run([]).status).toBe(0)
    const binary = join(installed, 'tb')
    chmodSync(binary, 0o777)
    expect(run(args).stderr).toContain('group or world writable')
    chmodSync(binary, 0o700)
    writeFileSync(binary, 'different executable')
    expect(run(args).stderr).toContain('SHA-256 mismatch')
    expect(readFileSync(binary, 'utf8')).toBe('different executable')
    rmSync(binary)
    symlinkSync(join(home, 'missing'), binary)
    expect(run(args).stderr).toContain('refusing to replace')
    expect(existsSync(join(home, 'missing'))).toBe(false)
    expect(existsSync(join(home, 'join-args'))).toBe(false)
  })

  it('reports missing tools before accepting an unverified download', () => {
    rmSync(join(bin, 'curl'))
    expect(run(args).stderr).toContain('curl is required')
    rmSync(join(bin, process.platform === 'darwin' ? 'shasum' : 'sha256sum'))
    expect(run(args).stderr).toContain('requires sha256sum or shasum')
    expect(existsSync(join(home, 'urls'))).toBe(false)
  })

  it('rejects unsupported platforms and unsafe destinations before download', () => {
    expect(run(args, { CPU: 'i686' }).stderr).toContain('unsupported platform: Linux i686')
    expect(run(args, { HOME: '.' }).stderr).toContain('HOME must be an absolute path')
    symlinkSync(bin, join(home, '.local'))
    expect(run(args).stderr).toContain('expected a real directory')
    chmodSync(home, 0o777)
    expect(run(args).stderr).toContain('group or world writable')
    expect(existsSync(join(home, 'urls'))).toBe(false)
  })
})
