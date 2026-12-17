import { CliError, type Target, withClient } from '../http'
import { safeLabel } from './factsCommon'

// Event positions are opaque. Do not infer earlier events from a tail read,
// consume a recovery position automatically, or persist any consumer's cursor.
export function topicFacts(target: Target, path: string, after: string | undefined, countsOnly: boolean) {
  return withClient(target, async (client) => {
    const help = await client.getHelp(path)
    const reads = help.cmds.filter(cmd => cmd.name === 'read')
    const read = reads[0]
    if (help.node.kind !== 'topic' || help.node.path !== path || reads.length !== 1 || !read
      || read.path !== '/' + path + '/read' || read.scope !== 'read' || read.effect !== 'read' || read.confirm) {
      throw new CliError('Expected a readable topic.', 'conflict')
    }

    const limit = 100
    const { events, nextCursor, gap } = await client.events.read(path, { after, limit, waitMs: 0 })
    if (events.length > limit || (gap && events.length) || (events.length && nextCursor === after)) {
      throw new CliError('Inconsistent event page.', 'unavailable')
    }
    for (const cursor of [nextCursor, gap?.earliestCursor]) {
      if (cursor !== undefined && (!/^[\w.-]+$/.test(cursor) || safeLabel(cursor, target.sk) !== cursor)) {
        throw new CliError('Invalid event position.', 'unavailable')
      }
    }
    const items = events.map(({ id, type, recordedAt, schemaVersion }) => ({
      id, recordedAt, schemaVersion,
      type: /^[a-z][a-z0-9._:-]*$/i.test(type) ? safeLabel(type, target.sk) : '[redacted]',
    }))
    return {
      scope: 'topic',
      coverage: {
        mode: 'cursor' as const, start: after === undefined ? 'tail' : 'after',
        complete: after !== undefined && !gap && events.length < limit,
        limitReached: events.length === limit,
        ...(gap && { gap: { reason: gap.reason, ...(!countsOnly && { earliestCursor: gap.earliestCursor }) } }),
        ...(!gap && !countsOnly && { nextCursor }),
      },
      counts: { total: items.length },
      ...(!countsOnly && { items }),
    }
  })
}
