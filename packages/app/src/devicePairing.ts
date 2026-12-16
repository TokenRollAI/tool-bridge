import {
  PAIRING_CODE_ALPHABET, type PairingAccess, pairingAccessSchema, type PairingDecisionInput, type PairingPollResult, pairingResults,
  type PairingReview, type PairingStartInput, type PairingStartResult, samePairingAccess,
} from '@tool-bridge/core/protocol'
import {
  base64urlEncode, isTBError, KEY_DEVICE_META, KEY_DEVICE_OWNER, KEY_NODE,
  KEY_PAIRINGS, mintKey, sha256Hex, SKRegistryStore, type StateStore, TBError,
} from '@tool-bridge/core'
import { z } from 'zod/v4'

const lifetime = 300_000
const intervalSeconds = 3
const startsPerMinute = 12
// Use the schema's field order for both the approved request and each hello.
// The key never needs a second copy of the device paths or commands.
export function pairingAccessHash(access: PairingAccess) {
  return sha256Hex(JSON.stringify(pairingAccessSchema.parse(access)))
}

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const ticketSchema = pairingResults.inspect.extend({
  deviceHash: digest,
  userHash: digest,
  approvedBy: z.string().optional(),
})
const ledgerSchema = z.object({
  revision: z.int().nonnegative(),
  tickets: z.array(ticketSchema).max(64),
})
type Ticket = z.infer<typeof ticketSchema>
type Ledger = z.infer<typeof ledgerSchema>

function conflict(): TBError {
  return new TBError('conflict', 'Device already registered or reserved. Choose another device ID.')
}

function changed(): TBError {
  return new TBError('conflict', 'Pairing state changed. Inspect the request again.')
}

function limited(): TBError {
  return new TBError('rate_limited', 'Too many device pairing requests. Try again later.', { retryable: true })
}

// One bounded CAS record makes request lookup and expiry independent of the number
// of expired devices. No plaintext user code, device code, or bearer is persisted.
async function readLedger(store: StateStore): Promise<Ledger> {
  const value = await store.get(KEY_PAIRINGS)
  if (value === null) return { revision: 0, tickets: [] }
  const parsed = ledgerSchema.safeParse(value)
  if (!parsed.success) throw new TBError('unavailable', 'Cannot read pairing requests')
  return parsed.data
}

function replace(ledger: Ledger, updated: Ticket): Ledger {
  return {
    revision: ledger.revision + 1,
    tickets: ledger.tickets.map(t => t.requestId === updated.requestId ? updated : t),
  }
}

function display(ticket: Ticket): PairingReview {
  return pairingResults.inspect.parse(ticket)
}

async function getKey(store: StateStore, id: string) {
  try {
    return await new SKRegistryStore(store).get(id)
  } catch (error) {
    if (isTBError(error) && error.code === 'not_found') return null
    throw error
  }
}

export async function pairedOwner(store: StateStore, deviceId: string): Promise<string | null> {
  const id = await store.get(KEY_DEVICE_OWNER + deviceId)
  if (id === null) return null
  if (typeof id !== 'string') throw new TBError('unavailable', 'Invalid paired device identity')
  const key = await getKey(store, id)
  // Disabling a credential is reversible. Only expiry or deletion releases the name.
  if (!key || (key.expiresAt && Date.parse(key.expiresAt) <= Date.now())) return null
  return id
}

async function assertAvailable(store: StateStore, deviceId: string) {
  const occupied = await store.getMany([KEY_NODE + 'device/' + deviceId, KEY_DEVICE_META + deviceId])
  if (occupied.size || await pairedOwner(store, deviceId)) throw conflict()
}

function randomUserCode(): string {
  // 32 symbols, five unbiased bits per character.
  const symbols = Array.from(crypto.getRandomValues(new Uint8Array(8)), n => PAIRING_CODE_ALPHABET[n & 31])
  return symbols.slice(0, 4).join('') + '-' + symbols.slice(4).join('')
}

// Only the authenticated invite handler supplies an approver. Anonymous starts
// cannot deserialize one. A reservation and its approval share one ledger CAS.
export async function startPairing(
  store: StateStore, input: PairingStartInput, approvedBy?: string,
): Promise<PairingStartResult> {
  const current = await readLedger(store)
  const now = Date.now()
  const tickets = current.tickets.filter(t => Date.parse(t.expiresAt) > now)
  if (tickets.filter(t => Date.parse(t.expiresAt) - lifetime > now - 60_000).length >= startsPerMinute
    || tickets.length >= 64) throw limited()
  if (approvedBy) {
    if (tickets.some(t => t.deviceId === input.deviceId && t.status === 'approved')) throw conflict()
    await assertAvailable(store, input.deviceId)
  }
  const deviceCode = base64urlEncode(crypto.getRandomValues(new Uint8Array(32)))
  const userCode = randomUserCode()
  const userHash = await sha256Hex(userCode)
  const expiresAt = new Date(now + lifetime).toISOString()
  if (tickets.some(t => t.userHash === userHash)) throw limited()
  tickets.push({
    ...input, status: approvedBy ? 'approved' : 'pending', requestId: crypto.randomUUID(),
    ...(approvedBy && { approvedBy }),
    expiresAt, userHash, deviceHash: await sha256Hex(deviceCode),
  })
  const next = { revision: current.revision + 1, tickets }
  // Every new ticket must also survive a subsequent ledger read. A malformed
  // record would otherwise block unrelated devices, even after it expires.
  if (!ledgerSchema.safeParse(next).success) throw new TBError('invalid_argument', 'Invalid device pairing')
  if (!await store.compareAndSwap!(KEY_PAIRINGS, current.revision || null, next)) throw limited()
  return { userCode, deviceCode, expiresAt, intervalSeconds }
}

