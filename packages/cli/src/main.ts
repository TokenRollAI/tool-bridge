import { CommanderError, type CommandUnknownOpts } from 'commander'
import { createRoot, showGlobalOptionsInHelp } from './root'
import { activityCommand } from './commands/activity'
import { reportError } from './output'
import { CliError } from './cliError'

function overrideExits(cmd: CommandUnknownOpts): void {
  cmd.exitOverride()
  cmd.configureOutput({ writeErr: () => {} })
  for (const child of cmd.commands) overrideExits(child)
}

/**
 * 只认 Commander 实际解析为 CLI option 的 `--json`。
 *
 * 不能扫描裸 argv：`--json` 可能位于 `--` 之后，属于 positional value，
 * 此时即使其它参数触发解析错误，也不应切换成 JSON 错误输出。
 */
function parsedJsonMode(cmd: CommandUnknownOpts): boolean {
  if (cmd.getOptionValueSource('json') === 'cli' && cmd.getOptionValue('json') === true) {
    return true
  }
  return cmd.commands.some(parsedJsonMode)
}

// Keep error objects out of newline-delimited event streams.
function errorStream(program: CommandUnknownOpts) {
  const agent = program.commands.find(item => item.name() === 'agent')
  const watching = program.args[0] === 'agent' && agent?.args[0] === 'watch'
    && !agent.commands.find(item => item.name() === 'watch')?.getOptionValue('once')
  const stdio = (program.args[0] === 'workspace' || program.args[0] === 'task')
    && program.commands.find(command => command.name() === program.args[0])?.args[0] === 'mcp'
  return watching || stdio || program.args[0] === 'sub' ? process.stderr : process.stdout
}

export interface RunMainOptions {
  /** 测试只改变 argv 形状，仍必须经过生产 catch/reportError。 */
  from?: 'node' | 'user'
}

export type RunMainResult
  = | { ok: true }
    | { code?: string, kind: 'action' | 'commander', ok: false }

/** 生产 CLI 唯一错误边界：action 必须自然 reject 到这里。 */
export async function runMain(
  argv: string[],
  options: RunMainOptions = {},
): Promise<RunMainResult> {
  let program = createRoot()
  overrideExits(program)
  try {
    // Let Commander resolve global option values and `--` before choosing which
    // commands to load. parseOptions mutates the root, so parseAsync starts fresh.
    const { operands } = program.parseOptions(options.from === 'user' ? argv : argv.slice(2))
    if (operands[0] === 'activity') {
      program = createRoot().addCommand(activityCommand())
      showGlobalOptionsInHelp(program)
    } else {
      const { buildProgram } = await import('./program')
      program = buildProgram()
    }
    overrideExits(program)
    await program.parseAsync(argv, { from: options.from ?? 'node' })
    return { ok: true }
  } catch (error) {
    if (error instanceof CommanderError) {
      if (error.code === 'commander.helpDisplayed' || error.code === 'commander.version') {
        process.exitCode = 0
        return { ok: true }
      }
      const message = error.message.replace(/^error:\s*/, '')
      reportError(
        parsedJsonMode(program),
        new CliError(message, error.code),
        error.exitCode,
        errorStream(program),
      )
      return { ok: false, kind: 'commander', code: error.code }
    }
    const { isTBError } = await import('@tool-bridge/core')
    const failure = isTBError(error) ? new CliError(error.message, error.code, error.retryable) : error
    reportError(parsedJsonMode(program), failure, 1, errorStream(program))
    return {
      ok: false,
      kind: 'action',
      ...(failure instanceof CliError && failure.code !== undefined ? { code: failure.code } : {}),
    }
  }
}
