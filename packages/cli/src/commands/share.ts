import { parseResourceUri } from '@tool-bridge/sdk/client'
import { confirm, isCancel } from '@clack/prompts'
import { basename, resolve } from 'node:path'
import { Command, Option } from 'commander'
import { z } from 'zod/v4'
import {
  listProjectGrants,
  type ProjectGrant,
  projectGrantStatus,
  revokeProjectGrant,
  saveProjectGrant,
} from '../project/grants'
import { deviceApiTarget, deviceGateway, devicePairing } from '../pairingCredentials'
import { parsePositiveInt, resolveTarget, withGlobalOpts } from '../args'
import { projectNameSchema, projectOrigin } from '../project/address'
import { printJson, printLine } from '../output'
import { resolveDeviceId } from '../deviceId'
import { uniqueResource } from './discover'
import { CliError } from '../http'

function shareOptions(name: string) {
  return withGlobalOpts(new Command(name))
    .option('--device-id <id>', 'Device identity used by tb connect or tb daemon install')
}

interface ShareTarget {
  baseUrl?: string
  deviceId?: string
  sk?: string
  timeout?: string
}

function target(opts: ShareTarget) {
  if (opts.sk !== undefined || opts.timeout !== undefined) {
    throw new CliError('--sk and --timeout do not apply to local project shares')
  }
  const deviceId = resolveDeviceId(opts.deviceId)
  return { origin: projectOrigin(deviceGateway(deviceId, opts.baseUrl)), deviceId }
}

function recipient(value: string): string {
  if (!z.uuid().safeParse(value).success) {
    throw new CliError('--to requires a caller key ID (UUID), never a secret key', 'invalid_argument')
  }
  return value.toLowerCase()
}

// Resolve an optional alias only during the initial grant. Persist the exact recipient
// key and never resolve a potentially reassigned name when revoking an existing grant.
async function resolveRecipient(value: string, origin: string, opts: ShareTarget) {
  const ref = parseResourceUri(value)
  if (!ref) return { keyId: recipient(value) }
  if (ref.kind !== 'agent') throw new CliError('--to requires agent://<name> or a recipient key ID', 'invalid_argument')
  try {
    // The device's saved gateway is not evidence of a personal login on that gateway.
    if (!resolveTarget(opts).baseUrl) throw new CliError('No active login to resolve the recipient.', 'permission_denied')
    const target = deviceApiTarget(opts)
    if (target.baseUrl !== origin) throw new CliError('The active login and device use different gateways.', 'permission_denied')
    const hit = await uniqueResource(target, { query: value, kind: 'agent' })
    if (hit.kind !== 'agent' || hit.name !== ref.name || !hit.keyId) {
      throw new CliError('Unexpected agent identity. Use the recipient key ID.', 'conflict')
    }
    return { keyId: recipient(hit.keyId), uri: hit.uri }
  } catch (error) {
    if (error instanceof CliError && error.code === 'permission_denied') {
      error.hint = 'Use --to <public-key-id> or log in to this gateway to resolve the agent.'
    }
    throw error
  }
}

function projectName(value: string): string {
  if (!projectNameSchema.safeParse(value).success) {
    throw new CliError('Use --name with 1-63 lowercase letters, digits, dots, underscores or dashes, starting with a letter or digit', 'invalid_argument')
  }
  return value
}

function summary(grant: ProjectGrant): string {
  const scope = grant.editable ? 'read + edit existing files' : 'read only'
  return [
    `${grant.origin} · ${grant.deviceId}/projects/${grant.name}`,
    `${JSON.stringify(grant.root)} → key ${grant.keyId}`,
    `${scope} · ${grant.expiresAt ? 'until ' + grant.expiresAt : 'until revoked'}`,
    ...grant.commands,
  ].join('  ')
}

async function approve(grant: ProjectGrant, opts: { json?: boolean, yes?: boolean }, uri?: string): Promise<void> {
  if (opts.yes) return
  const details = [
    ...(uri ? [`Recipient: ${uri}`] : []),
    summary(grant),
    ...(grant.commands.includes('git diff --stat') ? ['Git output may reveal paths outside the file filter.'] : []),
    ...(grant.commands.includes('node --test') ? ['Tests run project code as this OS user with access beyond the shared directory.'] : []),
  ].join('\n')
  if (opts.json || !process.stdin.isTTY || !process.stderr.isTTY) {
    throw new CliError(`${details}\nPass --yes to approve this share.`, 'permission_denied')
  }
  const result = await confirm({ message: `${details}\nApprove this share?`, initialValue: false, output: process.stderr })
  if (isCancel(result) || !result) throw new CliError('Project share cancelled')
}

