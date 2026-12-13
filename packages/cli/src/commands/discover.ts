import {
  type DiscoverInput, type DiscoverResult, parseResourceUri, RESOURCE_KINDS, type ResourceHit,
} from '@tool-bridge/sdk/client'
import { stripVTControlCharacters } from 'node:util'
import { Command } from 'commander'
import { CliError, type Target, withClient } from '../http'
import { parsePositiveInt, withGlobalOpts } from '../args'
import { resourceApiTarget } from '../pairingCredentials'
import { printJson, printLine, table } from '../output'

function cell(value = '') {
  return stripVTControlCharacters(value).replace(/\s+/g, ' ')
}

function printResults(page: DiscoverResult) {
  if (page.items.length) {
    printLine(table(['URI', 'NODE / KEY ID', 'PRESENCE', 'DESCRIPTION'], page.items.map(hit => [
      cell(hit.uri), cell(hit.path ?? hit.keyId), cell(hit.presence), cell(hit.description),
    ])))
  }
  if (page.partial) printLine('Incomplete results. Narrow the query, kind or path before choosing a target.')
  else if (page.state === 'not_found') printLine('No visible match.')
  else if (page.state === 'ambiguous') printLine('Multiple matches. Choose an explicit node path or a recipient key ID.')
}

export function discoverCommand() {
  return withGlobalOpts(new Command('discover'))
    .description('Find visible resources without opening a project or calling a tool')
    .argument('[query]', 'Name, keyword or resource URI (e.g. context://bridge)')
    .option('--kind <kind>', 'Resource kind: ' + RESOURCE_KINDS.join(' | '))
    .option('--exact', 'Require an exact name match')
    .option('--project', 'Only include shared device projects')
    .option('--path <node>', 'Restrict matches to a registered node path')
    .option('--limit <n>', 'Maximum number of matches (1–100)')
    .addHelpText('after', `
Examples:
  tb discover bridge --project
  tb discover tool://git/diff --json
  tb discover agent://reviewer`)
    .action(async (query: string | undefined, opts) => {
      const kind = RESOURCE_KINDS.find(value => value === opts.kind)
      if (opts.kind !== undefined && !kind) throw new CliError('Invalid --kind. Choose ' + RESOURCE_KINDS.join(', '), 'invalid_argument')
      if (query !== undefined && !query.trim()) throw new CliError('Query must not be empty', 'invalid_argument')
      if (opts.exact && !query) throw new CliError('--exact requires a query', 'invalid_argument')
      if (opts.path !== undefined && !opts.path.trim()) throw new CliError('--path requires a node', 'invalid_argument')
      if (opts.project && kind && kind !== 'context') throw new CliError('--project only supports --kind context', 'invalid_argument')
      const limit = parsePositiveInt(opts.limit, '--limit')
      if (limit !== undefined && limit > 100) throw new CliError('--limit must be between 1 and 100', 'invalid_argument')
      if (query !== undefined) parseResourceUri(query)
      const page = await withClient(resourceApiTarget(opts), client => client.discover({
        query, kind, path: opts.path, exact: opts.exact, project: opts.project, limit,
      }))
      if (opts.json) printJson(page)
      else printResults(page)
    })
}

/** A truncated list with one result is not a unique resolution. Never probe candidates by calling them. */
export async function uniqueResource(target: Target, input: DiscoverInput): Promise<ResourceHit> {
  const page = await withClient(target, client => client.discover({ ...input, exact: true }))
  if (page.partial || page.state === 'partial') {
    throw new CliError('Discovery is incomplete. Use a full node path or a recipient key ID.', 'unavailable')
  }
  if (page.state === 'not_found') {
    throw new CliError(input.kind === 'agent'
      ? 'No visible agent. Use the recipient key ID or ask an administrator to check the agent name.'
      : 'No visible resource with this name. Check the gateway, name and permissions.', 'not_found')
  }
  const hit = page.items[0]
  if (page.state !== 'found' || page.items.length !== 1 || !hit) {
    const error = new CliError('Multiple matches. Choose a full node path or a recipient key ID.', 'conflict')
    const choices = page.items.slice(0, 5).map(item => cell(item.path ?? item.keyId ?? item.uri))
    error.hint = 'Use tb discover to inspect matches. ' + choices.join(', ')
    throw error
  }
  // A registered agent can receive grants while its windows are offline. Bind
  // the grant to its key ID. Device/project bindings still require a live route.
  const offlineAgent = hit.kind === 'agent' && hit.agentId && hit.presence === 'offline'
  if (hit.presence && hit.presence !== 'online' && !offlineAgent) {
    throw new CliError('The requested resource is ' + hit.presence + '. Reconnect its device and retry.', 'unavailable')
  }
  return hit
}
