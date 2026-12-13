import { z } from 'zod/v4'

/** The printed code locates a request. Only its separate deviceCode can collect a key. */
export const PAIRING_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const block = `[${PAIRING_CODE_ALPHABET}]{4}`
const inputBlock = `[${PAIRING_CODE_ALPHABET}${PAIRING_CODE_ALPHABET.toLowerCase()}]{4}`
const userCode = z.string().regex(new RegExp(`^${inputBlock}-?${inputBlock}$`)).overwrite((value) => {
  const compact = value.toUpperCase().replace('-', '')
  return compact.slice(0, 4) + '-' + compact.slice(4)
})
const deviceCode = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const deviceId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,62}$/)
const ttlSeconds = z.int().min(60).max(86_400).optional()
const expiresAt = z.iso.datetime({ offset: true })
const intervalSeconds = z.int().positive()
const requestId = z.uuid()
const decision = z.strictObject({ userCode, requestId })

export const pairingInputs = {
  start: z.strictObject({ deviceId, ttlSeconds }),
  poll: z.strictObject({ deviceCode }),
  inspect: z.strictObject({ userCode }),
  approve: decision,
  deny: decision,
} as const

const review = z.object({
  requestId, deviceId, expiresAt, ttlSeconds,
  status: z.enum(['pending', 'approved', 'denied', 'consumed']),
})

export const pairingResults = {
  start: z.object({
    userCode: z.string().regex(new RegExp(`^${block}-${block}$`)),
    deviceCode, expiresAt, intervalSeconds,
  }),
  poll: z.discriminatedUnion('status', [
    z.object({ status: z.literal('pending'), intervalSeconds }),
    z.object({ status: z.enum(['denied', 'expired', 'consumed']) }),
    z.object({
      status: z.literal('issued'), deviceId, keyId: z.uuid(),
      secret: z.string().regex(/^[A-Za-z0-9_-]+$/), expiresAt: expiresAt.optional(),
    }),
  ]),
  inspect: review,
  approve: review,
  deny: review,
} as const

// Public SDK consumers should not need to import Zod to type a pairing flow.
export interface PairingStartInput {
  deviceId: string
  /** Omit for a persistent device registration. */
  ttlSeconds?: number
}
export interface PairingStartResult {
  /** Private, single-use credential. Never display or log this code. */
  deviceCode: string
  expiresAt: string
  intervalSeconds: number
  userCode: string
}
export interface PairingPollInput {
  deviceCode: string
}
export type PairingPollResult
  = | { intervalSeconds: number, status: 'pending' }
    | { status: 'consumed' | 'denied' | 'expired' }
    | { deviceId: string, expiresAt?: string, keyId: string, secret: string, status: 'issued' }

export interface PairingInspectInput {
  userCode: string
}
export interface PairingDecisionInput extends PairingInspectInput {
  requestId: string
}
export interface PairingReview extends PairingStartInput {
  /** Expiry of the approval request, not the resulting device registration. */
  expiresAt: string
  requestId: string
  status: 'approved' | 'consumed' | 'denied' | 'pending'
}
