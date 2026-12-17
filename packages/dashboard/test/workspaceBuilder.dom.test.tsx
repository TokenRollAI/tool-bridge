import type { DiscoverResult, ResourceHit } from '@tool-bridge/sdk/client'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionContext, type SessionState } from '@/lib/session-context'
import { WorkspaceBuilderPage } from '@/pages/WorkspaceBuilderPage'

await import('@/components/SchemaFormRenderer')

const profile = { id: 'a', name: 'a', baseUrl: 'https://example.test', sk: 'tbk_current' }
const session: SessionState = {
  active: profile, conn: profile, revision: 1, profiles: [],
  login: vi.fn(), logout: vi.fn(), removeProfile: vi.fn(), switchTo: vi.fn(),
}
const context: ResourceHit = { kind: 'context', name: 'notes', uri: 'context://notes', path: 'team/notes' }
const project = (deviceId: string): ResourceHit => ({
  ...context, project: true, deviceId, path: `device/${deviceId}/projects/notes`, presence: 'online',
})
let cache: QueryClient
const fetcher = vi.fn<typeof fetch>()
const writeText = vi.fn().mockResolvedValue(undefined)
function response(items: ResourceHit[], state: DiscoverResult['state'] = 'found') {
  return Response.json({ items, state, partial: state === 'partial' })
}
function page(value = session) {
  return (
    <QueryClientProvider client={cache}>
      <SessionContext.Provider value={value}><WorkspaceBuilderPage /></SessionContext.Provider>
    </QueryClientProvider>
  )
}
function button(name: string) {
  return screen.getByRole('button', { name }) as HTMLButtonElement
}
async function click(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
}
beforeEach(() => {
  cache = new QueryClient()
  vi.stubGlobal('fetch', fetcher)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
})
afterEach(() => {
  cleanup()
  cache.clear()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('WorkspaceBuilderPage', () => {
  it('explicitly selects one physical project and exports only portable declarations', async () => {
    fetcher.mockResolvedValueOnce(response([project('mac'), project('nas')], 'ambiguous'))
      .mockResolvedValueOnce(response([project('nas')]))
    render(page())
    const uri = 'device://nas/projects/notes'
    await click('加入 ' + uri)
    await screen.findByLabelText('移除 ' + uri)
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]!.body))).toEqual({
      query: uri, exact: true, path: 'device/nas/projects/notes', project: true, kind: 'context',
    })
    const name = screen.getByLabelText('工作空间名称')
    fireEvent.change(name, { target: { value: 'Bad' } })
    expect(button('复制清单').disabled).toBe(true)
    fireEvent.change(name, { target: { value: 'demo' } })
    await click('复制清单')
    expect(JSON.parse(writeText.mock.calls[0]![0])).toEqual({ version: 1, workspace: 'demo', resources: [uri] })
    const create = vi.fn<(blob: Blob) => string>(() => 'blob:demo')
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL = create
      static override revokeObjectURL = vi.fn()
    })
    const link = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await click('下载 .tbconfig')
    expect(screen.getByText(/下载后请核对文件名/).textContent).toContain('tbconfig.json，请改名为 .tbconfig')
    expect(link.mock.instances[0]).toHaveProperty('download', '.tbconfig')
    expect(await create.mock.calls[0]![0].text()).toEqual(writeText.mock.calls[0]![0])
    await click('移除 ' + uri)
    expect(button('复制清单').disabled).toBe(true)
    await click('启动管理者')
    expect(screen.getByText('tb workspace init manager --name demo')).toBeTruthy()
  })

  it('keeps selector case, refuses traversal and never echoes gateway credentials', async () => {
    const entry = { ...context, selector: 'Spec/Plan.md', uri: 'context://notes/Spec/Plan.md' }
    fetcher.mockResolvedValueOnce(response([{ ...context, description: profile.sk }]))
      .mockResolvedValueOnce(response([entry])).mockResolvedValueOnce(response([entry]))
    render(page())
    await click('指定 context://notes 条目')
    const field = screen.getByLabelText('搜索资源名称或 URI') as HTMLInputElement
    expect(field.value).toBe('context://notes/')
    fireEvent.change(field, { target: { value: 'context://notes/%2e%2e/file' } })
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.change(field, { target: { value: entry.uri } })
    await click('加入 ' + entry.uri)
    await screen.findByLabelText('移除 ' + entry.uri)
    await click('预览 JSON')
    expect(document.querySelector('pre')?.textContent).toContain(entry.uri)
    expect(document.body.textContent).not.toContain(profile.sk)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('combines tools, agents and skills without persisting recipient IDs or private metadata', async () => {
    const keyId = '5366625b-43a5-4fb3-b364-fa8c677e51ca'
    const items: ResourceHit[] = [
      { kind: 'tool', name: 'git', uri: 'tool://git', path: 'tools/git' },
      { kind: 'agent', name: 'review', uri: 'agent://review', keyId },
      { kind: 'skill', name: 'team', uri: 'skill://team', path: 'skills/team' },
    ]
    fetcher.mockResolvedValueOnce(response([...items, {
      kind: 'context', name: 'tbk_private', path: 'team/tbk_private', uri: 'context://tbk_private',
    }]))
    for (const item of items) fetcher.mockResolvedValueOnce(response([item]))
    render(page())
    for (const item of items) {
      await click('加入 ' + item.uri)
      await screen.findByLabelText('移除 ' + item.uri)
    }
    expect(document.body.textContent).not.toContain(keyId)
    expect(document.body.textContent).not.toContain('tbk_private')
    await click('复制清单')
    expect(JSON.parse(writeText.mock.calls[0]![0])).toEqual({
      version: 1, workspace: 'team', resources: items.map(item => item.uri),
    })
  })

  it('recovers from a failed lookup without printing the upstream error', async () => {
    fetcher.mockRejectedValueOnce(new Error(profile.sk)).mockResolvedValueOnce(response([context]))
    render(page())
    await screen.findByRole('alert')
    expect(document.body.textContent).not.toContain(profile.sk)
    await click('重试')
    await screen.findByLabelText('加入 context://notes')
  })

  it('blocks duplicate addresses and never widens a device file to its project', async () => {
    fetcher.mockResolvedValueOnce(response([
      context, { ...context, path: 'other/notes' },
      { ...project('mac'), selector: 'README', uri: 'context://notes/README' },
      { ...project('nas'), presence: 'offline' },
    ]))
    render(page())
    const duplicates = await screen.findAllByLabelText('加入 context://notes')
    expect(duplicates).toHaveLength(2)
    expect(duplicates.every(row => row.hasAttribute('disabled'))).toBe(true)
    expect(screen.queryByText('device://mac/projects/notes')).toBeNull()
    expect(button('加入 device://nas/projects/notes').disabled).toBe(true)
    expect(button('下载 .tbconfig').disabled).toBe(true)
  })

  it.each(['ambiguous', 'partial'] as const)('does not trust a keyword match with %s exact results', async (state) => {
    fetcher.mockResolvedValueOnce(response([context]))
      .mockResolvedValueOnce(response(state === 'partial' ? [context] : [context, { ...context, path: 'other/notes' }], state))
    render(page())
    await click('加入 context://notes')
    await screen.findByRole('alert')
    expect(button('下载 .tbconfig').disabled).toBe(true)
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]!.body))).toEqual({ query: context.uri, exact: true })
  })

  it('clears selection and ignores late responses across profile revisions', async () => {
    let finish!: (value: Response) => void
    fetcher.mockResolvedValueOnce(response([context])).mockResolvedValueOnce(response([context]))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
      .mockResolvedValueOnce(response([], 'not_found'))
    const view = render(page())
    await click('加入 context://notes')
    await screen.findByLabelText('移除 context://notes')
    fireEvent.change(screen.getByLabelText('搜索资源名称或 URI'), { target: { value: 'old' } })
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3))
    view.rerender(page({ ...session, revision: 2 }))
    await screen.findByText(/暂无可用地址/)
    await act(async () => finish(response([context])))
    expect(screen.queryByText(context.uri)).toBeNull()
    expect(button('复制清单').disabled).toBe(true)
  })
})

