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
  sk?: string
  timeout?: string
  yes?: boolean
}

function describe(origin: string, review: PairingReview): string {
  return [
    `Gateway: ${origin}`,
    `Device: ${review.deviceId} (device/${review.deviceId})`,
    `Registration: ${review.ttlSeconds ? review.ttlSeconds + ' seconds' : 'until revoked'}`,
    `Request: ${review.status} · expires ${review.expiresAt}`,
    'This device can register under its own path. Pairing alone shares no files or shell.',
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
    if (!opts.yes) {
      const details = describe(origin, review)
      if (opts.json || !process.stdin.isTTY || !process.stderr.isTTY) {
        throw new CliError(`${details}\nVerify the device and code, then pass --yes to ${action}.`, 'permission_denied')
      }
      const confirmed = await confirm({
        message: `${details}\nCheck code ${userCode} on the device. ${action === 'approve' ? 'Approve' : 'Deny'} pairing?`,
        initialValue: false,
        output: process.stderr,
      })
      if (isCancel(confirmed) || !confirmed) throw new CliError('Pairing decision cancelled')
    }
    const decision = { userCode, requestId: review.requestId }
    return action === 'approve' ? client.pairApprove(decision) : client.pairDeny(decision)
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
    .option('--yes', 'Confirm the decision after verifying the code and device')
    .action((code, opts) => reviewCommand(action, code, opts))
}
