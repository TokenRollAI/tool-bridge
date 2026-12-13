import { type NameSuggestionInput, parseNameSuggestionInput } from '@tool-bridge/sdk/client'
import { confirm, isCancel } from '@clack/prompts'
import { Command } from 'commander'
import { deviceApiTarget, resourceApiTarget } from '../pairingCredentials'
import { printJson, printLine } from '../output'
import { CliError, withClient } from '../http'
import { parseToolsFile } from '../registry'
import { withGlobalOpts } from '../args'

function previewInput(names: string[], opts: { deepseek?: string, toolsFile?: string }): NameSuggestionInput {
  if (opts.toolsFile !== undefined && names.length) {
    throw new CliError('Supply operation names or --tools-file, not both.', 'invalid_argument')
  }
  try {
    const operations = opts.toolsFile === undefined ? names : parseToolsFile(opts.toolsFile).map(tool => tool.name)
    // Validate before displaying any arguments or file contents in a confirmation.
    return parseNameSuggestionInput({
      operations, ...(opts.deepseek === undefined ? {} : { deepseekPath: opts.deepseek, allowExternal: true }),
    })
  } catch {
    throw new CliError('Expected 1–16 operation names or a valid HTTP tools file. Check the mount path and omit credentials.', 'invalid_argument')
  }
}

async function approveExternal(origin: string, input: NameSuggestionInput, opts: { json?: boolean, yes?: boolean }) {
  const details = [
    `Gateway: ${origin}`,
    `DeepSeek mount: ${input.deepseekPath}`,
    `Operation names: ${input.operations.join(', ')}`,
    'Sending these names to DeepSeek may incur charges.',
  ].join('\n')
  if (opts.yes || opts.json || !process.stdin.isTTY || !process.stderr.isTTY) {
    process.stderr.write(details + '\n')
    if (!opts.yes) throw new CliError('Review the names and pass --yes to send them to DeepSeek.', 'permission_denied')
    return
  }
  const result = await confirm({ message: details + '\nSend these names?', initialValue: false, output: process.stderr })
  if (isCancel(result) || !result) throw new CliError('External naming cancelled.', 'permission_denied')
}

export function assistantCommand() {
  const name = withGlobalOpts(new Command('name'))
    .description('Preview a resource name using gateway rules. Does not register anything.')
    .argument('[operations...]', '1–16 operation identifiers, e.g. list_calendars get_free_busy')
    .option('--tools-file <file>', 'Read names from an HTTP HttpToolDef[] JSON file instead of positional operations')
    .option('--deepseek <path>', 'Ask a mounted DeepSeek tool after approval. Requires system/secret admin and node read/call.')
    .option('--yes', 'Approve sending the operation names to --deepseek (required for non-interactive use)')
    .action(async (names: string[], opts) => {
      const input = previewInput(names, opts)
      const target = input.deepseekPath ? deviceApiTarget(opts) : resourceApiTarget(opts)
      if (target.sk && [...input.operations, ...(input.deepseekPath?.split('/') ?? [])].includes(target.sk)) {
        throw new CliError('Do not use a credential as an operation or a mount.', 'invalid_argument')
      }
      if (opts.yes && !input.deepseekPath) throw new CliError('--yes requires --deepseek', 'invalid_argument')
      if (input.deepseekPath) {
        const current = deviceApiTarget({})
        if (current.baseUrl !== target.baseUrl || current.sk !== target.sk) {
          throw new CliError('Log in to the selected gateway before requesting an external preview.', 'permission_denied')
        }
        await approveExternal(target.baseUrl, input, opts)
      }
      const result = await withClient(target, client => client.suggestName(input))
      if (opts.json) printJson(result)
      else printLine(`${result.name} (${result.source}${result.reason ? ', ' + result.reason : ''})`)
    })
  return new Command('assistant').description('Preview suggestions without changing the registry').addCommand(name)
}