function addShareCommand() {
  return shareOptions('add')
    .description('Approve access to a local project (read only by default)')
    .argument('<root>', 'Directory to expose')
    .requiredOption('--to <recipient>', 'Caller key ID (UUID) or agent://<name> resolved via a login on the same gateway')
    .option('--name <alias>', 'Project name (default: lowercase directory name)')
    .option('--edit', 'Allow editing existing visible files')
    .option('--git-diff', 'Allow git diff --stat (may show paths outside the file filter)')
    .option('--node-test', 'Allow node --test (runs project code as this user, not sandboxed)')
    .option('--ttl <seconds>', 'Expire after this many seconds (default: until revoked)')
    .addOption(new Option('--temporary').hideHelp())
    .option('--yes', 'Approve the specified access without an interactive prompt')
    .action(async (root, opts) => {
      if (opts.temporary) throw new CliError('Use --ttl <seconds> for a temporary share', 'invalid_argument')
      const name = projectName(opts.name ?? basename(resolve(root)).toLowerCase())
      let expiresAt: string | undefined
      const seconds = parsePositiveInt(opts.ttl, '--ttl')
      if (seconds !== undefined) {
        if (seconds > 2_147_483_647) throw new CliError('--ttl exceeds 2147483647 seconds', 'invalid_argument')
        expiresAt = new Date(Date.now() + 1000 * seconds).toISOString()
      }
      const { origin, deviceId } = target(opts)
      if (devicePairing(origin, deviceId)?.access) {
        throw new CliError('This pairing is for shell or filesystem access. Choose a separate project device with --device-id.', 'permission_denied')
      }
      const { keyId, uri } = await resolveRecipient(opts.to, origin, opts)
      const grant = await saveProjectGrant(origin, deviceId, {
        name, root, keyId, editable: Boolean(opts.edit),
        commands: [
          ...(opts.gitDiff ? ['git diff --stat' as const] : []),
          ...(opts.nodeTest ? ['node --test' as const] : []),
        ],
        ...(expiresAt ? { expiresAt } : {}),
      }, input => approve(input, opts, uri))
      const hint = [
        `Device: tb connect --projects --device-id ${deviceId} --base-url '${origin}' (or on Linux: tb daemon install --projects --device-id ${deviceId} --base-url '${origin}')`,
        `Recipient (read-only): in the local project directory, run tb workspace bind device://${deviceId}/projects/${name} --base-url '${origin}'`,
        `Then refresh tb_workspace resources in the existing Codex or Pi window, or run tb workspace show --base-url '${origin}'`,
        `Optional separate Pi: tb project open device/${deviceId}/projects/${name} --base-url '${origin}'`,
      ].join('\n')
      if (opts.json) printJson({ grant, hint })
      else printLine(`Approved locally: ${summary(grant)}\n${hint}`)
    })
}

export function shareCommand() {
  const list = shareOptions('list')
    .description('List local project approvals, including expired and unavailable roots')
    .action((opts) => {
      const { origin, deviceId } = target(opts)
      const items = listProjectGrants(origin, deviceId, true).map(g => ({ ...g, status: projectGrantStatus(g) }))
      if (opts.json) printJson({ origin, deviceId, items })
      else if (!items.length) printLine(`No shares for ${deviceId} on ${origin}`)
      else for (const item of items) printLine(`${item.status}  ${summary(item)}`)
    })
  const revoke = shareOptions('revoke')
    .description('Revoke one recipient without deleting files or affecting other recipients')
    .argument('<name>', 'Project name')
    .requiredOption('--to <uuid>', 'Caller key ID')
    .action((value, opts) => {
      const keyId = recipient(opts.to)
      const name = projectName(value)
      const { origin, deviceId } = target(opts)
      revokeProjectGrant(origin, deviceId, name, keyId)
      if (opts.json) printJson({ origin, deviceId, name, keyId, revoked: true })
      else printLine(`Revoked ${name} for ${keyId} on ${deviceId} (${origin})`)
    })
  return new Command('share')
    .description('Manage local project approvals. Use tb share <root> --to agent://reviewer or --to <key-id>.')
    .addCommand(addShareCommand(), { isDefault: true })
    .addCommand(list)
    .addCommand(revoke)
}
