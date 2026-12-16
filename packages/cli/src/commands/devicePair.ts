import type { PairingReview } from '@tool-bridge/sdk/client'
import { confirm, isCancel } from '@clack/prompts'
import { Command } from 'commander'
import { deviceApiTarget } from '../pairingCredentials'
import { printJson, printLine } from '../output'
import { CliError, withClient } from '../http'
import { withGlobalOpts } from '../args'

interface ReviewOpts {
  baseUrl?: string
  json?: boolean
  requestId?: string
  sk?: string
  timeout?: string
  yes?: boolean
}

function describe(origin: string, review: PairingReview): string {
  const { access } = review
  const shell = access?.shell
  const fs = access?.fs
  return [
    `Gateway: ${origin}`,
    `Device: ${review.deviceId} (device/${review.deviceId})`,
    `Registration: ${review.ttlSeconds ? review.ttlSeconds + ' seconds' : 'until revoked'}`,
    `Request: ${review.status} · expires ${review.expiresAt}`,
    ...(access
      ? [
          `Device reports: ${access.runAs === 'root' ? 'root (UID 0)' : 'non-root user'}`,
          `Shell: ${!shell ? 'off' : shell.allow[0] === '*' ? 'ALL commands' : shell.allow.join(', ')}`,
          ...(shell
            ? [
                `Anyone with read and call on device/${review.deviceId}/shell can run these commands as ${access.runAs} with arbitrary arguments. File mounts do not restrict shell access.`,
              ]
            : []),
          ...(fs
            ? [
                `Files: ${fs.readOnly ? 'read only' : 'read and write'} for callers authorized on device/${review.deviceId}/fs`,
                ...fs.roots.map(root => '  ' + JSON.stringify(root)),
              ]
            : ['Files: no filesystem mount']),
          `Request ID: ${review.requestId}`,
        ]
      : ['This device can register under its own path. Pairing alone shares no files or shell.']),
  ].join('\n')
}

async function reviewCommand(action: 'inspect' | 'approve' | 'deny', userCode: string, opts: ReviewOpts) {
  const target = deviceApiTarget(opts)
  const origin = target.baseUrl
  const result = await withClient(target, async (client) => {
    const review = await client.pairInspect({ userCode })
    if (action === 'inspect') return review
    if (review.status !== 'pending') {
      throw new CliError(`This request is already ${review.status}. Use tb device inspect to check it.`, 'conflict')
    }
    if (opts.requestId !== undefined && opts.requestId !== review.requestId) {
      throw new CliError('The pairing request changed. Inspect the device code again.', 'conflict')
    }
    if (action === 'approve' && review.access && opts.yes && !opts.requestId) {
      throw new CliError('Inspect the requested access with tb device inspect first. Pass --request-id from that review with --yes.', 'permission_denied')
    }
    if (!opts.yes) {
      const details = describe(origin, review)
      if (opts.json || !process.stdin.isTTY || !process.stderr.isTTY) {
        const pin = action === 'approve' && review.access ? ' --request-id ' + review.requestId : ''
        throw new CliError(`${details}\nVerify the device and code, then pass --yes${pin} to ${action}.`, 'permission_denied')
      }
      const confirmed = await confirm({
        message: `${details}\nCheck code ${userCode} on the device. ${action === 'approve' ? 'Approve' : 'Deny'} pairing?`,
        initialValue: false,
        output: process.stderr,
      })
      if (isCancel(confirmed) || !confirmed) throw new CliError('Pairing decision cancelled')
    }
    const decision = { userCode, requestId: review.requestId }
    return action === 'approve' ? client.pairApprove({ ...decision, access: review.access }) : client.pairDeny(decision)
  })
  if (opts.json) printJson(result)
  else printLine(describe(origin, result))
}

function base(action: 'inspect' | 'approve' | 'deny') {
  return withGlobalOpts(new Command(action))
    .argument('<code>', 'Short code displayed on the device, e.g. M7KF-W2QP')
}

export function inspectPairingCommand() {
  return base('inspect')
    .description('Check the named device, duration and status before approving a pairing')
    .action((code, opts) => reviewCommand('inspect', code, opts))
}

export function decidePairingCommand(action: 'approve' | 'deny') {
  return base(action)
    .description(action === 'approve' ? 'Approve one device registration' : 'Deny one device registration')
    .option('--request-id <uuid>', 'Pin a previously inspected request. Required with --yes to approve shell or filesystem access.')
    .option('--yes', 'Confirm the decision after verifying the code and device')
    .action((code, opts) => reviewCommand(action, code, opts))
}
