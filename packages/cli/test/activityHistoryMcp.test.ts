import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/client'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activityReader, factsReader } from '../src/workspace/factsMcp'
import { workspaceReader } from '../src/workspace/resources'
import { workspaceServer } from '../src/workspace/mcp'
import { recordActivity } from '../src/activity/store'

let home: string
let root: string
const login = vi.fn(() => {
  throw new Error('Offline history requested credentials')
})
function declare(label: string) {
  writeFileSync(join(root, '.tbconfig'), JSON.stringify({ version: 1, workspace: label, resources: [] }))
}

beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'tb-mcp-history-')))
  root = join(home, 'project')
  mkdirSync(root)
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'config'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  declare('sample')
  login.mockClear()
  for (const workspace of ['sample', 'unrelated']) {
    await recordActivity(workspace, { state: 'idle', session: 'private-identifier' }, false,
      { source: 'codex', kind: 'Stop', project: 'bridge', excerpt: workspace === 'sample' ? 'review requested' : 'private note' })
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

async function host(context: boolean | undefined, inspect: (client: Client) => Promise<void>) {
  const client = new Client({ name: 'master', version: '1' })
  const server = workspaceServer(workspaceReader(() => ({})), {
    facts: await factsReader(login, {}),
    activity: context === undefined ? undefined : activityReader('sample', context),
  })
  const left = new PassThrough()
  const right = new PassThrough()
  await server.connect(new StdioServerTransport(left, right))
  await client.connect(new StdioServerTransport(right, left))
  try {
    await inspect(client)
    expect(login).not.toHaveBeenCalled()
  } finally {
    await client.close()
    await server.close()
  }
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}, error = false) {
  const result = await client.callTool({ name, arguments: args })
  const text = JSON.stringify(result)
  expect(text).not.toMatch(/private-identifier|unrelated|private note/)
  expect(text).not.toContain(home)
  expect(!!result.isError, text).toBe(error)
  const content = result.content
  if (!Array.isArray(content) || content[0]?.type !== 'text') throw new Error('Expected text')
  return content[0].text as string
}

describe('MCP activity scope', () => {
  it('does not expose history via facts or allow a model to add sources or opt into excerpts', async () => {
    await host(undefined, async (client) => {
      expect((await client.listTools({})).tools.map(t => t.name)).not.toContain('activity_sessions')
      expect(await call(client, 'facts')).not.toMatch(/review requested|bridge|session"/)
    })
    await host(false, async (client) => {
      const spec = (await client.listTools({})).tools.find(t => t.name === 'activity_history')
      expect(spec?.inputSchema.properties).not.toHaveProperty('context')
      const text = await call(client, 'activity_sessions')
      expect(text).not.toContain('review requested')
      const session = JSON.parse(text).items[0].session
      expect(await call(client, 'activity_history', { session })).not.toContain('review requested')
      await call(client, 'activity_history', { session, context: true }, true)
      await call(client, 'activity_sessions', { workspace: 'other' }, true)
      await call(client, 'activity_history', { path: 'another' }, true)
      expect(() => activityReader('sample', false).history({ session, context: true })).toThrow()
    })
  })

  it('requires a selected session and checks the declared scope on every read', async () => {
    expect(() => activityReader('other', false)).toThrow()
    await host(true, async (client) => {
      const session = JSON.parse(await call(client, 'activity_sessions', { since: '1d' })).items[0].session
      expect(await call(client, 'activity_history', { session, context: true })).toContain('review requested')
      expect(await call(client, 'activity_history', { countsOnly: true })).not.toMatch(/review requested|bridge/)
      await call(client, 'activity_history', { context: true }, true)
      await call(client, 'activity_history', { session, context: true, countsOnly: true }, true)
      declare('changed')
      await call(client, 'activity_history', { session, context: true }, true)
      await call(client, 'activity_sessions', {}, true)
    })
  })

  it('fits long Unicode excerpts into complete MCP pages without losing the tail', async () => {
    const expected = Array.from({ length: 54 }, (_, i) => String(i) + '验'.repeat(316))
    for (const excerpt of expected) {
      await recordActivity('sample', { state: 'idle', session: 'private-identifier' }, false,
        { source: 'codex', kind: 'Stop', project: 'bridge', excerpt })
    }
    await host(true, async (client) => {
      const session = JSON.parse(await call(client, 'activity_sessions')).items[0].session
      const seen: string[] = []
      for (let page = 0; page < 4; page++) {
        const text = await call(client, 'activity_history', { session, context: true, limit: 100, offset: seen.length })
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(48 * 1024)
        const result = JSON.parse(text)
        expect(result.counts.events).toBe(expected.length + 1)
        for (const row of result.items) seen.push(row.excerpt)
        if (!result.hasMore) break
        expect(result.nextOffset).toBe(seen.length)
      }
      expect(seen).toEqual([...expected.reverse(), 'review requested'])
    })
  })

  it('rejects a replaced history directory even with the same label', () => {
    const reader = activityReader('sample', true)
    const dir = join(home, 'config/tool-bridge/activity')
    renameSync(dir, dir + '-old')
    mkdirSync(dir, { mode: 0o700 })
    expect(() => reader.sessions({})).toThrow(expect.objectContaining({ code: 'conflict' }))
  })
})
