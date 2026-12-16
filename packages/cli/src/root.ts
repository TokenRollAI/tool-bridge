import { Command, type CommandUnknownOpts, type OptionValues } from 'commander'
import pkg from '../package.json' with { type: 'json' }

const GLOBAL_OPTION_KEYS = ['json', 'baseUrl', 'sk', 'timeout'] as const

/**
 * 全局开关(每个子命令共享):
 * - `--json`:输出可解析 JSON。
 * - `--base-url` / `--sk`:覆盖环境变量与配置文件。
 * - `--timeout`:单请求等待上限(秒;默认 120)。
 *
 * 叶子命令也保留这些 option,让局部 help 自包含并保持历史调用兼容。
 */
export function withGlobalOpts<
  Args extends unknown[],
  Opts extends OptionValues,
  GlobalOpts extends OptionValues,
>(cmd: Command<Args, Opts, GlobalOpts>, defaultTimeoutSeconds?: number) {
  return cmd
    .option('--json', 'Output parseable JSON', false)
    .option('--base-url <url>', 'Gateway base URL (default: $TB_BASE_URL or config profile)')
    .option('--sk <sk>', 'Secret Key (default: $TB_SK or config profile)')
    .option(
      '--timeout <seconds>',
      defaultTimeoutSeconds === undefined
        ? 'Per-request HTTP wait limit in seconds (default: 120; not for long-running commands)'
        : 'Per-request HTTP wait limit in seconds, including pulling and preparing a candidate',
      defaultTimeoutSeconds?.toString(),
    )
}

/**
 * 把共享参数注册到根命令,并在 action 前合并到实际叶子命令。
 *
 * Commander 会把这些 option 解析到声明它们的命令,但 action 收到的是叶子 opts。
 * 这里把根命令上的显式值补到尚未显式设置同名参数的叶子命令,因此以下写法等价:
 * `tb --json sk list` / `tb sk --json list` / `tb sk list --json`。
 */
export function configureGlobalOpts<
  Args extends unknown[],
  Opts extends OptionValues,
  GlobalOpts extends OptionValues,
>(program: Command<Args, Opts, GlobalOpts>) {
  const configured = withGlobalOpts(program)
  configured.hook('preAction', (_thisCommand, actionCommand) => {
    for (const key of GLOBAL_OPTION_KEYS) {
      if (configured.getOptionValueSource(key) !== 'cli') continue
      if (actionCommand.getOptionValueSource(key) === 'cli') continue
      actionCommand.setOptionValueWithSource(key, configured.getOptionValue(key), 'cli')
    }
  })
  return configured
}

/** Prepared commands added with addCommand do not inherit Commander help settings. */
export function showGlobalOptionsInHelp(command: CommandUnknownOpts): void {
  const declaresGlobals = command.options.some(option =>
    ['--json', '--base-url', '--sk', '--timeout'].includes(option.long ?? ''),
  )
  command.configureHelp({
    ...command.configureHelp(),
    showGlobalOptions: Boolean(command.parent) && !declaresGlobals,
  })
  for (const child of command.commands) showGlobalOptionsInHelp(child)
}

export function createRoot() {
  const program = configureGlobalOpts(new Command('tb'))
    .version(pkg.version)
    .description(
      'tool-bridge CLI — one gateway for tools, context stores and devices.\nStart with `tb login`, explore with `tb discover` / `tb help <path>`, invoke with `tb call <path>`.\nGlobal options work before, between, or after subcommands.',
    )
    .helpCommand(false)
  // Feedback 是按需的排障入口；不保证每个路径都有记录，也不是每次调用的前置步骤。
  program.addHelpText(
    'after',
    `
Operational feedback (when troubleshooting):
  inspect recorded advice: tb feedback ls <path>    (when available, also included in \`tb help <path>\`)
  record a finding:        tb feedback submit <path> --title "<short summary>" --detail "<observed issue or verified remedy>"
  rate recorded advice:    tb feedback vote <path> <id> up|down`,
  )
  return program
}
