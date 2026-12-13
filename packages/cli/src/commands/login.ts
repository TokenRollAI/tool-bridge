import { isCancel, password, text } from '@clack/prompts'
import { Command } from 'commander'
import { resolveTarget, withGlobalOpts } from '../args'
import { readConfig, writeConfig } from '../config'
import { printJson, printLine } from '../output'
import { apiFetch, CliError } from '../http'

/** Keep prompts out of JSON output and never echo a pasted credential. */
async function prompt(message: string, secret = false): Promise<string> {
  const ask = secret ? password : text
  const value = await ask({ message, output: process.stderr })
  if (isCancel(value)) throw new CliError('Login cancelled')
  return value.trim()
}

/**
 * `tb login` —— 存 BaseURL + SK 到本地 profile(纯本地,无服务端接口)。
 *
 * 输入:`--base-url`/`--sk`(缺省则交互式提问);`--profile` 命名(默认 "default")。
 * 验证:`GET /~help` 带 Bearer——401 视为 SK 被拒;其它状态(含 403 无根读权但已认证)
 *       都视为 SK 被网关接受,写入配置并设为 current。文件权限 0600。
 */
export function loginCommand() {
  return withGlobalOpts(new Command('login'))
    .description('Store gateway base URL + SK to a local profile')
    .option('--profile <name>', 'Profile name', 'default')
    .action(async (opts) => {
      const asJson = Boolean(opts.json)
      const profile = String(opts.profile ?? 'default')
      let baseUrl = opts.baseUrl ?? process.env.TB_BASE_URL
      let sk = opts.sk ?? process.env.TB_SK
      if (!baseUrl && process.stdin.isTTY) baseUrl = await prompt('Gateway base URL: ')
      if (!sk && process.stdin.isTTY) sk = await prompt('Secret Key (SK)', true)
      if (!baseUrl)
        throw new CliError('base URL is required (pass --base-url or set TB_BASE_URL)')
      if (!sk) throw new CliError('SK is required (pass --sk or set TB_SK)')

      const normalized = baseUrl.replace(/\/+$/, '')
      const { timeoutMs } = resolveTarget({ timeout: opts.timeout })
      const res = await apiFetch(
        { baseUrl: normalized, sk, timeoutMs },
        { path: '/~help', accept: 'text' },
      )
      if (res.status === 401) {
        throw new CliError('SK rejected by gateway (401): check the key', 'permission_denied')
      }

      const config = readConfig()
      config.profiles[profile] = { baseUrl: normalized, sk }
      config.current = profile
      writeConfig(config)

      if (asJson) printJson({ ok: true, profile, baseUrl: normalized })
      else printLine(`logged in: profile "${profile}" → ${normalized}`)
    })
}
