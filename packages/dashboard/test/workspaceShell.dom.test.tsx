import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { SessionContext, type SessionState } from '@/lib/session-context'
import { WorkspaceShell } from '@/canvas/WorkspaceShell'

const theme = vi.hoisted(() => vi.fn())
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'dark', setTheme: theme }) }))
vi.mock('@/lib/queries', () => ({
  useHealthz: () => ({ data: { healthy: true } }),
  useTree: () => ({}),
  useToolSearch: () => ({}),
  useInvalidate: () => vi.fn(),
}))
vi.mock('@/components/add-tool/AddToolWizard', () => ({ AddToolWizard: () => null }))

function Location() {
  return <p>{useLocation().pathname}</p>
}

function mount(path = '/') {
  const active = { id: 'a', name: '工作连接', baseUrl: '', sk: 'test' }
  const session: SessionState = {
    active, revision: 1, profiles: [active], conn: active,
    login: vi.fn(), logout: vi.fn(), removeProfile: vi.fn(), switchTo: vi.fn(),
  }
  render(
    <SessionContext.Provider value={session}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<WorkspaceShell />}>
            <Route element={<Location />} path="*" />
          </Route>
        </Routes>
      </MemoryRouter>
    </SessionContext.Provider>,
  )
  return session
}

describe('工作区导航', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() })
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('日常入口在前，资源搜索单独定位，管理默认收起', () => {
    mount('/search?q=abc')
    const daily = screen.getByRole('group', { name: '日常工作' })
    expect(within(daily).getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(['/', '/collaboration', '/workspace'])
    expect(screen.getByRole('link', { current: 'page' }).textContent).toBe('资源搜索')
    expect(screen.getByRole('button', { name: '接入与授权', expanded: false })).toBeTruthy()
    expect(screen.getByRole('button', { name: '实例管理', expanded: false })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '添加工具' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '切换主题' }))
    expect(theme).toHaveBeenCalledWith('light')
  })

  it.each([
    ['/nodes/a/b', '能力树'],
    ['/tools/a/b', '工具'],
    ['/manage/keys', '实例密钥'],
    ['/manage/sk', '访问密钥'],
  ])('直达 %s 时展开所属分组并唯一标记当前位置', (path, name) => {
    mount(path)
    expect(screen.getByRole('link', { current: 'page' }).textContent).toBe(name)
    expect(document.title).toBe(`${name} · Tool Bridge`)
  })

  it('侧栏折叠后仍能打开完整管理组', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }))
    fireEvent.click(screen.getByRole('button', { name: '实例管理' }))
    fireEvent.click(screen.getByRole('link', { name: '存储后端' }))
    expect(screen.getByText('/manage/storage')).toBeTruthy()
  })

  it('移动抽屉切换工作空间后关闭', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const sheet = await screen.findByRole('dialog', { name: 'Tool Bridge 导航' })
    fireEvent.click(within(sheet).getByRole('link', { name: '工作空间' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText('/workspace')).toBeTruthy()
  })

  it('关闭命令面板后将焦点交还入口', async () => {
    mount()
    const trigger = screen.getByRole('button', { name: '搜索工具、设备或操作' })
    fireEvent.click(trigger)
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /关闭/ }))
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('快捷键唤起面板，输入页面名称后回车跳转', async () => {
    mount()
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const input = await screen.findByRole('combobox')
    fireEvent.change(input, { target: { value: '工作空间' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('/workspace')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
