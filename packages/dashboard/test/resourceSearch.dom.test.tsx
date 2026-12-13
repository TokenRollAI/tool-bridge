import type { DiscoverResult, ResourceHit } from '@tool-bridge/sdk/client'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, useLocation } from 'react-router'
import { SessionContext, type SessionState } from '@/lib/session-context'
import { SearchPage } from '@/pages/SearchPage'

const mocks = vi.hoisted(() => ({
  commands: vi.fn(() => ({ data: { pages: [] } })),
}))
vi.mock('@/lib/queries', () => ({ useToolSearch: mocks.commands }))

const origin = 'https://tb.example'
const profile = { id: 'a', name: 'a', baseUrl: origin, sk: 'tbk_current' }
const session: SessionState = {
  active: profile, conn: profile, revision: 1, profiles: [],
  login: vi.fn(), logout: vi.fn(), removeProfile: vi.fn(), switchTo: vi.fn(),
}
const route = '/search?scope=resources'
const agentId = '5366625b-43a5-4fb3-b364-fa8c677e51ca'
const project: ResourceHit = {
  kind: 'context', project: true, deviceId: 'mac', presence: 'online',
  uri: 'context://bridge', name: 'bridge', path: 'device/mac/projects/bridge',
}
const agent: ResourceHit = { kind: 'agent', uri: 'agent://reviewer', name: 'reviewer', keyId: agentId }
const fetcher = vi.fn<typeof fetch>()
const writeText = vi.fn().mockResolvedValue(undefined)
const storageWrite = vi.fn()

function response(items: ResourceHit[], state: DiscoverResult['state'] = 'found') {
  return Response.json({ items, state, partial: state === 'partial' })
}

function Location() {
  const location = useLocation()
  return <output data-testid="location">{location.pathname + location.search}</output>
}
function page(url = route, state = session) {
  return (
    <MemoryRouter initialEntries={[url]}>
      <SessionContext.Provider value={state}>
        <SearchPage />
        <Location />
      </SessionContext.Provider>
    </MemoryRouter>
  )
}

