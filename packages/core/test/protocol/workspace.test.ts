import { describe, expect, it } from 'vitest'
import {
  fixedControlPlaneOpenApi, matchesWorkspacePage, matchesWorkspaceRead, workspaceInputs, workspaceParams, workspaceResults,
} from '../../src/protocol/public'

const approval = {
  binding: '28bbe053-3573-4528-b649-35e38c830d86',
  registration: 'ea1b40f0-5e33-4a21-947b-9912d3c7253d',
}
const target = { deviceId: 'mac', name: 'bridge' }
const path = 'src/index.ts'

describe('live project protocol', () => {
  it('requires an explicit approved target and excludes review proofs, shell commands and host paths', () => {
    for (const command of ['info', 'read', 'list', 'grep']) {
      expect(workspaceParams.safeParse({ ...target, command }).success).toBe(true)
    }
    for (const command of ['run', 'edit', 'revision', 'read/extra']) {
      expect(workspaceParams.safeParse({ ...target, command }).success).toBe(false)
    }
    for (const extra of [{ registration: undefined }, { binding: undefined }, { revision: 'v1' },
      { session: {} }, { path: '../secret' }, { path: '/tmp/other' }, { offset: 0 }, { limit: 501 }]) {
      expect(workspaceInputs.read.safeParse({ ...approval, path, ...extra }).success).toBe(false)
    }
    for (const extra of [{ revision: 'v1' }, { action: 'read' }, { binding: approval.binding }]) {
      expect(workspaceResults.read.safeParse({ content: 'text', version: 'v', ...extra }).success).toBe(false)
    }
  })

  it('checks complete and partial lines against one-based ranges, allowing a legacy whole file', () => {
    const input = { ...approval, path, offset: 3, limit: 2 }
    const file = { version: 'v1', content: 'a\r\n\n', offset: 3, nextOffset: 5 }
    expect(matchesWorkspaceRead(input, file)).toBe(true)
    expect(matchesWorkspaceRead(input, { content: 'a\nb\nc\n', version: 'v1' })).toBe(true)
    expect(matchesWorkspaceRead(input, { ...file, nextOffset: undefined, content: 'last' })).toBe(true)
    for (const extra of [{ offset: undefined }, { offset: 2 }, { nextOffset: 6 },
      { content: 'only one' }, { content: 'a\nb\nc' }, { content: 'a\nb\n\n\n' }]) {
      expect(matchesWorkspaceRead(input, { ...file, ...extra })).toBe(false)
    }
  })

  it('allows continuation only on a nonempty page with a matching offset and count', () => {
    const input = { ...approval, offset: 4, limit: 1, pattern: 'hit' }
    const page = { matches: [{ path, line: 1, text: 'hit' }], truncated: true, nextOffset: 5 }
    expect(matchesWorkspacePage(input, page)).toBe(true)
    for (const extra of [{ truncated: false }, { matches: [] }, { nextOffset: 7 }, { matches: [...page.matches, ...page.matches] }]) {
      expect(matchesWorkspacePage(input, { ...page, ...extra })).toBe(false)
    }
    const directory = { entries: [], listingVersion: 'a'.repeat(64), truncated: false }
    expect(matchesWorkspacePage(input, directory)).toBe(false)
    expect(matchesWorkspacePage({ ...approval, listingVersion: 'b'.repeat(64) }, directory)).toBe(false)
  })

  it('advertises only four authenticated project operations with strict body and response schemas', () => {
    const { paths, components } = fixedControlPlaneOpenApi
    expect(Object.keys(paths).filter(path => path.startsWith('/~workspace/device/'))).toHaveLength(4)
    for (const command of ['info', 'list', 'read', 'grep'] as const) {
      const { post } = paths[`/~workspace/device/{deviceId}/projects/{name}/${command}`]
      expect(post.security).toEqual([{ bearerAuth: [] }])
      expect(post.parameters.map(p => p.name)).toEqual(['deviceId', 'name'])
      expect(post.requestBody.required).toBe(true)
      for (const result of [post.requestBody, post.responses[200]]) {
        const ref = JSON.stringify(result).match(/#\/components\/schemas\/(Workspace\w+)/)?.[1]
        expect(components.schemas[ref!]).toMatchObject({ additionalProperties: false })
      }
    }
  })
})
