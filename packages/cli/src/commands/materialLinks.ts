import type { WorkspaceLinkChange, WorkspaceLinks } from '@tool-bridge/sdk/client'
import { Command } from 'commander'
import { z } from 'zod/v4'
import { CliError, type Target, withClient } from '../http'
import { deviceApiTarget } from '../pairingCredentials'
import { safeJson } from '../workspace/material'
import { printJson, printLine } from '../output'
import { readReference } from './transfer'
import { withGlobalOpts } from '../args'

function revision(value: string) {
  if (!/^(?:0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new CliError('Use the exact revision from tb workspace links ls.', 'invalid_argument')
  }
  return Number(value)
}

function show(target: Target, result: WorkspaceLinks, json?: boolean) {
  safeJson(target, result)
  if (json) return printJson(result)
  printLine('Private links · revision ' + result.revision + ' · recorded versions, not current contents')
  for (const { id, left, right, status } of result.items) {
    printLine(id + ' · ' + status + ' · ' + left.uri + ' @ ' + left.version + ' ↔ ' + right.uri + ' @ ' + right.version)
  }
  for (const id of result.unavailable) printLine(id + ' · unavailable')
}

async function save(target: Target, change: WorkspaceLinkChange, json?: boolean) {
  const result = await withClient(target, client => client.workspace.changeLink(change)).catch((error: unknown) => {
    if (error instanceof CliError) error.hint = 'Read tb workspace links ls before another edit. Do not replay an unconfirmed change.'
    throw error
  })
  show(target, result, json)
}

export function materialLinksCommand() {
  const group = new Command('links').description('Manage explicit private links between two versioned Context entries across this login')
  group.addCommand(withGlobalOpts(new Command('ls'))
    .description('List stored references, their revision and any unavailable IDs. Does not read contents.')
    .action(async (opts) => {
      const target = deviceApiTarget(opts)
      show(target, await withClient(target, client => client.workspace.links({})), opts.json)
    }))
  group.addCommand(withGlobalOpts(new Command('propose'))
    .description('Propose a link between two single JSON references from tb workspace material')
    .argument('<left-file>').argument('<right-file>')
    .requiredOption('--if-revision <n>', 'Revision from tb workspace links ls')
    .action(async (leftFile, rightFile, opts) => {
      if (leftFile === '-' && rightFile === '-') throw new CliError('Only one reference can use stdin.', 'invalid_argument')
      const target = deviceApiTarget(opts)
      await save(target, {
        action: 'propose', revision: revision(opts.ifRevision),
        left: await readReference(leftFile, target.sk), right: await readReference(rightFile, target.sk),
      }, opts.json)
    }))
  for (const action of ['confirm', 'remove'] as const) {
    group.addCommand(withGlobalOpts(new Command(action))
      .description(action === 'confirm' ? 'Recheck both versions and record an explicit confirmation' : 'Remove a private link only, leaving both sources intact')
      .argument('<id>', 'Link ID')
      .requiredOption('--if-revision <n>', 'Revision from tb workspace links ls')
      .action(async (id, opts) => {
        if (!z.uuid().safeParse(id).success) throw new CliError('Expected a link ID.', 'invalid_argument')
        await save(deviceApiTarget(opts), { action, id: id.toLowerCase(), revision: revision(opts.ifRevision) }, opts.json)
      }))
  }
  return group
}
