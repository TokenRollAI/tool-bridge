import { parseWorkspaceMaterial, type WorkspaceToolInfo } from '@tool-bridge/sdk/client'
import { stripVTControlCharacters } from 'node:util'
import { readFile } from 'node:fs/promises'
import { createHmac } from 'node:crypto'
import { Command } from 'commander'
import { approveWorkspaceTool, loadWorkspace } from '../workspace/store'
import { canonicalUri, workspaceReader } from '../workspace/resources'
import { deviceApiTarget } from '../pairingCredentials'
import { collect, withGlobalOpts } from '../args'
import { printJson, printLine } from '../output'
import { readStdinRaw } from '../stdin'
import { CliError } from '../cliError'
import { parseCallArgs } from './call'

function expected(info: WorkspaceToolInfo, id?: string) {
  if (id !== undefined && info.sourceId !== id) {
    throw new CliError('The expected source does not match this command.', 'conflict')
  }
}

export async function readReference(file: string, sk?: string) {
  try {
    const raw = file === '-' ? await readStdinRaw() : new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file))
    if (raw.length > 8192 || (sk && raw.includes(sk))) throw new Error()
    const ref = parseWorkspaceMaterial(JSON.parse(raw))
    if (sk && JSON.stringify(ref).includes(sk)) throw new Error()
    return ref
  } catch {
    throw new CliError('Expected a single versioned Context reference from tb workspace material --json.', 'invalid_argument')
  }
}

export function addTransferCommands(group: Command) {
  group.addCommand(withGlobalOpts(new Command('pin'))
    .description('Preview a bound read-only tool. Repeat with --approve to allow that exact source in this workspace.')
    .argument('<uri>', 'Exact bound tool URI, including the command')
    .option('--expect <sourceId>', 'Require the same physical source and contract as another worker')
    .option('--approve <fingerprint>', 'Approve the exact tool shown by the previous preview')
    .action(async (input, opts) => {
      const target = deviceApiTarget(opts)
      const workspace = loadWorkspace(target)
      if (!target.sk || !workspace) throw new CliError('Bind the exact command in this workspace first.', 'not_found')
      const uri = canonicalUri(input)
      const info = await workspaceReader(() => target).inspect(uri)
      expected(info, opts.expect)
      const approval = createHmac('sha256', target.sk).update(JSON.stringify([
        'tb.workspace.tool.v1', target.baseUrl, workspace.id, info.uri, info.path, info.sourceId,
      ])).digest('hex')
      if (opts.approve === undefined) {
        if (opts.json) return printJson({ ...info, approval })
        printLine(info.uri + ' · ' + info.provider + ' · ' + info.effect)
        printLine('Node ' + info.path + ' · source ' + info.sourceId)
        printLine('Input ' + JSON.stringify(info.inputSchema))
        printLine('To enable this exact command, repeat with --approve ' + approval)
        return
      }
      if (opts.approve !== approval) throw new CliError('The reviewed target changed. Preview it again.', 'conflict')
      approveWorkspaceTool(target, workspace, uri, info.sourceId)
      if (opts.json) return printJson({ ...info, pinned: true })
      printLine('Approved ' + info.uri + ' in this workspace. Unbind it to remove the approval.')
    }))

  group.addCommand(withGlobalOpts(new Command('call'))
    .description('Invoke an approved read-only command. Never falls back to an unbound tool.')
    .argument('<uri>', 'Exact approved tool URI')
    .argument('[json]', 'JSON arguments')
    .option('--args <json>', 'JSON arguments')
    .option('--arg <key=value>', 'Single argument (repeatable)', collect, [])
    .option('--args-file <file>', 'Read arguments from a file, or - for stdin')
    .option('--expect <sourceId>', 'Require this exact approved source')
    .action(async (uri, positional, opts) => {
      const args = await parseCallArgs(opts.args, opts.argsFile, positional, opts.arg)
      const result = await workspaceReader(() => deviceApiTarget(opts)).call(uri, args, opts.expect)
      printJson(opts.json ? result : result.content)
    }))

  group.addCommand(withGlobalOpts(new Command('material'))
    .description('Capture the source and current version of one bound storage Context entry. Use --json to hand it off.')
    .argument('<uri>', 'Exact bound context:// URI')
    .action(async (uri, opts) => {
      const result = await workspaceReader(() => deviceApiTarget(opts)).material(uri)
      printJson(result)
    }))

  group.addCommand(withGlobalOpts(new Command('open'))
    .description('Read an exact bound Context reference only if its source and version still match.')
    .argument('<file>', 'A single JSON reference from workspace material, or - for stdin')
    .action(async (file, opts) => {
      const target = deviceApiTarget(opts)
      const ref = await readReference(file, target.sk)
      const doc = await workspaceReader(() => deviceApiTarget(opts)).open(ref)
      if (opts.json) return printJson(doc)
      printLine(stripVTControlCharacters(doc.content).replace(/[^\P{C}\n\t]/gu, ' '))
    }))
}
