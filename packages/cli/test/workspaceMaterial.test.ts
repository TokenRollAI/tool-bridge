import { afterEach, describe, expect, it } from 'vitest'
import { describeTool, readMaterial } from '../src/workspace/material'
import { callDirect, resetFetch, setFetch } from '../src/http'
import { TEST_ADMIN_SK } from '../../app/test/fixtures'
import { createTestApp } from '../../app/test/harness'

const target = { baseUrl: 'https://tb.test', sk: TEST_ADMIN_SK }
const context = { kind: 'context', path: 'team/notes', uri: 'context://notes/Guide/Price%20Rules' } as const
const skill = { kind: 'skill', path: 'team/guides', uri: 'skill://guides/review' } as const
const tool = { kind: 'tool', path: 'system/sk', uri: 'tool://sk' } as const

afterEach(() => resetFetch())

describe('workspace materials', () => {
  it('reads the exact bound Context entry, Skill document and one bundled file via the in-memory gateway', async () => {
    const tb = await createTestApp()
    setFetch((url, init) => tb.request(String(url), init))
    for (const [kind, path] of [['context', context.path], ['skillhub', skill.path]]) {
      await callDirect(target, path + '/~register', {
        path, kind, description: 'workspace test', config: { kind, provider: 'storage' },
      })
    }
    const data = { '价 格': 12, 'currency': 'CNY' }
    await callDirect(target, context.path + '/write', { path: 'Guide/Price Rules', entry: { content: data } })
    const doc = '---\nname: review\ndescription: Verify prices.\n---\n# Price review\n'
    const file = { path: 'Guide/Check.md', content: 'Read pricing rules.' }
    await callDirect(target, skill.path + '/publish', { files: [{ path: 'SKILL.md', content: doc }, file] })
    expect(await readMaterial(target, context)).toEqual({ uri: context.uri, content: JSON.stringify(data) })
    expect(await readMaterial(target, skill)).toEqual({ uri: skill.uri, content: doc })
    const uri = skill.uri + '/' + file.path
    expect(await readMaterial(target, { ...skill, uri })).toEqual({ uri, content: file.content })
  })

  it('projects only matching tool contracts without invoking the tool', async () => {
    const tb = await createTestApp()
    setFetch(async (url, init) => {
      expect(init?.method ?? 'GET').toBe('GET')
      return tb.request(String(url), init)
    })
    const list = await describeTool(target, tool)
    expect(list.commands.length).toBeGreaterThan(1)
    for (const cmd of list.commands) expect(cmd).not.toHaveProperty('inputSchema')
    const single = await describeTool(target, { ...tool, uri: tool.uri + '/list' })
    expect(single.commands).toEqual([expect.objectContaining({
      name: 'list', path: '/system/sk/list', inputSchema: expect.objectContaining({ type: 'object' }),
    })])
    await expect(describeTool(target, { ...tool, uri: tool.uri + '/missing' })).rejects.toMatchObject({ code: 'not_found' })
  })

  const get = { method: 'POST', name: 'get', path: '/team/notes/get', scope: 'read', effect: 'read' }
  const node = { path: context.path, kind: 'context', description: '' }
  const help = { htbp: '1', node, cmds: [get] }
  it('rejects substituted nodes and unsafe or ambiguous get commands before dispatch', async () => {
    const sent: string[] = []
    for (const response of [
      { ...help, node: { ...node, kind: 'tool' } },
      { ...help, node: { ...node, path: 'other/notes' } },
      { ...help, cmds: [get, get] },
      ...[{ scope: 'write' }, { effect: 'write' }, { confirm: true }, { path: '/other/notes/get' }]
        .map(patch => ({ ...help, cmds: [{ ...get, ...patch }] })),
    ]) {
      setFetch(async (url, init) => {
        if (init?.method === 'POST') sent.push(String(url))
        return Response.json(response)
      })
      await expect(readMaterial(target, context)).rejects.toThrow()
    }
    expect(sent).toEqual([])
  })

  it('never echoes provider error text even to a CLI caller', async () => {
    const failure = () => Response.json({
      code: 'not_found', message: 'https://files.test/private?token=test-secret', retryable: false,
    }, { status: 404 })
    setFetch(async (_, init) => init?.method === 'POST' ? failure() : Response.json(help))
    await expect(readMaterial(target, context)).rejects.toMatchObject({
      code: 'not_found', message: expect.not.stringContaining('test-secret'),
    })
    setFetch(async () => failure())
    await expect(describeTool(target, tool)).rejects.toMatchObject({
      code: 'not_found', message: expect.not.stringContaining('test-secret'),
    })
  })

  it('rejects wrong skill identities and unbound or non-canonical selectors', async () => {
    let requests = 0
    setFetch(async (_, init) => {
      requests++
      if (init?.method === 'POST') return Response.json({ id: 'other', path: 'other.txt', content: 'private' })
      return Response.json({
        ...help, node: { ...node, kind: 'skillhub', path: skill.path },
        cmds: [{ ...get, path: '/' + skill.path + '/get' }],
      })
    })
    for (const uri of [skill.uri, skill.uri + '/readme.txt']) {
      await expect(readMaterial(target, { ...skill, uri })).rejects.toMatchObject({ code: 'conflict' })
    }
    for (const uri of ['skill://guides', 'skill://guides/review/../other', 'skill://other/review', 'tool://guides/get']) {
      await expect(readMaterial(target, { ...skill, uri })).rejects.toThrow()
    }
    expect(requests).toEqual(4)
  })

  it('does not expose a sibling entry, signed URL, bearer reference or current credential', async () => {
    const requests: string[] = []
    const uri = 'node://team/notes/Guide/Price Rules'
    const token = 'private-test-token'
    for (const value of [
      { uri: uri + '2', content: token },
      { uri, content: { $ref: 'https://files.test/' + token } },
      { uri, content: [{ $ref: 'https://files.test/' + token }] },
      { uri, content: 'https://tb.test/~store/shares/' + token },
      { uri, content: 'https://s3.test/file?X-Amz-Signature=' + token },
      { uri, content: { note: 'Bearer ' + token } },
      { uri, content: target.sk },
    ]) {
      setFetch(async (url, init) => {
        requests.push(new URL(String(url)).origin)
        return Response.json(init?.method === 'POST' ? value : help)
      })
      await expect(readMaterial(target, context)).rejects.toMatchObject({
        code: expect.stringMatching(/^(conflict|permission_denied)$/),
        message: expect.not.stringContaining(token),
      })
    }
    expect(new Set(requests)).toEqual(new Set([target.baseUrl]))
  })
})
