import { type CallToolResult, McpServer } from '@modelcontextprotocol/server'
import { projectReviewSchema, taskInputs } from '@tool-bridge/core/protocol'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod/v4'
import type { ProjectClient } from './client'
import pkg from '../../package.json' with { type: 'json' }
import { renderReviewRows } from './reviewOutput'
import { CliError } from '../http'

function failure(error: unknown): string {
  switch (error instanceof CliError ? error.code : undefined) {
    case 'conflict': return 'The remote review changed. Stop and request an updated review.'
    case 'permission_denied': return 'Access to this review has ended or was denied.'
    case 'not_found': return 'The remote review or path was not found.'
    case 'invalid_argument': return 'Invalid remote path or search arguments.'
    case 'rate_limited': return 'The remote device is busy. Try again later.'
    default: return 'The remote review is unavailable.'
  }
}

export function serveReview(project: ProjectClient): void {
  const review = projectReviewSchema.safeParse(project.review)
  const { deviceId, name, editable, commands } = project.info
  if (!review.success || review.data.uri !== `device://${deviceId}/projects/${name}` || editable || commands.length) {
    throw new CliError('A verified read-only project review is required.', 'permission_denied')
  }
  const { revision } = review.data

  async function respond<T extends { revision?: string }>(load: () => Promise<T>, render: (data: T) => string): Promise<CallToolResult> {
    try {
      const data = await load()
      if (data.revision !== revision) throw new CliError('Review changed.', 'conflict')
      return { content: [{ type: 'text', text: render(data) }] }
    } catch (error) {
      // The SDK otherwise forwards thrown error messages to the model.
      return { isError: true, content: [{ type: 'text', text: failure(error) }] }
    }
  }

  serveStdio(() => {
    const server = new McpServer({ name: 'tool-bridge-review', version: pkg.version })
    const annotations = { readOnlyHint: true, destructiveHint: false }
    // Pick only model-supplied arguments from the strict review schemas.
    const [, list, read, grep] = taskInputs.review.options
    server.registerTool('ls', {
      annotations, description: 'List a directory in this verified remote task project.',
      inputSchema: list.pick({ path: true, limit: true, offset: true }),
    }, ({ path = '.', offset = 0, limit }) => respond(() => project.list(path, { offset, limit }), ({ entries, nextOffset }) =>
      renderReviewRows(entries.map(e => e.name + (e.kind === 'directory' ? '/' : '')), '[Empty directory]', offset, nextOffset !== undefined)))
    server.registerTool('read', {
      annotations, description: 'Read a relative path in this verified remote task project. Line offsets start at 1.',
      inputSchema: read.pick({ path: true }).extend({
        offset: z.int().positive().default(1), limit: z.int().min(1).max(500).default(200),
      }),
    }, ({ path, offset, limit }) => respond(() => project.read(path), ({ content }) => {
      const lines = content.split(/\r?\n/)
      if (lines.at(-1) === '') lines.pop()
      const start = offset - 1
      const rows = lines.slice(start, start + limit).map((line, i) => `${offset + i}\t${line}`)
      return renderReviewRows(rows, '[End of file]', offset, start + limit < lines.length)
    }))
    server.registerTool('grep', {
      annotations, description: 'Search this verified remote task project. Returns path:line:text.',
      inputSchema: grep.pick({ pattern: true, path: true, glob: true, literal: true, ignoreCase: true, limit: true, offset: true }),
    }, ({ pattern, path = '.', offset = 0, ...options }) => respond(() => project.grep(pattern, path, { ...options, offset }),
      ({ matches, truncated, nextOffset }) => renderReviewRows(matches.map(m => `${m.path}:${m.line}:${m.text}`),
        '[No matches]', offset, nextOffset !== undefined, truncated)))
    return server
  })
}
