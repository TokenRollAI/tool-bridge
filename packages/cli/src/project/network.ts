import { execFile } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { promisify } from 'node:util'
import { Command } from 'commander'
import { isIP } from 'node:net'
import { z } from 'zod/v4'
import { resolveTarget, withGlobalOpts } from '../args'
import { CliError, requireTarget } from '../http'
import { printJson, printLine } from '../output'
import { projectOrigin } from './address'

const node = z.object({
  DNSName: z.string().nullish(),
  TailscaleIPs: z.array(z.string()).nullish(),
  Online: z.boolean().nullish(),
})

const statusSchema = z.object({
  BackendState: z.string(),
  CurrentTailnet: z.object({ MagicDNSEnabled: z.boolean().nullish() }).nullish(),
  Self: node.nullish(),
  Peer: z.record(z.string(), node).nullish(),
})

interface NetworkChecks {
  lookup: (name: string) => Promise<string[]>
  status: (timeout: number) => Promise<string>
}

const checks: NetworkChecks = {
  async status(timeout) {
    // No SK, auth keys or other credentials are needed to query the local daemon.
    const result = await promisify(execFile)('tailscale', ['status', '--json'], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      timeout, maxBuffer: 8 * 1024 * 1024,
    })
    return result.stdout
  },
  async lookup(name) {
    return (await lookup(name, { all: true })).map(address => address.address)
  },
}

function canonicalIp(value: string): string | undefined {
  if (value.includes('%')) return undefined
  const family = isIP(value)
  if (family === 4) return value
  if (family === 6) return new URL(`https://[${value}]`).hostname
  return undefined
}

function canonicalName(value: string) {
  return value.toLowerCase().replace(/\.$/, '')
}

const explanation = 'Address check only. Gateway reachability, TLS and the actual network route were not tested.'

async function inspect(origin: string, source: NetworkChecks, timeout: number) {
  const report: {
    hint: string
    magicDNS: boolean | null
    node: 'self' | 'peer' | null
    online: boolean | null
    origin: string
    status: 'matched' | 'mismatch' | 'unverified'
    tailscale: 'running' | 'not_running' | 'missing' | 'unavailable'
  } = {
    origin, status: 'unverified', tailscale: 'unavailable',
    node: null, online: null, magicDNS: null, hint: '',
  }
  let state: z.infer<typeof statusSchema>
  try {
    state = statusSchema.parse(JSON.parse(await source.status(timeout)))
  } catch (error) {
    // execFile errors may include stderr, peers and user details. Never forward them.
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      report.tailscale = 'missing'
      report.hint = 'Tailscale CLI not found. Check your PATH.'
    } else {
      report.hint = 'Cannot read local Tailscale status. Check the local daemon and permissions.'
    }
    return report
  }
  report.magicDNS = state.CurrentTailnet?.MagicDNSEnabled ?? null
  if (state.BackendState !== 'Running') {
    report.tailscale = 'not_running'
    report.hint = 'Tailscale is not running. Check the local client.'
    return report
  }
  report.tailscale = 'running'
  const host = new URL(origin).hostname
  const literal = canonicalIp(host.replace(/^\[|\]$/g, ''))
  const nodes = [...Object.values(state.Peer ?? {}), ...(state.Self ? [state.Self] : [])]
  const matches = nodes.filter(peer => literal
    ? peer.TailscaleIPs?.some(ip => canonicalIp(ip) === literal)
    : peer.DNSName && canonicalName(peer.DNSName) === canonicalName(host))
  if (matches.length !== 1) {
    report.hint = matches.length === 0
      ? 'No visible node matches this target. Use its full MagicDNS name or Tailscale IP.'
      : 'This target matches multiple nodes. Verify the gateway identity before connecting.'
    return report
  }
  const target = matches[0]!
  report.node = target === state.Self ? 'self' : 'peer'
  report.online = target.Online ?? null
  const addresses = new Set((target.TailscaleIPs ?? []).map(canonicalIp).filter(ip => ip !== undefined))
  if (addresses.size === 0) {
    report.hint = 'The matching node has no usable Tailscale IPs.'
    return report
  }
  if (!literal) {
    let resolved: string[]
    let timer: NodeJS.Timeout | undefined
    try {
      resolved = await Promise.race([
        source.lookup(host),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), timeout)
        }),
      ])
      if (!resolved.length) throw new Error('empty')
    } catch {
      report.hint = 'System DNS could not resolve this node. Check MagicDNS and your system resolver.'
      return report
    } finally {
      clearTimeout(timer)
    }
    if (!resolved.every(ip => addresses.has(canonicalIp(ip) ?? ''))) {
      report.status = 'mismatch'
      report.hint = 'System DNS differs from Tailscale. Check MagicDNS, DNS overrides and proxy settings before connecting.'
      return report
    }
  }
  report.status = 'matched'
  report.hint = report.online === false
    ? 'Address matches, but Tailscale reports this node offline.'
    : 'Address matches a visible Tailscale node.'
  return report
}

export function projectNetworkCommand(source: NetworkChecks = checks) {
  return withGlobalOpts(new Command('doctor'))
    .description('Compare the gateway hostname with local Tailscale status and DNS (no gateway request)')
    .action(async (opts) => {
      if (opts.sk !== undefined) throw new CliError('--sk does not apply to local network diagnostics')
      const target = resolveTarget(opts)
      const origin = projectOrigin(requireTarget(target).baseUrl)
      const info = await inspect(origin, source, target.timeoutMs ?? 5000)
      if (opts.json) printJson({ ...info, note: explanation })
      else printLine([
        `Gateway:   ${origin}`,
        `Tailscale: ${info.tailscale}`,
        `MagicDNS:  ${info.magicDNS ?? 'unknown'}`,
        `Node:      ${info.node ?? 'unknown'} (online: ${info.online ?? 'unknown'})`,
        `Address:   ${info.status}`,
        info.hint,
        explanation,
      ].join('\n'))
    })
}