function search(value: string) {
  fireEvent.change(screen.getByLabelText('资源名称或地址'), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: '查找' }))
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetcher)
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: storageWrite })
  vi.stubGlobal('navigator', { clipboard: { writeText } })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('Dashboard resource discovery', () => {
  it('keeps the existing command search and federation link while resource queries stay off history', async () => {
    fetcher.mockResolvedValueOnce(response([], 'not_found')).mockResolvedValueOnce(response([project]))
    render(page('/search?q=weather&federation=local'))
    expect(mocks.commands).toHaveBeenCalledWith('weather', { federation: 'local' })
    expect(fetcher).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: '资源发现' }))
    await screen.findByText('没有可见的匹配资源')
    search('context://bridge')
    await screen.findByText('device://mac/projects/bridge')
    expect(fetcher).toHaveBeenCalledTimes(2)
    const [url, options] = fetcher.mock.calls[1]!
    expect(url).toBe(origin + '/~discover')
    expect(options?.method).toBe('POST')
    expect(JSON.parse(String(options?.body))).toEqual({ query: 'context://bridge', limit: 40 })
    expect(screen.getByTestId('location').textContent).not.toContain('bridge')
    expect(storageWrite).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: '工具命令' }))
    expect(screen.getByTestId('location').textContent).toBe('/search?q=weather&federation=local')
    expect((screen.getByLabelText('工具搜索关键词') as HTMLInputElement).value).toBe('weather')
  })

  it('keeps physical paths distinct and only copies validated online project commands', async () => {
    const offline: ResourceHit = { ...project, deviceId: 'nas', path: 'device/nas/projects/bridge', presence: 'offline' }
    const stale: ResourceHit = { ...project, deviceId: 'dev', path: 'device/dev/projects/bridge', presence: 'stale' }
    fetcher.mockResolvedValueOnce(response([], 'not_found'))
      .mockResolvedValueOnce(response([project, offline, stale], 'ambiguous'))
    render(page())
    await screen.findByText('没有可见的匹配资源')
    expect(mocks.commands).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('资源名称或地址'), { target: { value: 'bridge' } })
    fireEvent.click(screen.getByRole('combobox', { name: '资源类型' }))
    fireEvent.click(screen.getByRole('option', { name: '项目' }))
    await screen.findByText(/多个资源匹配/)
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]!.body))).toEqual({ query: 'bridge', kind: 'context', project: true, limit: 40 })
    expect(screen.getByText(/核对设备上的目录授权/)).toBeTruthy()
    expect(screen.getByText('离线')).toBeTruthy()
    expect(screen.getByText('疑似失联')).toBeTruthy()
    expect(screen.getAllByText('context://bridge')).toHaveLength(3)
    for (const id of ['mac', 'nas', 'dev']) {
      const uri = `device://${id}/projects/bridge`
      await act(() => fireEvent.click(screen.getByRole('button', { name: '复制项目地址 ' + uri })))
      expect(writeText).toHaveBeenLastCalledWith(uri)
    }
    expect(screen.getAllByRole('button', { name: '关联到当前工作区' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: '另开 Pi' })).toHaveLength(1)
    expect(screen.queryByText(/tb workspace bind|tb project open/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '另开 Pi' }))
    expect(screen.getByRole('link', { name: '查看节点 device/nas/projects/bridge' }).getAttribute('href')).toBe('/nodes/device/nas/projects/bridge?tab=invoke')
    await act(() => fireEvent.click(screen.getByRole('button', { name: '复制项目命令 device/mac/projects/bridge' })))
    expect(writeText).toHaveBeenCalledWith('tb project open device://mac/projects/bridge --base-url \'https://tb.example\'')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('copies the selected physical workspace binding and one-time host commands without running anything', async () => {
    const next = { ...profile, baseUrl: 'https://tb.tailnet.example:8443/' }
    const other: ResourceHit = { ...project, deviceId: 'linux', path: 'device/linux/projects/bridge' }
    fetcher.mockResolvedValueOnce(response([other, project], 'ambiguous'))
    render(page(route, { ...session, active: next, conn: next }))
    const actions = within(await screen.findByRole('group', { name: '项目操作 device://mac/projects/bridge' }))
    const show = actions.getByRole('button', { name: '关联到当前工作区' })
    fireEvent.click(show)
    expect(show.getAttribute('aria-expanded')).toBe('true')
    expect(actions.getByText(/供已有 Codex \/ Pi 使用.*tb login.*工作目录/)).toBeTruthy()
    expect(actions.getByText(/访问项目仍需设备授权/)).toBeTruthy()
    const binding = 'tb workspace bind device://mac/projects/bridge --base-url \'https://tb.tailnet.example:8443\''
    expect(actions.getByText(binding)).toBeTruthy()
    expect(screen.queryByText(/tb workspace bind device:\/\/linux/)).toBeNull()
    expect(screen.queryByText(/mcp add/)).toBeNull()
    expect(writeText).not.toHaveBeenCalled()
    await act(() => fireEvent.click(actions.getByRole('button', { name: '复制关联命令 device/mac/projects/bridge' })))
    expect(writeText).toHaveBeenLastCalledWith(binding)
    fireEvent.click(actions.getByRole('button', { name: '首次配置 Codex / Pi' }))
    await act(() => fireEvent.click(actions.getByRole('button', { name: '复制 Codex 配置命令' })))
    expect(writeText).toHaveBeenLastCalledWith('codex mcp add tb_workspace -- tb workspace mcp')
    await act(() => fireEvent.click(actions.getByRole('button', { name: '复制 Pi 配置命令' })))
    expect(writeText).toHaveBeenLastCalledWith('pi mcp add tb_workspace --exposure direct -- tb workspace mcp')
    fireEvent.click(actions.getByRole('button', { name: '另开 Pi' }))
    expect(show.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(/tb workspace bind|mcp add/)).toBeNull()
    expect(actions.getByText(/tb project open device:\/\/mac/)).toBeTruthy()
    expect(document.body.textContent).not.toContain(profile.sk)
    expect(screen.getByTestId('location').textContent).toBe(route)
    expect(storageWrite).not.toHaveBeenCalled()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('does not treat a file selector, mismatched registration or unknown presence as an online project', async () => {
    const selected = 'context://bridge/src/App.tsx'
    fetcher.mockResolvedValueOnce(response([
      { ...project, uri: selected, selector: 'src/App.tsx' },
      { ...project, path: 'device/other/projects/bridge' },
      { ...project, path: 'device/mac/projects/mismatch' },
      { ...project, path: 'device/dev/projects/bridge', deviceId: 'dev', presence: undefined },
      { ...project, path: 'device/fake/projects/bridge', deviceId: 'fake', project: false },
    ]))
    render(page())
    await screen.findByText(selected)
    expect(screen.queryByRole('group', { name: /项目操作/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /复制项目地址 device:\/\/mac/ })).toBeNull()
    await act(() => fireEvent.click(screen.getByRole('button', { name: '复制地址 ' + selected })))
    expect(writeText).toHaveBeenCalledWith(selected)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each(['http://tb.example', 'https://tb.example/prefix', 'https://tb\'.example'])('hides host commands at an unsafe project origin %s', async (baseUrl) => {
    const next = { ...profile, baseUrl }
    fetcher.mockResolvedValueOnce(response([project]))
    render(page(route, { ...session, active: next, conn: next }))
    await screen.findByText('device://mac/projects/bridge')
    expect(screen.queryByRole('button', { name: '关联到当前工作区' })).toBeNull()
    expect(screen.queryByRole('button', { name: '另开 Pi' })).toBeNull()
    expect(writeText).not.toHaveBeenCalled()
  })

  it('displays incomplete coverage even with zero items and safely copies an agent recipient ID', async () => {
    fetcher.mockResolvedValueOnce(response([], 'partial')).mockResolvedValueOnce(response([agent], 'partial'))
    render(page())
    await screen.findByText('本次未返回可见资源')
    expect(screen.queryByText('没有可见的匹配资源')).toBeNull()
    search('agent://reviewer')
    await screen.findByText(agentId)
    expect(screen.getByText(/结果不完整/)).toBeTruthy()
    await act(() => fireEvent.click(screen.getByRole('button', { name: '复制地址 agent://reviewer' })))
    expect(writeText).toHaveBeenCalledWith('agent://reviewer')
    await act(() => fireEvent.click(screen.getByRole('button', { name: '复制接收方 ID ' + agentId })))
    expect(writeText).toHaveBeenCalledWith(agentId)
    expect(screen.queryByRole('link', { name: /查看节点/ })).toBeNull()
    expect(screen.getByTestId('location').textContent).toBe(route)
    expect(storageWrite).not.toHaveBeenCalled()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('uses only the returned owner for detail navigation and never runs a selector', async () => {
    const tool: ResourceHit = { kind: 'tool', name: 'git', path: 'team/git', uri: 'tool://git/diff', selector: 'diff' }
    const skill: ResourceHit = { kind: 'skill', name: 'team', path: 'skills/team', uri: 'skill://team/Review', selector: 'Review' }
    const device: ResourceHit = { kind: 'device', name: 'mac', path: 'device/mac', uri: 'device://mac' }
    fetcher.mockResolvedValueOnce(response([tool, skill, device]))
    render(page())
    await screen.findByText(/具体命令或条目是否存在仍需确认/)
    expect(screen.getByRole('link', { name: '查看节点 team/git' }).getAttribute('href')).toBe('/nodes/team/git?tab=invoke')
    expect(screen.getByText('skill://team/Review')).toBeTruthy()
    expect(screen.getByText('device://mac')).toBeTruthy()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('does not echo upstream errors or offer a command built from a malformed path', async () => {
    fetcher.mockResolvedValueOnce(Response.json({ code: 'unavailable', message: 'private backend URL', retryable: true }, { status: 503 }))
      .mockResolvedValueOnce(response([{ ...project, path: 'device/mac/projects/bridge;pwd' }]))
    render(page())
    const retry = await screen.findByRole('button', { name: '重试' })
    expect(screen.queryByText('private backend URL')).toBeNull()
    fireEvent.click(retry)
    await screen.findByText('context://bridge')
    expect(screen.queryByRole('group', { name: /项目操作/ })).toBeNull()
    search('context://person:secret@host')
    await screen.findByText('请检查资源地址与所选类型')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('location').textContent).toBe(route)
  })

  it('clears query and results on session change and discards late responses', async () => {
    const late = Promise.withResolvers<Response>()
    fetcher.mockResolvedValueOnce(response([agent])).mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(response([], 'not_found'))
    const view = render(page())
    await screen.findByText(agentId)
    search('reviewer')
    await screen.findByText('正在查找资源…')
    const signal = fetcher.mock.calls[1]![1]?.signal
    const next = { ...profile, id: 'b', sk: 'tbk_other' }
    view.rerender(page(route, { ...session, revision: 2, active: next, conn: next }))
    await screen.findByText('没有可见的匹配资源')
    expect(signal?.aborted).toBe(true)
    await act(async () => late.resolve(response([agent])))
    expect(screen.queryByText(agentId)).toBeNull()
    expect((screen.getByLabelText('资源名称或地址') as HTMLInputElement).value).toBe('')
    expect(JSON.parse(String(fetcher.mock.calls[2]![1]?.body))).toEqual({ limit: 40 })
    expect(new Headers(fetcher.mock.calls[2]![1]?.headers).get('Authorization')).toBe('Bearer tbk_other')
  })
})
