import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/client'
import { PassThrough } from 'node:stream'
import type { ProjectClient } from '../src/project/client'
import { serveReview } from '../src/project/reviewMcp'
import { CliError } from '../src/http'

vi.mock('@modelcontextprotocol/server/stdio', { spy: true })

const revision = 'tb-project-v1:' + 'a'.repeat(64)
const path = 'src/test.ts'
function fixture() {
  return {
    info: { name: 'demo', deviceId: 'mac', editable: false, commands: [] },
    review: { uri: 'device://mac/projects/demo', revision, files: 1, bytes: 5 },
    list: vi.fn().mockResolvedValue({ revision, entries: [{ name: 'src', kind: 'directory' }], truncated: false }),
    read: vi.fn().mockResolvedValue({ revision, content: 'a\nb\nc', version: 'private' }),
    grep: vi.fn().mockResolvedValue({ revision, matches: [{ path, line: 2, text: 'b' }], truncated: false }),
    edit: vi.fn(), run: vi.fn(),
  } satisfies ProjectClient
}

// Run the SDK handshake and stdio framing over two pipes without replacing process.stdin or stdout.
async function connect() {
  const sdk = await vi.importActual<typeof import('@modelcontextprotocol/server/stdio')>('@modelcontextprotocol/server/stdio')
  const input = new PassThrough()
  const output = new PassThrough()
  const project = fixture()
  const client = new Client({ name: 'review-test', version: '1.0' })
  vi.mocked(serveStdio).mockImplementationOnce((factory) => {
    const server = sdk.serveStdio(factory, { transport: new StdioServerTransport(input, output) })
    onTestFinished(async () => {
      await client.close()
      await server.close()
    })
    return server
  })
  serveReview(project)
  await client.connect(new StdioServerTransport(output, input))
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args })
  return { project, client, call }
}

describe('read-only Codex project review', () => {
  it('requires a pinned, matching, read-only project before serving', () => {
    const project = fixture()
    expect(() => serveReview({ ...project, review: undefined })).toThrow(/verified/)
    expect(() => serveReview({ ...project, info: { ...project.info, name: 'other' } })).toThrow(/verified/)
    expect(() => serveReview({ ...project, info: { ...project.info, editable: true } })).toThrow(/verified/)
  })

  it('exposes only ls, read and grep and returns plain text from the fixed project', async () => {
    const { project, client, call } = await connect()
    const { tools } = await client.listTools()
    expect(tools.map(t => t.name).sort()).toEqual(['grep', 'ls', 'read'])
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true)
      expect(tool.inputSchema.additionalProperties).toBe(false)
    }
    expect((await call('ls')).content).toEqual([{ type: 'text', text: 'src/' }])
    expect(project.list).toHaveBeenCalledWith('.', { offset: 0, limit: undefined })
    expect((await call('read', { path, offset: 2, limit: 1 })).content).toEqual([
      { type: 'text', text: '2\tb\n[Truncated. Continue with offset=3.]' },
    ])
    const options = { literal: true, ignoreCase: true, glob: '*.ts', limit: 5 }
    expect((await call('grep', { pattern: 'b', ...options })).content).toEqual([{ type: 'text', text: path + ':2:b' }])
    expect(project.grep).toHaveBeenCalledWith('b', '.', { ...options, offset: 0 })
    for (const args of [{ id: 'other' }, { session: {} }, { revision }, { offset: 0 }, { path: '../outside' }]) {
      expect((await call('read', { path, ...args })).isError).toBe(true)
    }
    expect(project.read).toHaveBeenCalledTimes(1)
    expect(project.edit).not.toHaveBeenCalled()
    expect(project.run).not.toHaveBeenCalled()
  })

  it('continues listings at the first unseen entry even when the host cuts a page short', async () => {
    const { call, project } = await connect()
    project.list.mockResolvedValue({
      revision, entries: Array.from({ length: 300 }, (_, i) => ({ name: 'a'.repeat(190) + i, kind: 'file' })),
      nextOffset: 800, truncated: true,
    })
    const response = await call('ls', { path: 'src', offset: 500, limit: 300 })
    expect(project.list).toHaveBeenCalledWith('src', { offset: 500, limit: 300 })
    const row = response.content[0]
    if (row?.type !== 'text') throw new Error('Expected text')
    const shown = row.text.split('\n').length - 1
    expect(shown).toBeLessThan(300)
    expect(row.text).toContain('offset=' + (500 + shown))
    expect((await call('grep', { pattern: 'fee', offset: -1 })).isError).toBe(true)
    expect(project.grep).not.toHaveBeenCalled()
  })

  it('redacts upstream failures and rejects a missing or conflicting revision before formatting', async () => {
    const { project, call } = await connect()
    project.read.mockRejectedValueOnce(new CliError('private access token', 'conflict'))
      .mockResolvedValueOnce({ revision: 'different', content: 'private' })
      .mockResolvedValueOnce({ content: 'private' })
      .mockRejectedValueOnce(new Error('private'))
    for (let i = 0; i < 4; i++) {
      const response = await call('read', { path })
      expect(response.isError).toBe(true)
      expect(JSON.stringify(response)).not.toContain('private')
      if (i < 3) expect(JSON.stringify(response)).toContain('changed')
    }
  })

  it('bounds long lines and output, including a continuation hint', async () => {
    const { project, call } = await connect()
    project.read.mockResolvedValueOnce({ revision, content: ('字'.repeat(1997) + '🌿tail\n').repeat(40) })
    const result = await call('read', { path })
    const text = result.content[0]
    if (text?.type !== 'text') throw new Error('Expected text')
    expect(Buffer.byteLength(text.text)).toBeLessThanOrEqual(32 * 1024)
    expect(Buffer.from(text.text).toString()).toBe(text.text)
    expect(text.text).toContain('line truncated')
    expect(text.text).toContain('offset=')
  })
})
