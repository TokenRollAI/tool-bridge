import { createDeviceInvite, type DeviceInviteInput } from '@tool-bridge/sdk/client'
import { pairingInputs } from '@tool-bridge/core/protocol'
import { confirm, isCancel } from '@clack/prompts'
import { spawn } from 'node:child_process'
import { Command } from 'commander'
import { collect, parsePositiveInt, withGlobalOpts } from '../args'
import { deviceApiTarget } from '../pairingCredentials'
import { printJson, printLine } from '../output'
import { CliError, withClient } from '../http'

function describe(origin: string, input: DeviceInviteInput, ssh?: string) {
  const access = input.allow?.join(', ') ?? 'off'
  return [
    `Join ${input.deviceId} to ${origin} as ${input.runAs}${ssh ? ' over SSH to ' + ssh : ''}.`,
    input.ttlSeconds ? `Foreground for ${input.ttlSeconds}s.` : 'Persistent Linux service, starts at boot.',
    `Shell: ${access === '*' ? 'ANY command' : access}.`,
    ...(input.allow ? [`Callers with read and call on device/${input.deviceId}/shell can pass arbitrary arguments as ${input.runAs}.`] : []),
  ].join(' ')
}

// Use the user's existing SSH alias and known hosts. Send the one-time command
// on stdin, never as the remote command (visible to process monitors).
async function deliver(host: string, command: string) {
  const message = 'SSH installation could not be confirmed. Check the device before issuing another invitation.'
  const env = { ...process.env }
  delete env.TB_SK
  delete env.TB_JOIN_TOKEN
  const child = spawn('ssh', [
    '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no',
    '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=15', '--', host, 'sh', '-s',
  ], { env, stdio: ['pipe', 2, 2] })
  return new Promise<void>((resolve, reject) => {
    const fail = () => reject(new CliError(message, 'unavailable'))
    child.once('error', fail)
    if (!child.stdin) return fail()
    child.stdin.once('error', fail)
    child.once('close', code => code === 0 ? resolve() : fail())
    child.stdin.end(`set -eu\n${command}\n`)
  })
}

export function deviceInviteCommand() {
  return withGlobalOpts(new Command('invite'))
    .description('Authorize a single device. Output is private and expires after five minutes.')
    .argument('<device-id>', 'Unique lowercase device ID')
    .option('--run-as <identity>', 'Expected target account: user or root', 'user')
    .option('--allow <command>', 'Permit a command (repeatable, * grants all commands)', collect, [])
    .option('--ttl <seconds>', 'Temporary foreground session, 60–86400 seconds')
    .option('--ssh <destination>', 'Run the install on a known SSH host or alias (long-term only)')
    .option('--yes', 'Confirm the registration scope and any requested installation')
    .addHelpText('after', `
Examples:
  tb device invite build-box
  tb device invite review --ttl 7200 --allow git
  tb device invite my-vps --run-as root --allow '*' --ssh root@my-vps
`)
    .action(async (deviceId, opts) => {
      const target = deviceApiTarget(opts)
      const parsed = pairingInputs.invite.safeParse({
        deviceId, runAs: opts.runAs, ttlSeconds: parsePositiveInt(opts.ttl, '--ttl'),
        ...(opts.allow.length && { allow: opts.allow }),
      })
      if (!parsed.success) {
        throw new CliError('Check the lowercase device ID, --run-as root|user, command names and duration (60–86400 seconds).', 'invalid_argument')
      }
      const input = parsed.data
      if (opts.ssh !== undefined && (!/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(opts.ssh)
        || opts.ttl !== undefined)) {
        throw new CliError('Use --ssh with a known SSH destination and a persistent invitation.', 'invalid_argument')
      }
      const summary = describe(target.baseUrl, input, opts.ssh)
      if (!opts.yes) {
        if (opts.json || !process.stdin.isTTY || !process.stderr.isTTY) {
          throw new CliError(summary + ' Pass --yes to confirm.', 'permission_denied')
        }
        const accepted = await confirm({ message: summary + ' Continue?', initialValue: false, output: process.stderr })
        if (isCancel(accepted) || !accepted) throw new CliError('Invitation cancelled.')
      }
      const invite = await withClient(target, client => createDeviceInvite(client, target.baseUrl, input))
      if (opts.json && !opts.ssh) return printJson(invite)
      process.stderr.write(`${summary}\nExpires ${invite.expiresAt}. Check with tb device inspect ${invite.userCode}.\n`)
      if (opts.ssh) {
        await deliver(opts.ssh, invite.command)
        const review = await withClient(target, client => client.pairInspect({ userCode: invite.userCode }))
        if (review.deviceId !== deviceId || review.status !== 'consumed') {
          throw new CliError('The remote command ended without confirming registration. Check tb device ls.', 'unavailable')
        }
        if (opts.json) printJson({ deviceId, status: review.status, mode: 'daemon' })
      } else {
        process.stderr.write('Run once on the target. Keep this short-lived credential out of shell history and logs.\n')
        printLine(invite.command)
      }
    })
}
