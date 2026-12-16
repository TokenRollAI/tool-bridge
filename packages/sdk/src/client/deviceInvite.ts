import {
  type DeviceInviteInput,
  pairingInputs,
  pairingResults,
} from '@tool-bridge/core/protocol'
import { pairingOrigin, type ToolBridgeClient, ToolBridgeClientError } from './client'

export interface DeviceInvite {
  /** Contains a private single-use token. Never put this in logs, history or a URL. */
  command: string
  deviceId: string
  expiresAt: string
  userCode: string
}

// This is the first release implementing this invitation format. Bump when
// shipping a newer verified installer, independently of the SDK version.
const installer = 'https://github.com/TokenRollAI/tool-bridge/releases/download/cli-v0.45.0/install.sh'

/** Grant exactly the reviewed device scope. Never forward the admin SK to the device. */
export async function createDeviceInvite(
  client: Pick<ToolBridgeClient, 'pairInvite'>,
  baseUrl: string,
  input: DeviceInviteInput,
  opts?: { signal?: AbortSignal },
): Promise<DeviceInvite> {
  const origin = pairingOrigin(baseUrl)
  const parsed = pairingInputs.invite.safeParse(input)
  if (!origin || !parsed.success) throw new ToolBridgeClientError('invalid_argument', 400, 'Invalid device invitation')
  const { deviceId, runAs, allow, ttlSeconds } = parsed.data
  const issued = await client.pairInvite(parsed.data, { ...opts, expectedOrigin: origin })
  const result = pairingResults.invite.safeParse(issued)
  if (!result.success || Date.parse(result.data.expiresAt) <= Date.now()) {
    throw new ToolBridgeClientError('unavailable', 502, 'Invalid or expired device invitation')
  }
  const { userCode, expiresAt, inviteCode } = result.data
  // The command is executable. All interpolated values have closed alphabets,
  // including the origin, executable names, and the base64url token. Download
  // fully before execution so a truncated transfer cannot run a partial script.
  const args = [
    `'${origin}'`, '--device-id', deviceId, '--run-as', runAs,
    ...(allow ?? []).flatMap(name => ['--allow', `'${name}'`]),
    ...(ttlSeconds ? ['--ttl', String(ttlSeconds)] : []),
    '--yes',
  ]
  const command = `(set +x +v +a; tb_install=$(curl -qfsSL --proto '=https' ${installer}) && test -n "$tb_install" && TB_JOIN_TOKEN='${inviteCode}' sh -c "$tb_install" tb-install ${args.join(' ')})`
  return { command, deviceId, expiresAt, userCode }
}
