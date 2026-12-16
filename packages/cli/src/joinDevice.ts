import { pairingInputs } from '@tool-bridge/core/protocol'
import { confirm, isCancel } from '@clack/prompts'
import { Command } from 'commander'
import { resolveConnection, runForegroundDevice, withDeviceConnectionGlobalOpts } from './commands/connect'
import { installJoinedDaemon, preflightJoinedDaemon } from './daemon'
import { effectivePairingUser } from './pairingCredentials'
import { projectNameSchema } from './project/address'
import { printJson, printLine } from './output'
import { pairDevice } from './devicePairing'
import { CliError } from './http'
import { collect } from './args'

async function readInvite() {
  if (process.stdin.isTTY) throw new CliError('Pipe the one-time invitation on stdin.', 'invalid_argument')
  let value = ''
  for await (const chunk of process.stdin) {
    value += chunk.toString()
    if (value.length > 45) break
  }
  const token = pairingInputs.poll.safeParse({ deviceCode: value.replace(/\r?\n$/, '') })
  if (!token.success) throw new CliError('Invalid invitation. Copy the complete command.', 'invalid_argument')
  return token.data.deviceCode
}

/** A device-side join always uses its own credential. Personal keys are never a fallback. */
export function joinCommand() {
  return withDeviceConnectionGlobalOpts(new Command('join'))
    .description('Pair and start a persistent Linux device. Use --ttl for a temporary foreground connection.')
    .argument('[url]', 'Gateway origin')
    .option('--device-id <id>', 'Device name (defaults to this machine’s stable ID)')
    .option('--run-as <identity>', 'Require the effective user to match root or user. Does not elevate privileges.')
    .option('--allow <command>', 'Expose a shell command (repeatable, * grants all commands)', collect, [])
    .option('--fs <root>', 'Request a directory through interactive device-code pairing', collect, [])
    .option('--fs-readonly', 'Mount all requested directories read only')
    .option('--ttl <seconds>', 'Expire after 60–86400 seconds and stay in the foreground')
    .option('--foreground', 'Keep this process open instead of installing a system service')
    .option('--token-stdin', 'Redeem an invitation received on standard input')
    .option('--yes', 'Confirm the requested access and service installation')
    .action(async (url, opts) => {
      const asJson = Boolean(opts.json)
      const identity = effectivePairingUser()
      if (opts.runAs !== undefined && opts.runAs !== identity) {
        throw new CliError(`Running as ${identity}. Switch to the account named in the invitation, then run the original command.`, 'permission_denied')
      }
      if (opts.deviceId !== undefined && !projectNameSchema.safeParse(opts.deviceId).success) {
        throw new CliError('Invalid device ID. Use 1–63 lowercase letters, digits, dots, dashes or underscores.', 'invalid_argument')
      }
      if (opts.tokenStdin && (!opts.deviceId || !opts.runAs || (!url && !opts.baseUrl) || opts.fs.length)) {
        throw new CliError('Use the original invitation with its gateway, --device-id and --run-as.', 'invalid_argument')
      }
      const request = resolveConnection({ ...opts, url, pair: true })
      if ('sk' in request) throw new CliError('Expected a device pairing request.', 'conflict')
      const { deviceId, baseUrl, access, ttlSeconds } = request
      const persist = !ttlSeconds && !opts.foreground
      const full = access?.shell?.allow.includes('*')
      if (!opts.yes && (full || (persist && identity === 'root'))) {
        const warning = [
          `Join ${baseUrl} as ${deviceId} (${identity})?`,
          persist ? 'Start automatically at boot.' : 'Keep this terminal open.',
          full ? 'Authorized callers can execute ANY command on this host.' : '',
        ].filter(Boolean).join(' ')
        if (opts.tokenStdin || asJson || !process.stdin.isTTY || !process.stderr.isTTY) {
          throw new CliError(warning + ' Pass --yes to confirm.', 'permission_denied')
        }
        const answer = await confirm({ message: warning, initialValue: false, output: process.stderr })
        if (isCancel(answer) || !answer) throw new CliError('Join cancelled.')
      }
      if (persist) await preflightJoinedDaemon({ baseUrl, deviceId })
      const token = opts.tokenStdin ? await readInvite() : undefined
      // A failed service start can leave a valid saved pairing. An explicit
      // local retry with matching permissions can complete the install.
      const saved = await pairDevice(request, asJson, { token })
      const prepared = { deviceId, baseUrl, sk: saved.secret, expose: access ?? {} }
      if (!persist) {
        if (!asJson) printLine('Foreground connection. Keep this terminal open. Ctrl+C disconnects.')
        return runForegroundDevice({ ...prepared, pairingExpiresAt: saved.expiresAt }, asJson)
      }
      if (saved.expiresAt) throw new CliError('Temporary credentials cannot start a persistent service.', 'permission_denied')
      try {
        const status = await installJoinedDaemon(prepared)
        if (!status.active || !status.enabled || status.connection !== 'ready') {
          throw new CliError('The service has not confirmed an online connection.', 'unavailable')
        }
        if (asJson) printJson({ event: 'ready', mode: 'daemon', ...status })
        else printLine(`Online: ${deviceId} → ${baseUrl}. The service starts at boot. You can close this terminal.`)
      } catch (error) {
        const recovery = 'Pairing saved. Inspect tb daemon status and tb daemon logs. Retry tb join with the same device ID and permissions, without a new invitation.'
        if (error instanceof CliError) {
          error.hint = recovery
          throw error
        }
        throw new CliError(recovery, 'unavailable')
      }
    })
}
