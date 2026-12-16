import type { DiscoverResult, ResourceHit } from '@tool-bridge/sdk/client'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionContext, type SessionState } from '@/lib/session-context'
import { WorkspaceBuilderPage } from '@/pages/WorkspaceBuilderPage'

const profile = { id: 'a', name: 'a', baseUrl: 'https://example.test', sk: 'tbk_current' }
const session: SessionState = {
  active: profile, conn: profile, revision: 1, profiles: [],
  login: vi.fn(), logout: vi.fn(), removeProfile: vi.fn(), switchTo: vi.fn(),
}
const context: ResourceHit = { kind: 'context', name: 'notes', uri: 'context://notes', path: 'team/notes' }
const project = (deviceId: string): ResourceHit => ({
  ...context, project: true, deviceId, path: `device/${deviceId}/projects/notes`, presence: 'online',
})
const fetcher = vi.fn<typeof fetch>()
const writeText = vi.fn().mockResolvedValue(undefined)
function response(items: ResourceHit[], state: DiscoverResult['state'] = 'found') {
  return Response.json({ items, state, partial: state === 'partial' })
}
function page(value = session) {
  return <SessionContext.Provider value={value}><WorkspaceBuilderPage /></SessionContext.Provider>
}
function button(name: string) {
  return screen.getByRole('button', { name }) as HTMLButtonElement
}
async function click(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
}
beforeEach(() => {
  vi.stubGlobal('fetch', fetcher)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
})
afterEach(() => {
  cleanup()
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
