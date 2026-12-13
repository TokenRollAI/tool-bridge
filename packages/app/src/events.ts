import { check, EVENT_MAX_BYTES, eventCommands, type EventReadInput, type EventReadResult, type EventRepository, negotiate, TBError } from '@tool-bridge/core'
import type { AppContext } from './deps'
import { mailboxJsonObject } from './routes/deviceMailbox'
import { renderResult } from './responses'

/** A notification only requests another authorized snapshot. Subscribe before
 * reading so a concurrent commit cannot fall between the read and the wait. */
export async function waitForPublication<T>(
  source: Pick<EventRepository, 'watch'> & Partial<Pick<EventRepository, 'acquireWait'>>,
  path: string, keyId: string, signal: AbortSignal, waitMs: number,
  snapshot: () => Promise<T>, ready: (value: T) => boolean, recheckMs = 1000,
): Promise<{ timedOut: boolean, value: T }> {
  const deadline = performance.now() + waitMs
  const release = waitMs > 0 ? await source.acquireWait?.(keyId) : undefined
  let notified = false
  let resume: (() => void) | undefined
  const wake = () => {
    notified = true
    resume?.()
  }
  let stop: (() => void) | undefined
  try {
    if (waitMs > 0) stop = source.watch(path, wake)
    signal.addEventListener('abort', wake)
    for (;;) {
      signal.throwIfAborted()
      notified = false
      const value = await snapshot()
      signal.throwIfAborted()
      if (ready(value) || waitMs === 0) return { value, timedOut: false }
      const remaining = deadline - performance.now()
      if (remaining <= 0) return { value, timedOut: true }
      if (!notified) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, Math.min(recheckMs, remaining))
          resume = () => {
            clearTimeout(timer)
            resolve()
          }
        })
        resume = undefined
      }
    }
  } finally {
    stop?.()
    signal.removeEventListener('abort', wake)
    await release?.()
  }
}

async function readEvents(repository: EventRepository, path: string, input: EventReadInput, keyId: string, signal: AbortSignal, authorize: () => Promise<void>): Promise<EventReadResult> {
  const waitMs = input.waitMs ?? 0
  let after = input.after
  const { value, timedOut } = await waitForPublication(repository, path, keyId, signal, waitMs, async () => {
    await authorize()
    const page = await repository.read(path, { ...input, after })
    await authorize()
    after = page.nextCursor
    return page
  }, page => !!page.events.length || !!page.gap)
  return timedOut ? { ...value, timedOut } : value
}

export async function invokeEvent(c: AppContext, repository: EventRepository | undefined, path: string, command: string): Promise<Response> {
  const ctx = c.get('ctx')
  const scope = eventCommands.scopeFor(command)
  if (!scope) throw TBError.notFound()
  if (!check(ctx, path, scope).allow) throw new TBError('permission_denied', 'event command is not permitted')
  if (!repository) throw new TBError('unavailable', 'event repository is unavailable')
  const args = await mailboxJsonObject(c, { maxBytes: EVENT_MAX_BYTES, allowEmpty: true })
  const result = await eventCommands.invoke(command, args, {
    publish: input => repository.publish(path, ctx, input),
    read: input => readEvents(repository, path, input, ctx.keyId, c.req.raw.signal, async () => {
      const current = await c.get('authenticate')()
      if (!current || current.keyId !== ctx.keyId || current.owner !== ctx.owner) throw TBError.unauthenticated()
      if (!check(current, path, 'read').allow) throw TBError.notFound()
    }),
  })
  return renderResult(result, negotiate(c.req.header('accept')))
}
