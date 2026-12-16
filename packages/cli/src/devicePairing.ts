import type { PairingStartInput, PairingStartResult } from '@tool-bridge/sdk/client'
import { samePairingAccess } from '@tool-bridge/core/protocol'
import { setTimeout as sleep } from 'node:timers/promises'
import pRetry from 'p-retry'
import { checkedPairingAccess, type DevicePairing, pairingExpired, storePairing } from './pairingCredentials'
import { CliError, withClient } from './http'
import { printJson } from './output'

export interface PairingRequest extends PairingStartInput {
  baseUrl: string
  previous?: DevicePairing
}

function describeAccess({ access }: PairingRequest) {
  if (!access) return ['No files or shell are shared by pairing.']
  const { fs, runAs, shell } = access
  return [
    `Running as ${runAs === 'root' ? 'root (UID 0)' : 'a non-root user'}.`,
    ...(shell
      ? [
          shell.allow.includes('*') ? 'WARNING: authorized callers can execute ANY shell command.' : 'Allowed commands: ' + shell.allow.join(', '),
          'Filesystem limits do not restrict shell commands.',
        ]
      : []),
    ...(fs ? [`Files (${fs.readOnly ? 'read only' : 'read/write'}): ${JSON.stringify(fs.roots)}`] : []),
  ]
}

async function collect(
  baseUrl: string,
  request: Pick<PairingStartResult, 'deviceCode' | 'expiresAt' | 'intervalSeconds'>,
  cancel: AbortSignal,
) {
  const remaining = Date.parse(request.expiresAt) - Date.now()
  const expired = new CliError('Pairing request expired. Run tb connect again.', 'permission_denied')
  if (remaining <= 0) throw expired
  const deadline = AbortSignal.timeout(Math.min(remaining, 2_147_483_647))
  const signal = AbortSignal.any([cancel, deadline])
  const pending = new Error('Waiting for pairing approval')
  let seconds = request.intervalSeconds
  try {
    return await pRetry(async () => {
      const wait = seconds * 1000
      if (wait > 2_147_483_647 || Date.now() + wait > Date.parse(request.expiresAt)) throw expired
      if (wait) await sleep(wait, undefined, { signal })
      signal.throwIfAborted()
      if (Date.now() >= Date.parse(request.expiresAt)) throw expired
      const poll = await withClient({ baseUrl, timeoutMs: 15_000 }, client =>
        client.pairPoll({ deviceCode: request.deviceCode }, { signal }))
      switch (poll.status) {
        case 'pending':
          seconds = poll.intervalSeconds
          throw pending
        case 'expired': throw expired
        case 'consumed':
          throw new CliError('This request was already collected. Check the device registration before trying again.', 'conflict')
        case 'denied': throw new CliError('Device pairing denied.', 'permission_denied')
        case 'issued': return poll
      }
    }, {
      retries: Infinity, signal, minTimeout: 0, maxRetryTime: remaining,
      shouldRetry: ({ error }) => {
        if (error === pending) return true
        if (error instanceof CliError && error.code === 'rate_limited') {
          seconds = Math.max(1, seconds) + 5
          return true
        }
        // A failed collection may already have minted a one-time credential.
        return false
      },
    })
  } catch (error) {
    if (deadline.aborted || error === pending) throw expired
    throw error
  }
}

export async function pairDevice(
  input: PairingRequest, json: boolean, join?: { token?: string },
): Promise<DevicePairing> {
  const { baseUrl, deviceId, previous, ttlSeconds } = input
  const access = input.access && checkedPairingAccess(input.access)
  const controller = new AbortController()
  const { signal } = controller
  const stop = () => controller.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    if (previous && !pairingExpired(previous)) {
      if (!previous.expiresAt && ttlSeconds) {
        throw new CliError('Cannot replace a permanent pairing with --ttl. Choose another --device-id.', 'conflict')
      }
      // Only 401 establishes that the old key is no longer valid. Do not replace it after a timeout or 403.
      const check = await withClient({ baseUrl, sk: previous.secret, timeoutMs: 15_000 }, client =>
        client.raw({ path: '/~help', signal }))
      if (join && !join.token && check.ok && !previous.expiresAt && !ttlSeconds && samePairingAccess(previous.access, access)) {
        return previous
      }
      if (check.status !== 401) throw new CliError('Device pairing already saved. Omit --pair or choose another --device-id.', 'conflict')
    }
    const request = join?.token
      ? { deviceCode: join.token, intervalSeconds: 0, expiresAt: new Date(Date.now() + 300_000).toISOString() }
      : await withClient({ baseUrl, timeoutMs: 15_000 }, client =>
          client.pairStart({ deviceId, ttlSeconds, access }, { signal }))
    if ('userCode' in request) {
      const { expiresAt, userCode } = request
      const dashboard = baseUrl + '/ui/manage/devices?connect=1'
      const duration = ttlSeconds ? ttlSeconds + ' seconds' : 'until revoked'
      process.stderr.write([
        `Pair ${deviceId} on ${baseUrl} (${duration}).`,
        ...describeAccess(input),
        `Dashboard: ${dashboard}`,
        `On a trusted admin terminal for this gateway: tb device approve ${userCode}`,
        `Waiting until ${expiresAt}. Ctrl+C to stop waiting.`,
      ].join('\n') + '\n')
      if (json) printJson({ event: 'pairing', baseUrl, dashboard, deviceId, userCode, expiresAt, ttlSeconds, access })
    }
    const issued = await collect(baseUrl, request, signal)
    if (!samePairingAccess(access, issued.access) || issued.deviceId !== deviceId || !!issued.expiresAt !== !!ttlSeconds
      || (issued.expiresAt && (Date.parse(issued.expiresAt) <= Date.now()
        || Date.parse(issued.expiresAt) > Date.now() + ttlSeconds! * 1000 + 5000))) {
      throw new CliError('Unexpected device identity, access or lifetime. Review the issued key with the administrator.', 'conflict')
    }
    const { keyId, secret } = issued
    const pairing = { deviceId, origin: baseUrl, keyId, secret, expiresAt: issued.expiresAt, access: access && checkedPairingAccess(access) }
    storePairing(pairing, previous?.keyId)
    if (json) printJson({ event: 'paired', baseUrl, deviceId, keyId, expiresAt: issued.expiresAt })
    else process.stderr.write(`Device pairing saved for ${deviceId} (key ${keyId}). Connecting…\n`)
    if (join) return pairing
    if (!json && access) {
      const flags = [access.shell && '--allow', access.fs && '--fs', access.fs?.readOnly && '--fs-readonly'].filter(Boolean)
      process.stderr.write(`To reconnect, repeat the approved options (${flags.join(', ')}) without --pair or --ttl. Omitting all access options opens an empty connection.\n`)
    } else if (!json && !ttlSeconds && process.platform === 'linux' && process.geteuid?.() !== 0) {
      process.stderr.write(`For a persistent connection without shares, stop this process and run tb daemon install --device-id ${deviceId} --base-url '${baseUrl}'\n`)
    }
    return pairing
  } catch (error) {
    if (signal.aborted) throw new CliError('Stopped waiting for device pairing.')
    if (error instanceof CliError && error.code === 'conflict') error.hint = 'If this device name is in use, choose another --device-id.'
    throw error
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}
