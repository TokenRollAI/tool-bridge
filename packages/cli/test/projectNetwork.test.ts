import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { projectNetworkCommand } from '../src/project/network'

const gateway = 'bridge.example.ts.net'
const ip = '100.100.10.22'
const ipv6 = 'fd7a:115c:a1e0::1'
const self = { DNSName: 'self.example.ts.net.', TailscaleIPs: ['100.100.20.1'], Online: true }
const target = {
  DNSName: gateway.toUpperCase() + '.', TailscaleIPs: [ip, ipv6],
  Online: true, Relay: 'private-relay', UserID: 'private-user', CurAddr: 'private-endpoint',
}
const state = {
  BackendState: 'Running',
  CurrentTailnet: { MagicDNSEnabled: true },
  Self: self,
  Peer: { privateKey: target, other: { DNSName: 'private-peer.example.ts.net.', TailscaleIPs: ['100.100.1.1'] } },
  User: { privateUser: { LoginName: 'private@example.com' } },
}

beforeEach(() => {
  vi.stubEnv('XDG_CONFIG_HOME', join(tmpdir(), randomUUID()))
  vi.stubEnv('TB_BASE_URL', undefined)
  vi.stubEnv('TB_SK', 'tbk_testing_only')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function probe(host: string, data: unknown = state, addresses: string[] | Error = [ip]) {
  const source = {
    status: vi.fn(async () => {
      if (data instanceof Error) throw data
      return JSON.stringify(data)
    }),
    lookup: vi.fn(async () => {
      if (addresses instanceof Error) throw addresses
      return addresses
    }),
  }
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  try {
    await projectNetworkCommand(source).parseAsync(['--base-url', 'https://' + host, '--json'], { from: 'user' })
    const text = stdout.mock.calls.map(c => c[0]).join('')
    expect(text).not.toMatch(/private|100\.100\.1\.1|tbk_|self\.example\.ts\.net/)
    expect(stderr).not.toHaveBeenCalled()
    return { info: JSON.parse(text), source }
  } finally {
    stdout.mockRestore()
    stderr.mockRestore()
  }
}

describe('tb project doctor', () => {
  it('checks the exact known FQDN, accepts a subset of addresses and does not claim direct connectivity', async () => {
    const { info, source } = await probe(gateway + ':8443')
    expect(source.lookup).toHaveBeenCalledWith(gateway)
    expect(info).toMatchObject({
      origin: 'https://' + gateway + ':8443',
      magicDNS: true, tailscale: 'running', node: 'peer', online: true, status: 'matched',
      note: expect.stringContaining('not tested'),
    })
    expect((await probe(gateway + '.', state, ['fd7a:115c:a1e0:0000:0000:0000:0000:1'])).info.status).toBe('matched')
  })

  it.each([
    ['100.100.20.1', 'self'], ['[' + ipv6 + ']', 'peer'], [ip, 'peer'],
  ])('matches literal IP %s without DNS', async (host, node) => {
    const { info, source } = await probe(host)
    expect(source.lookup).not.toHaveBeenCalled()
    expect(info).toMatchObject({ node, status: 'matched' })
  })

  it('exposes a proxy or resolver mismatch even if one of the returned addresses matches', async () => {
    const { info } = await probe(gateway, state, [ip, '198.18.0.42'])
    expect(info.status).toBe('mismatch')
    expect(info.hint).toMatch(/MagicDNS.*proxy/)
    expect(JSON.stringify(info)).not.toContain('198.18.0.42')
  })

  it('does not resolve unrelated, short, ambiguous or unverified targets', async () => {
    for (const { info, source } of [
      await probe('other.example'),
      await probe('bridge'),
      await probe(gateway, { ...state, Peer: { a: target, b: target } }),
      await probe(gateway, { ...state, Peer: { a: { DNSName: gateway } } }),
      await probe(gateway, { BackendState: 'NeedsLogin' }),
      await probe(gateway, { privateData: true }),
      await probe(gateway, Object.assign(new Error('private stderr'), { code: 'ENOENT' })),
      await probe(gateway, new Error('private API response')),
    ]) {
      expect(source.lookup).not.toHaveBeenCalled()
      expect(info.status).toBe('unverified')
    }
  })

  it('keeps address matches separate from availability, handles empty DNS or errors safely', async () => {
    const offline = { ...state, Peer: { a: { ...target, Online: false } } }
    expect((await probe(gateway, offline)).info).toMatchObject({ status: 'matched', online: false })
    expect((await probe(gateway, state, [])).info.status).toBe('unverified')
    expect((await probe(gateway, state, new Error('private DNS response'))).info.status).toBe('unverified')
  })

  it('rejects credentials in the target without performing any checks', async () => {
    const source = { status: vi.fn(), lookup: vi.fn() }
    await expect(projectNetworkCommand(source).parseAsync(
      ['--base-url', 'https://private:private@' + gateway], { from: 'user' },
    )).rejects.toMatchObject({ code: 'invalid_argument', message: expect.not.stringContaining('private') })
    expect(source.status).not.toHaveBeenCalled()
  })
})