const list = { name: 'list', path: '/team/notes/list', method: 'POST', effect: 'read', scope: 'read' }
function help(cmds = [list], path = context.path, kind = 'context') {
  return Response.json({ htbp: '1', node: { path, kind, description: '' }, cmds })
}

describe('Context entry selection', () => {
  it('lists only public paths in this namespace, pages and goes into folders without reading content', async () => {
    const selector = 'Spec/Plan 1.md'
    const uri = 'context://notes/Spec/Plan%201.md'
    const entry = { ...context, selector, uri }
    function entries(...paths: string[]) {
      return paths.map(path => ({ uri: 'node://team/notes/' + path, metadata: { private: profile.sk } }))
    }
    fetcher.mockResolvedValueOnce(response([context, project('mac')]))
      .mockResolvedValueOnce(response([context])).mockResolvedValueOnce(help())
      .mockResolvedValueOnce(Response.json({
        items: [
          { uri: 'node://team/notesX/foreign' },
          ...entries('..', '../escape', '%2e%2e/escape', '/absolute', 'a//b', 'tbk_private', 'x?token=hidden', 'first'),
        ],
        cursor: 'next-token',
      }))
      .mockResolvedValueOnce(response([context])).mockResolvedValueOnce(help())
      .mockResolvedValueOnce(Response.json({ items: entries('Spec/') }))
      .mockResolvedValueOnce(response([context])).mockResolvedValueOnce(help())
      .mockResolvedValueOnce(Response.json({ items: entries(selector, 'Spec2/wrong') }))
      .mockResolvedValueOnce(response([entry]))
      .mockResolvedValueOnce(response([context])).mockResolvedValueOnce(help())
      .mockResolvedValueOnce(Response.json({ items: entries('Spec/') }))
    render(page())
    await click('浏览 context://notes 条目')
    await screen.findByLabelText('加入 context://notes/first')
    expect(screen.queryByLabelText(/浏览 device/)).toBeNull()
    expect(screen.getAllByLabelText(/^加入 context:\/\/notes\//)).toHaveLength(1)
    await click('下一页')
    await click('打开目录 Spec')
    await click('加入 ' + uri)
    await screen.findByLabelText('移除 ' + uri)
    expect(screen.queryByText(/wrong/)).toBeNull()
    await click('上一级')
    await screen.findByLabelText('打开目录 Spec')
    expect(document.body.textContent).not.toContain(profile.sk)
    expect(document.body.textContent).not.toContain('next-token')
    const calls = fetcher.mock.calls.map(([url, init]) => ({
      path: new URL(String(url)).pathname, data: init?.body && JSON.parse(String(init.body)),
    }))
    expect(calls.filter(call => call.path !== '/~discover').map(call => call.path)).toEqual(
      Array(4).fill(['/team/notes/~help', '/team/notes/list']).flat(),
    )
    expect(calls.filter(call => call.path.endsWith('/list')).map(call => call.data)).toEqual([
      { path: '', opts: { limit: 30 } }, { path: '', opts: { limit: 30, cursor: 'next-token' } },
      { path: 'Spec', opts: { limit: 30 } }, { path: '', opts: { limit: 30, cursor: 'next-token' } },
    ])
    expect(calls[10]?.data).toEqual({ query: uri, exact: true })
    await click('复制清单')
    expect(JSON.parse(writeText.mock.calls[0]![0]).resources).toEqual([uri])
  })

  it.each([
    ['wrong node', () => help([list], 'other/notes')],
    ['wrong kind', () => help([list], context.path, 'tool')],
    ['wrong path', () => help([{ ...list, path: '/other/notes/list' }])],
    ['wrong scope', () => help([{ ...list, scope: 'write' }])],
    ['wrong effect', () => help([{ ...list, effect: 'write' }])],
    ['duplicate command', () => help([list, list])],
    ['requires confirmation', () => Response.json({ htbp: '1', node: { path: context.path, kind: 'context', description: '' }, cmds: [{ ...list, confirm: true }] })],
  ] as const)('never invokes list for %s', async (_, contract) => {
    fetcher.mockResolvedValueOnce(response([context])).mockResolvedValueOnce(response([context])).mockResolvedValueOnce(contract())
    render(page())
    await click('浏览 context://notes 条目')
    await screen.findByRole('alert')
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('rejects a changed source before calling help and does not expose project paths as entries', async () => {
    fetcher.mockResolvedValueOnce(response([context, { ...context, path: 'device/mac/projects/notes' }, { ...context, path: '../notes' }]))
      .mockResolvedValueOnce(response([{ ...context, path: 'other/notes' }]))
    render(page())
    await click('浏览 context://notes 条目')
    await screen.findByRole('alert')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})

describe('workspace draft', () => {
  it('keeps only validated declarations during navigation, isolates identities and clears in one click', async () => {
    const hit = { ...context, description: 'private metadata' }
    fetcher.mockImplementation(async () => response([hit]))
    const view = render(page())
    await click('加入 context://notes')
    await screen.findByLabelText('移除 context://notes')
    fireEvent.change(screen.getByLabelText('工作空间名称'), { target: { value: profile.sk } })
    fireEvent.change(screen.getByLabelText('搜索资源名称或 URI'), { target: { value: 'private query' } })
    const key = ['tb', profile.id, profile.baseUrl, session.revision, 'workspace-draft']
    expect(cache.getQueryData(key)).toEqual({ workspace: 'team', resources: [context.uri] })
    expect(JSON.stringify(cache.getQueryCache().getAll().map(q => q.queryKey))).not.toContain(profile.sk)
    fireEvent.change(screen.getByLabelText('工作空间名称'), { target: { value: 'daily' } })
    view.unmount()
    const other = render(page({ ...session, active: { ...profile, id: 'another' } }))
    expect(screen.queryByLabelText('移除 context://notes')).toBeNull()
    other.unmount()
    const back = render(page())
    expect(screen.getByLabelText('工作空间名称')).toHaveProperty('value', 'daily')
    expect(screen.getByLabelText('搜索资源名称或 URI')).toHaveProperty('value', '')
    expect(screen.getByLabelText('移除 context://notes')).toBeTruthy()
    await click('清空草稿')
    back.unmount()
    render(page())
    expect(screen.queryByLabelText('移除 context://notes')).toBeNull()
    expect(screen.getByLabelText('工作空间名称')).toHaveProperty('value', 'team')
  })
})

function selectFile(source: string) {
  const file = new File([source], '.tbconfig', { type: 'application/json' })
  fireEvent.change(screen.getByLabelText('选择本地 .tbconfig'), { target: { files: [file] } })
}

describe('local .tbconfig import', () => {
  const uri = 'device://mac/projects/notes'
  const config = { version: 1, workspace: 'design', resources: [context.uri, uri] }

  it('previews locally and verifies each exact URI only on explicit confirmation', async () => {
    fetcher.mockResolvedValueOnce(response([context])).mockResolvedValueOnce(response([context]))
      .mockResolvedValueOnce(response([project('mac')]))
    render(page())
    await screen.findByLabelText('加入 context://notes')
    const show = vi.spyOn(HTMLInputElement.prototype, 'click')
    await click('导入 .tbconfig')
    expect(show).toHaveBeenCalledTimes(1)
    selectFile(JSON.stringify(config, null, 2) + '\n')
    await screen.findByLabelText('本地导入预览')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(button('复制清单').disabled).toBe(true)
    expect(JSON.stringify(cache.getQueryCache().getAll().map(q => q.state.data))).not.toContain('design')
    await click('核对来源并合入')
    await screen.findByLabelText('移除 ' + uri)
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]!.body))).toEqual({ query: context.uri, exact: true })
    expect(JSON.parse(String(fetcher.mock.calls[2]![1]!.body))).toEqual({
      query: uri, exact: true, kind: 'context', project: true, path: 'device/mac/projects/notes',
    })
    await click('复制清单')
    expect(JSON.parse(writeText.mock.calls[0]![0])).toEqual(config)
  })

  it('checks up to four sources together and stops after the first failing batch', async () => {
    let complete!: (value: Response) => void
    fetcher.mockResolvedValueOnce(response([context]))
      .mockImplementationOnce(() => new Promise((resolve) => { complete = resolve }))
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response([]))
    render(page())
    await screen.findByLabelText('加入 context://notes')
    selectFile(JSON.stringify({ ...config, resources: [context.uri, uri, 'tool://a', 'tool://b', 'tool://c'] }))
    await click('核对来源并合入')
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(5))
    await act(async () => complete(response([context])))
    expect((await screen.findByRole('alert')).textContent).toContain('第 2 项')
    expect(fetcher).toHaveBeenCalledTimes(5)
    expect(button('下载 .tbconfig').disabled).toBe(true)
  })

  it('keeps existing selections and name intact on a mismatch and retries without duplicates', async () => {
    fetcher.mockResolvedValueOnce(response([context])).mockResolvedValueOnce(response([context]))
      .mockResolvedValueOnce(response([context])).mockResolvedValueOnce(response([project('other')]))
      .mockResolvedValueOnce(response([context])).mockResolvedValueOnce(response([project('mac')]))
    render(page())
    await click('加入 context://notes')
    await screen.findByLabelText('移除 context://notes')
    fireEvent.change(screen.getByLabelText('工作空间名称'), { target: { value: 'daily' } })
    selectFile(JSON.stringify(config))
    await click('核对来源并合入')
    await screen.findByRole('alert')
    await click('复制清单')
    expect(JSON.parse(writeText.mock.calls[0]![0])).toEqual({ version: 1, workspace: 'daily', resources: [context.uri] })
    await click('核对来源并合入')
    await screen.findByLabelText('移除 ' + uri)
    await click('复制清单')
    expect(JSON.parse(writeText.mock.calls[1]![0])).toEqual({ ...config, workspace: 'daily' })
  })

  it('rejects nonportable input before display, caching or discovery', async () => {
    fetcher.mockResolvedValueOnce(response([context]))
    render(page())
    await screen.findByLabelText('加入 context://notes')
    for (const source of [
      JSON.stringify({ ...config, resources: ['context://notes/Authorization%3A%20Basic%20ZGVtbzpkZW1v'] }),
      JSON.stringify({ ...config, resources: ['context://notes/X-Api-Key%3A%20demo123'] }),
      JSON.stringify({ ...config, token: profile.sk }),
      JSON.stringify({ ...config, workspace: profile.sk }),
      JSON.stringify({ ...config, resources: ['context://notes/%74bk_private'] }),
      JSON.stringify({ ...config, resources: ['context://notes/%2e%2e/bad'] }),
      JSON.stringify({ ...config, resources: ['device://mac/projects/notes/file'] }),
      JSON.stringify({ ...config, resources: [uri, uri] }),
      JSON.stringify({ ...config, resources: Array.from({ length: 25 }, (_, i) => 'tool://tool' + i) }),
      JSON.stringify(config).replace('"version":1', '"version":2,"version":1'),
      JSON.stringify(config) + ' '.repeat(16 * 1024),
    ]) {
      selectFile(source)
      await screen.findByRole('alert')
      expect(screen.queryByLabelText('本地导入预览')).toBeNull()
      expect(document.body.textContent).not.toContain(profile.sk)
    }
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('cancels verification when switching identity and ignores late discovery', async () => {
    let finish!: (value: Response) => void
    fetcher.mockResolvedValueOnce(response([context]))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
      .mockResolvedValueOnce(response([project('mac')]))
      .mockResolvedValueOnce(response([], 'not_found'))
    const view = render(page())
    await screen.findByLabelText('加入 context://notes')
    selectFile(JSON.stringify(config))
    await click('核对来源并合入')
    view.rerender(page({ ...session, revision: 2 }))
    await screen.findByText(/暂无可用地址/)
    await act(async () => finish(response([context])))
    expect(fetcher).toHaveBeenCalledTimes(4)
    expect(screen.queryByLabelText('本地导入预览')).toBeNull()
    expect(button('下载 .tbconfig').disabled).toBe(true)
  })
})

describe('workspace lifecycle', () => {
  it('expires a draft five minutes after leaving, not while editing', async () => {
    fetcher.mockImplementation(async () => response([context]))
    const view = render(page())
    await click('加入 context://notes')
    await screen.findByLabelText('移除 context://notes')
    const key = ['tb', profile.id, profile.baseUrl, session.revision, 'workspace-draft']
    vi.useFakeTimers()
    try {
      vi.advanceTimersByTime(301_000)
      expect(cache.getQueryData(key)).toEqual({ workspace: 'team', resources: [context.uri] })
      view.unmount()
      vi.advanceTimersByTime(299_999)
      expect(cache.getQueryData(key)).toBeTruthy()
      vi.advanceTimersByTime(1)
      expect(cache.getQueryData(key)).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears the draft without refetching results or letting an in-flight selection restore it', async () => {
    const tool: ResourceHit = { name: 'git', kind: 'tool', path: 'tools/git', uri: 'tool://git' }
    let finish!: (value: Response) => void
    fetcher.mockResolvedValueOnce(response([context, tool])).mockResolvedValueOnce(response([context]))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    render(page())
    await click('加入 context://notes')
    await screen.findByLabelText('移除 context://notes')
    await click('加入 tool://git')
    await click('清空草稿')
    await act(async () => finish(response([tool])))
    expect(button('加入 tool://git').disabled).toBe(false)
    expect(button('下载 .tbconfig').disabled).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('stops import verification on cancellation without overwriting the draft', async () => {
    let finish!: (value: Response) => void
    fetcher.mockResolvedValueOnce(response([context]))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    render(page())
    await screen.findByLabelText('加入 context://notes')
    selectFile(JSON.stringify({ version: 1, workspace: 'daily', resources: [context.uri] }))
    await click('核对来源并合入')
    await click('取消')
    await act(async () => finish(response([context])))
    expect(button('下载 .tbconfig').disabled).toBe(true)
    expect(screen.getByLabelText('工作空间名称')).toHaveProperty('value', 'team')
    expect(screen.queryByLabelText('本地导入预览')).toBeNull()
  })
})

describe('manual workspace inspection', () => {
  const sourceId = 'a'.repeat(64)
  const tool: ResourceHit = { kind: 'tool', name: 'issues', path: 'team/issues', uri: 'tool://issues/get', selector: 'get' }
  const target = { uri: tool.uri, path: tool.path, sourceId }
  const info = { ...target, command: 'get', provider: 'http', effect: 'read', inputSchema: { type: 'object' } }
  const parent = { ...tool, selector: undefined, uri: 'tool://issues' }
  const lookup = { ...list, name: 'get', path: '/team/issues/get', scope: 'call' }
  const entry = { ...context, uri: 'context://notes/Spec/Plan.md', selector: 'Spec/Plan.md' }
  const material = { uri: entry.uri, path: entry.path, version: 'v-101', sourceId }
  const paths = () => fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname)
  const sent = () => JSON.parse(String(fetcher.mock.calls.at(-1)![1]!.body))

  async function inspect(hit: ResourceHit, data: object) {
    fetcher.mockResolvedValueOnce(response([hit])).mockResolvedValueOnce(response([hit]))
      .mockResolvedValueOnce(response([hit])).mockResolvedValueOnce(Response.json(data))
    const view = render(page())
    await click('加入 ' + hit.uri)
    await click('查看来源 ' + hit.uri)
    return view
  }

  it('loads real commands on demand and limits writes and unknown effects to inspecting the contract', async () => {
    const update = { ...lookup, name: 'update', path: '/team/issues/update', effect: 'write' }
    const duplicate = { ...lookup, name: 'dupe', path: '/team/issues/dupe' }
    fetcher.mockResolvedValueOnce(response([parent]))
      .mockResolvedValueOnce(help([
        { ...lookup, h: 'Find one issue' }, update, duplicate, duplicate,
        { ...lookup, name: 'wrong', path: '/other/issues/wrong' },
        { ...lookup, name: 'unsafe', path: '/team/issues/unsafe', effect: 'unknown', h: profile.sk },
      ], parent.path, 'http'))
      .mockResolvedValueOnce(Response.json({
        htbp: '1', node: { path: 'team/issues/update', kind: 'http', description: '' },
        cmds: [{ ...update, inputSchema: { type: 'object', required: ['title'] } }],
      }))
      .mockResolvedValueOnce(response([tool]))
    render(page())
    await screen.findByLabelText('指定 tool://issues 命令')
    expect(paths()).toEqual(['/~discover'])
    await click('指定 tool://issues 命令')
    await screen.findByText('Find one issue')
    expect(paths()).toEqual(['/~discover', '/team/issues/~help'])
    expect(screen.getAllByText('仅查看契约')).toHaveLength(2)
    expect(screen.queryByText('wrong')).toBeNull()
    expect(screen.queryByText('dupe')).toBeNull()
    expect(screen.queryByLabelText('加入 tool://issues/update')).toBeNull()
    expect(document.body.textContent).not.toContain(profile.sk)
    await click('查看契约 update')
    await screen.findByText(/"title"/)
    expect(paths().at(-1)).toBe('/team/issues/update/~help')
    expect(fetcher.mock.calls[2]?.[1]?.method).toBe('GET')
    await click('加入 ' + tool.uri)
    await screen.findByLabelText('查看来源 ' + tool.uri)
    expect(sent()).toEqual({ query: tool.uri, exact: true })
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it('discards a late command index on identity change', async () => {
    let finish!: (result: Response) => void
    fetcher.mockResolvedValueOnce(response([parent]))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
      .mockResolvedValueOnce(response([], 'not_found'))
    const view = render(page())
    await click('指定 tool://issues 命令')
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
    view.rerender(page({ ...session, revision: 2 }))
    await act(async () => finish(help([lookup], parent.path, 'http')))
    await screen.findByText(/暂无可用地址/)
    expect(screen.queryByLabelText('加入 ' + tool.uri)).toBeNull()
  })

  it('uses the existing field editor, keeps arguments across mode switches and submits only explicit input', async () => {
    await inspect(tool, {
      ...info, inputSchema: {
        type: 'object', required: ['id'], additionalProperties: false,
        properties: { id: { type: 'string', description: 'Issue ID' }, limit: { type: 'integer', default: 9 } },
      },
    })
    const field = await screen.findByLabelText(/^id · string/)
    expect(screen.getByText('必填 id（string）')).toBeTruthy()
    expect(screen.queryByText(/"additionalProperties"/)).toBeNull()
    await click('查看输入契约')
    expect(screen.getByText(/"additionalProperties"/)).toBeTruthy()
    await click('收起输入契约')
    await click('执行只读查询')
    await screen.findByText('请填写必填参数 id')
    expect(fetcher).toHaveBeenCalledTimes(4)
    fireEvent.change(field, { target: { value: 'A17' } })
    await click('JSON 编辑')
    const json = screen.getByLabelText('参数 JSON') as HTMLTextAreaElement
    expect(JSON.parse(json.value)).toEqual({ id: 'A17' })
    fireEvent.change(json, { target: { value: '{"id":"B12","extra":true}' } })
    expect(button('表单编辑').disabled).toBe(true)
    fireEvent.change(json, { target: { value: '{"id":"B12"}' } })
    await click('表单编辑')
    expect(await screen.findByLabelText(/^id · string/)).toHaveProperty('value', 'B12')
    fetcher.mockResolvedValueOnce(Response.json({ ...target, content: 'found' }))
    await click('执行只读查询')
    await screen.findByText('found')
    expect(sent()).toEqual({ ...target, arguments: { id: 'B12' } })
  })

  it('shows required types for complex JSON without rendering raw schema until requested', async () => {
    await inspect(tool, { ...info, inputSchema: {
      type: 'object', required: ['filters'], properties: { filters: { type: 'array', items: { type: 'string' } } },
    } })
    await screen.findByText('必填 filters（array）')
    expect(screen.getByLabelText('参数 JSON')).toBeTruthy()
    expect(screen.queryByText(/"items"/)).toBeNull()
    expect(button('查看输入契约').getAttribute('aria-expanded')).toBe('false')
  })

  it('lets the user specify a command, inspect it and deliberately query without exporting arguments or results', async () => {
    fetcher.mockResolvedValueOnce(response([parent]))
      .mockRejectedValueOnce(new Error(profile.sk))
      .mockResolvedValueOnce(response([tool])).mockResolvedValueOnce(response([tool]))
      .mockResolvedValueOnce(response([tool])).mockResolvedValueOnce(Response.json(info))
      .mockResolvedValueOnce(Response.json({ ...target, content: 'private query result' }))
    render(page())
    await click('指定 tool://issues 命令')
    await screen.findByText(/可在上方手动补全 URI/)
    expect(document.body.textContent).not.toContain(profile.sk)
    const search = screen.getByLabelText('搜索资源名称或 URI')
    expect(search).toHaveProperty('value', 'tool://issues/')
    fireEvent.change(search, { target: { value: tool.uri } })
    await click('加入 ' + tool.uri)
    await screen.findByLabelText('查看来源 ' + tool.uri)
    expect(paths()).toEqual(['/~discover', '/team/issues/~help', '/~discover', '/~discover'])
    await click('查看来源 ' + tool.uri)
    await screen.findByText('HTTP GET · 只读')
    expect(screen.getByText('team/issues')).toBeTruthy()
    expect(paths().slice(4)).toEqual(['/~discover', '/~workspace/tools/resolve'])
    expect(sent()).toEqual({ uri: tool.uri, path: tool.path })
    expect(screen.getByText('tb workspace pin ' + tool.uri + ' --expect ' + sourceId)).toBeTruthy()
    expect(screen.getByText('tb workspace call ' + tool.uri + ' --expect ' + sourceId + ' --args-file args.json')).toBeTruthy()
    await click('复制精确引用')
    expect(JSON.parse(writeText.mock.calls[0]![0])).toEqual(target)
    const field = screen.getByLabelText('参数 JSON')
    for (const value of ['[]', '{', '{"~delivery":"fallback"}', '{"id":"tbk_test"}']) {
      fireEvent.change(field, { target: { value } })
      await click('执行只读查询')
      await screen.findByRole('alert')
    }
    expect(fetcher).toHaveBeenCalledTimes(6)
    const args = { id: 'private argument' }
    fireEvent.change(field, { target: { value: JSON.stringify(args) } })
    await click('执行只读查询')
    await screen.findByText('private query result')
    expect(paths().at(-1)).toBe('/~workspace/tools/call')
    expect(sent()).toEqual({ ...target, arguments: args })
    expect(JSON.stringify(cache.getQueryCache().getAll().map(q => q.state.data))).not.toContain('private')
    fireEvent.change(field, { target: { value: '{}' } })
    expect(screen.queryByText('private query result')).toBeNull()
    await click('关闭')
    await click('复制清单')
    expect(JSON.parse(writeText.mock.calls[1]![0])).toEqual({ version: 1, workspace: 'team', resources: [tool.uri] })
  })

  it('copies an exact Context reference, opens only that version on demand and clears it on conflict', async () => {
    await inspect(entry, material)
    await screen.findByText(material.version)
    expect(paths().at(-1)).toBe('/~workspace/materials/resolve')
    expect(sent()).toEqual({ uri: entry.uri, path: entry.path })
    await click('复制精确引用')
    expect(JSON.parse(writeText.mock.calls[0]![0])).toEqual(material)
    expect(screen.getByText('tb workspace material ' + entry.uri + ' --json')).toBeTruthy()
    fetcher.mockResolvedValueOnce(Response.json({ ...material, content: '<b>literal text</b>', contentType: 'text/markdown' }))
      .mockResolvedValueOnce(Response.json({ code: 'conflict', message: profile.sk, retryable: false }, { status: 409 }))
    await click('读取此版本')
    await screen.findByText('<b>literal text</b>')
    expect(sent()).toEqual(material)
    expect(paths().at(-1)).toBe('/~workspace/materials/open')
    await click('读取此版本')
    await screen.findByText(/来源、版本或访问权限已变化/)
    expect(document.body.textContent).not.toContain(profile.sk)
    expect(screen.queryByText('<b>literal text</b>')).toBeNull()
    expect(screen.queryByText(sourceId)).toBeNull()
    expect(screen.queryByLabelText('复制精确引用')).toBeNull()
  })

  it('does not prepare a shell command for a non-slug URI or accept a reply from another source', async () => {
    const custom = { ...entry, selector: 'a b', uri: 'context://notes/a%20b' }
    const exact = { ...material, uri: custom.uri }
    await inspect(custom, exact)
    await screen.findByText(/未生成终端命令/)
    expect(screen.queryByText(/tb workspace material/)).toBeNull()
    fetcher.mockResolvedValueOnce(Response.json({ ...exact, version: 'changed', contentType: 'text/plain', content: 'private' }))
    await click('读取此版本')
    await screen.findByRole('alert')
    expect(document.body.textContent).not.toContain('private')
  })

  it('refuses partial rediscovery and does not fall back when the workspace route is missing', async () => {
    fetcher.mockResolvedValueOnce(response([tool])).mockResolvedValueOnce(response([tool]))
      .mockResolvedValueOnce(response([tool], 'partial')).mockResolvedValueOnce(response([tool]))
      .mockResolvedValueOnce(Response.json({ code: 'not_found', message: profile.sk, retryable: false }, { status: 404 }))
    render(page())
    await click('加入 ' + tool.uri)
    await click('查看来源 ' + tool.uri)
    await screen.findByRole('alert')
    expect(paths()).toEqual(Array(3).fill('/~discover'))
    await click('重新核对')
    await screen.findByRole('alert')
    expect(paths().slice(3)).toEqual(['/~discover', '/~workspace/tools/resolve'])
    expect(screen.queryByLabelText('参数 JSON')).toBeNull()
    expect(document.body.textContent).not.toContain(profile.sk)
  })

  it('discards late responses when editing parameters or switching identity', async () => {
    const view = await inspect(tool, info)
    const field = await screen.findByLabelText('参数 JSON')
    let finish!: (value: Response) => void
    const pending = () => new Promise<Response>((resolve) => {
      finish = resolve
    })
    fetcher.mockImplementationOnce(pending)
    await click('执行只读查询')
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(5))
    fireEvent.change(field, { target: { value: '{"x":1}' } })
    await act(async () => finish(Response.json({ ...target, content: 'old arguments' })))
    expect(screen.queryByText('old arguments')).toBeNull()
    fetcher.mockImplementationOnce(pending)
      .mockResolvedValueOnce(response([], 'not_found'))
    await click('执行只读查询')
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(6))
    view.rerender(page({ ...session, revision: 2 }))
    await act(async () => finish(Response.json({ ...target, content: 'old identity' })))
    await screen.findByText(/暂无可用地址/)
    expect(screen.queryByText('old identity')).toBeNull()
    expect(screen.queryByText(sourceId)).toBeNull()
    expect(screen.queryByLabelText('参数 JSON')).toBeNull()
  })
})
