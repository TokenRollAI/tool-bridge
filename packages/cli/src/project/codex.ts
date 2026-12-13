import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { z } from 'zod/v4'
import { currentProfile, readConfig } from '../config'
import { CliError, type Target } from '../http'
import { codexEnv } from '../agent/codex'
import { projectOrigin } from './address'

const tools = ['ls', 'read', 'grep']

// The host starts its own stdio process. Use a saved profile and an absolute
// path, never a key, proof, project contents or a prompt in configuration.
export function codexReviewArgs(id: string, file: string) {
  if (!z.uuid().safeParse(id).success || !file || /[\p{Cc}]/u.test(file)) {
    throw new CliError('Expected a task ID and private session file.', 'invalid_argument')
  }
  const script = process.versions.bun ? [] : [resolve(process.argv[1]!)]
  const args = [...script, 'task', 'mcp', id, '--session-file', resolve(file)]
  const server = [
    'command=' + JSON.stringify(process.execPath), 'args=' + JSON.stringify(args),
    'enabled_tools=' + JSON.stringify(tools), 'required=true', 'env_vars=["XDG_CONFIG_HOME","NODE_EXTRA_CA_CERTS"]',
  ]
  return {
    stdio: args,
    argv: [
      '--no-daemon', '--sandbox', 'read-only', '-c', 'features.shell_tool=false',
      '-c', 'web_search="disabled"', '-c', 'mcp_servers.tb_review={' + server.join(',') + '}',
    ],
  }
}

export async function startCodexReview(target: Target, id: string, file: string, check: boolean) {
  const profile = currentProfile(readConfig())
  if (!profile || profile.sk !== target.sk || projectOrigin(profile.baseUrl) !== target.baseUrl) {
    throw new CliError('Use tb login with this same account before opening a Codex review.', 'permission_denied')
  }
  const { argv, stdio } = codexReviewArgs(id, file)
  const env = codexEnv()
  for (const name of ['TERM', 'COLORTERM', 'LANG', 'LC_ALL', 'NODE_EXTRA_CA_CERTS']) {
    if (process.env[name]) env[name] = process.env[name]
  }
  const cwd = await mkdtemp(join(tmpdir(), 'tb-codex-review-'))
  try {
    if (check) {
      // Read the effective configuration without sending a prompt to a model.
      const { stdout } = await promisify(execFile)('codex', [...argv, 'mcp', 'get', 'tb_review', '--json'],
        { env, cwd, timeout: 15_000, maxBuffer: 64 * 1024 })
      const config = JSON.parse(stdout)
      const transport = config?.transport
      if (config?.enabled !== true || transport?.type !== 'stdio' || transport.command !== process.execPath
        || JSON.stringify(config.enabled_tools) !== JSON.stringify(tools)
        || JSON.stringify(transport.args) !== JSON.stringify(stdio)) {
        throw new Error('Unexpected Codex configuration')
      }
      return
    }
    await new Promise<void>((done, fail) => {
      const child = spawn('codex', argv, { env, cwd, stdio: 'inherit' })
      const interrupt = () => {
        child.kill('SIGINT')
      }
      process.on('SIGINT', interrupt)
      child.once('error', fail)
      child.once('close', (code) => {
        process.off('SIGINT', interrupt)
        if (code === 0) done()
        else fail()
      })
    })
  } catch {
    throw new CliError('Codex review could not start or exited unsuccessfully. Check the local Codex CLI and tb task check.', 'unavailable')
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
