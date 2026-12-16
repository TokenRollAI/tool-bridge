import type { MiddlewareHandler } from 'hono'
import { pairingInputs, pairingResults } from '@tool-bridge/core/protocol'
import { check, TBError } from '@tool-bridge/core'
import { rateLimiter } from 'hono-rate-limiter'
import type { AppContext, TbAppDeps, TbHono, Vars } from '../deps'
import { decidePairing, inspectPairing, pollPairing, startPairing } from '../devicePairing'
import { runHandler, tbErrorResponse } from '../responses'
import { resolveStoreRequestOrigin } from '../store'
import { mailboxJsonObject } from './deviceMailbox'
import { requireDevice } from '../deviceNodes'

const prefix = '/~device/pair/'

// Bound work even for junk polls. The independent start quota and the single-use
// ticket live in the shared store, not in this per-process traffic limiter.
const makeTrafficLimit = () => rateLimiter<{ Variables: Vars }>({
  windowMs: 60_000,
  keyGenerator: (c) => {
    const path = c.req.path
    if (path === prefix + 'start' || path === prefix + 'poll') return path
    return 'review:' + c.get('ctx').keyId
  },
  limit: c => c.req.path === prefix + 'poll' ? 1800 : 90,
  handler: () => tbErrorResponse(new TBError('rate_limited', 'Too many pairing requests', { retryable: true })),
})

// Importing the neutral SDK must never start a timer when no pairing request is made.
let limiter: ReturnType<typeof makeTrafficLimit> | undefined
const traffic: MiddlewareHandler<{ Variables: Vars }> = (c, next) => {
  limiter ??= makeTrafficLimit()
  return limiter(c, next)
}

async function input<T>(c: AppContext, schema: { safeParse(value: unknown): { data: T, success: true } | { success: false } }) {
  const body = await mailboxJsonObject(c, { maxBytes: 2048 })
  const result = schema.safeParse(body)
  if (!result.success) throw new TBError('invalid_argument', 'Invalid device pairing request')
  return result.data
}

export function registerPublicPairing(app: TbHono, deps: TbAppDeps): void {
  app.use(prefix + '*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const request = new URL(c.req.url)
    if (request.search || c.req.method !== 'POST'
      || c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      return tbErrorResponse(new TBError('invalid_argument', 'Pairing requires a JSON POST without query parameters'))
    }
    const origin = new URL(resolveStoreRequestOrigin(c.req.url, deps.canonicalOrigin))
    if (origin.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) {
      return tbErrorResponse(new TBError('permission_denied', 'Device pairing requires an HTTPS gateway'))
    }
    requireDevice(deps)
    if (!deps.state.commitDevicePairing || !deps.state.compareAndSwap) {
      return tbErrorResponse(TBError.unimplemented('Atomic device pairing is unavailable'))
    }
    await next()
  })
  app.post(prefix + 'start', traffic, c => runHandler(async () => {
    await deps.ensureReady?.()
    return c.json(pairingResults.start.parse(await startPairing(deps.state, await input(c, pairingInputs.start))))
  }))
  app.post(prefix + 'poll', traffic, c => runHandler(async () => {
    await deps.ensureReady?.()
    const { deviceCode } = await input(c, pairingInputs.poll)
    return c.json(pairingResults.poll.parse(await pollPairing(deps.state, deviceCode)))
  }))
}

/** These actions grant a new registration key. They have the same gate as system/sk/write. */
export function registerPairingReview(app: TbHono): void {
  for (const action of ['invite', 'inspect', 'approve', 'deny'] as const) {
    app.post(prefix + action, traffic, c => runHandler(async () => {
      const ctx = c.get('ctx')
      if (!check(ctx, 'system/sk', 'admin').allow) {
        throw new TBError('permission_denied', 'Pairing review requires system/sk admin')
      }
      const store = c.get('store')
      if (action === 'invite') {
        const { deviceId, runAs, allow, ttlSeconds } = await input(c, pairingInputs.invite)
        const { deviceCode, userCode, expiresAt } = await startPairing(store, {
          deviceId, ttlSeconds, ...(allow && { access: { runAs, shell: { allow } } }),
        }, ctx.keyId)
        return c.json(pairingResults.invite.parse({ inviteCode: deviceCode, userCode, expiresAt }))
      }
      const review = action === 'inspect'
        ? await inspectPairing(store, (await input(c, pairingInputs.inspect)).userCode)
        : await decidePairing(store, await input(c, pairingInputs[action]), action, ctx.keyId)
      return c.json(review)
    }))
  }
}