async function findRequest(store: StateStore, userCode: string) {
  const userHash = await sha256Hex(userCode)
  const ledger = await readLedger(store)
  const ticket = ledger.tickets.find(t => t.userHash === userHash)
  if (!ticket || Date.parse(ticket.expiresAt) <= Date.now()) throw TBError.notFound('Unknown or expired pairing code')
  return { ticket, ledger }
}

export async function inspectPairing(store: StateStore, userCode: string): Promise<PairingReview> {
  return display((await findRequest(store, userCode)).ticket)
}

export async function decidePairing(
  store: StateStore, input: PairingDecisionInput, decision: 'approve' | 'deny', approver: string,
): Promise<PairingReview> {
  const { ticket, ledger } = await findRequest(store, input.userCode)
  if (ticket.requestId !== input.requestId) throw changed()
  // Legacy clients discard unfamiliar review fields. They must never approve
  // an access request while showing the administrator a registration-only UI.
  if (decision === 'approve' && !samePairingAccess(input.access, ticket.access)) {
    throw new TBError('conflict', 'Review the exact requested device access before approving. Update the approval client if necessary.')
  }
  const status = decision === 'approve' ? 'approved' : 'denied'
  if (ticket.status === status || (status === 'approved' && ticket.status === 'consumed')) return display(ticket)
  if (ticket.status !== 'pending') throw changed()
  if (status === 'approved') {
    if (ledger.tickets.some(t => t.deviceId === ticket.deviceId && t.status === 'approved'
      && Date.parse(t.expiresAt) > Date.now())) throw conflict()
    await assertAvailable(store, ticket.deviceId)
  }
  const updated: Ticket = { ...ticket, status, ...(status === 'approved' ? { approvedBy: approver } : {}) }
  if (!await store.compareAndSwap!(KEY_PAIRINGS, ledger.revision, replace(ledger, updated))) throw changed()
  return display(updated)
}

export async function pollPairing(store: StateStore, deviceCode: string): Promise<PairingPollResult> {
  const hash = await sha256Hex(deviceCode)
  const ledger = await readLedger(store)
  const ticket = ledger.tickets.find(t => t.deviceHash === hash)
  if (!ticket || Date.parse(ticket.expiresAt) <= Date.now()) return { status: 'expired' }
  if (ticket.status === 'denied' || ticket.status === 'consumed') return { status: ticket.status }
  const pending = { status: 'pending', intervalSeconds } as const
  if (ticket.status === 'pending' || Date.parse(ticket.expiresAt) - lifetime + intervalSeconds * 1000 > Date.now()) {
    return pending
  }

  // Issuance happens only on collection. The approving administrator may have
  // been revoked between the confirmation and this poll.
  if (!ticket.approvedBy) throw new TBError('unavailable', 'Invalid pairing approval')
  const { access, deviceId, ttlSeconds } = ticket
  try {
    await assertAvailable(store, deviceId)
  } catch (error) {
    if (isTBError(error) && error.code === 'conflict') {
      // A concurrent poll can already have installed this exact request's owner.
      const latest = await readLedger(store)
      if (latest.tickets.some(t => t.deviceHash === hash && t.status === 'consumed')) return { status: 'consumed' }
    }
    throw error
  }
  const path = 'device/' + deviceId
  const children = access
    ? [access.shell && 'shell', access.fs && 'fs'].filter(Boolean)
    : ['projects/*']
  const now = Date.now()
  const expiry = ttlSeconds === undefined ? {} : { expiresAt: new Date(now + ttlSeconds * 1000).toISOString() }
  const { key, secret } = await mintKey({
    owner: 'device:' + deviceId, registerPaths: [path], description: 'Paired device ' + deviceId,
    scopes: [path, ...children.map(name => path + '/' + name)].map(pattern => ({ pattern, actions: ['register'] })),
    ...expiry,
  }, new Date(now).toISOString())
  const committed = await store.commitDevicePairing!({
    approvedBy: ticket.approvedBy, deviceId, expectedRevision: ledger.revision, expiresAt: ticket.expiresAt,
    key: { ...key, pairedDeviceId: deviceId, ...(access && { pairedAccessHash: await pairingAccessHash(access) }) },
    next: replace(ledger, { ...ticket, status: 'consumed' }),
  })
  if (committed === 'denied') {
    if (await store.compareAndSwap!(KEY_PAIRINGS, ledger.revision, replace(ledger, { ...ticket, status: 'denied' }))) {
      return { status: 'denied' }
    }
  }
  if (committed !== true) {
    // An unrelated pairing can advance the shared revision. Let the device poll
    // again only while its own request is still live and unconsumed.
    const latest = (await readLedger(store)).tickets.find(t => t.deviceHash === hash)
    if (!latest || Date.parse(latest.expiresAt) <= Date.now()) return { status: 'expired' }
    if (latest.status === 'consumed' || latest.status === 'denied') return { status: latest.status }
    return pending
  }
  return { status: 'issued', deviceId, keyId: key.id, secret, ...(access && { access }), ...expiry }
}
