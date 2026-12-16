import { z } from 'zod/v4'
import { TextEncoder } from '../webGlobals'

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

/** Filesystem restrictions apply to the FS API only. Shell is an independent grant. */
export interface PairingAccess {
  fs?: { readOnly: boolean, roots: string[] }
  runAs: 'root' | 'user'
  shell?: { allow: string[] }
}

// Review only literal, printable paths and executable names. No globs except
// the standalone wildcard, path aliases, terminal escapes or bidi overrides.
const directory = z.string().min(2).max(512)
  .regex(/^\/[^\\\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u)
  .refine(value => value.slice(1).split('/').every(part => part && part !== '.' && part !== '..' && part === part.trim()))
const commands = z.array(z.string().regex(/^(?:\*|[a-zA-Z0-9][a-zA-Z0-9_.+-]{0,127})$/)).min(1).max(32)
  .refine(items => new Set(items).size === items.length && (!items.includes('*') || items.length === 1))
const directories = z.array(directory).min(1).max(8)
  .refine(items => new Set(items.map(path => path.split('/').at(-1))).size === items.length)

export const pairingAccessSchema = z.strictObject({
  runAs: z.enum(['root', 'user']).describe('Effective identity reported by the device.'),
  shell: z.strictObject({ allow: commands }).optional(),
  fs: z.strictObject({ roots: directories, readOnly: z.boolean() }).optional(),
}).refine(value => !!(value.shell || value.fs))
  // Leave room for the device ID, lifetime and decision fields in the 2 KiB body.
  .refine(value => new TextEncoder().encode(JSON.stringify(value)).length <= 1536)
  .meta({ anyOf: [{ required: ['shell'] }, { required: ['fs'] }] })

export function samePairingAccess(a?: PairingAccess, b?: PairingAccess): boolean {
  if (!a || !b) return a === b
  const left = pairingAccessSchema.safeParse(a)
  const right = pairingAccessSchema.safeParse(b)
  return left.success && right.success && JSON.stringify(left.data) === JSON.stringify(right.data)
}

const access = pairingAccessSchema.optional()

export const pairingInputs = {
  invite: z.strictObject({
    deviceId, runAs: z.enum(['root', 'user']), allow: commands.optional(), ttlSeconds,
  }).refine(({ runAs, allow }) => !allow || pairingAccessSchema.safeParse({ runAs, shell: { allow } }).success),
  start: z.strictObject({ deviceId, ttlSeconds, access }),
  poll: z.strictObject({ deviceCode }),
  inspect: z.strictObject({ userCode }),
  approve: decision.extend({ access }),
  deny: decision,
} as const

const review = z.object({
  requestId, deviceId, expiresAt, ttlSeconds, access,
  status: z.enum(['pending', 'approved', 'denied', 'consumed']),
})

export const pairingResults = {
  invite: z.strictObject({
    userCode: z.string().regex(new RegExp(`^${block}-${block}$`)), inviteCode: deviceCode, expiresAt,
  }),
  start: z.object({
    userCode: z.string().regex(new RegExp(`^${block}-${block}$`)),
    deviceCode, expiresAt, intervalSeconds,
  }),
  poll: z.discriminatedUnion('status', [
    z.object({ status: z.literal('pending'), intervalSeconds }),
    z.object({ status: z.enum(['denied', 'expired', 'consumed']) }),
    z.object({
      status: z.literal('issued'), deviceId, keyId: z.uuid(), access,
      secret: z.string().regex(/^[A-Za-z0-9_-]+$/), expiresAt: expiresAt.optional(),
    }),
  ]),
  inspect: review,
  approve: review,
  deny: review,
} as const

// Public SDK consumers should not need to import Zod to type a pairing flow.
export interface DeviceInviteInput {
  allow?: string[]
  deviceId: string
  runAs: 'root' | 'user'
  ttlSeconds?: number
}
export interface DeviceInviteResult {
  expiresAt: string
  /** A short-lived bearer. Transmit privately and only to the joining device. */
  inviteCode: string
  userCode: string
}
export interface PairingStartInput {
  access?: PairingAccess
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
    | { access?: PairingAccess, deviceId: string, expiresAt?: string, keyId: string, secret: string, status: 'issued' }

export interface PairingInspectInput {
  userCode: string
}
export interface PairingDenialInput extends PairingInspectInput {
  requestId: string
}
export interface PairingDecisionInput extends PairingDenialInput {
  /** Must exactly match the request displayed to the administrator. */
  access?: PairingAccess
}
export interface PairingReview extends PairingStartInput {
  /** Expiry of the approval request, not the resulting device registration. */
  expiresAt: string
  requestId: string
  status: 'approved' | 'consumed' | 'denied' | 'pending'
}
