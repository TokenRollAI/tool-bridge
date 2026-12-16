import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { SessionContext, type SessionState } from '@/lib/session-context'
import { LoginPage } from '@/pages/LoginPage'

const api = vi.hoisted(() => ({ status: vi.fn(), validate: vi.fn() }))
vi.mock('@tool-bridge/sdk/client', () => ({ createSetupClient: () => ({ status: api.status }) }))
vi.mock('@/lib/api', () => ({ validateConnection: api.validate }))

function mount(profiles: SessionState['profiles'] = []) {
  const session: SessionState = {
    active: null, revision: 1, profiles, conn: null,
    login: vi.fn(), logout: vi.fn(), removeProfile: vi.fn(), switchTo: vi.fn(),
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionContext.Provider value={session}>
        <MemoryRouter><LoginPage /></MemoryRouter>
      </SessionContext.Provider>
    </QueryClientProvider>,
  )
  return session
}

const enter = () => screen.getByRole('button', { name: '进入工作台' }) as HTMLButtonElement
const secret = () => screen.getByLabelText('访问密钥（Secret Key）') as HTMLInputElement

describe('工作台登录', () => {
  beforeEach(() => {
    api.status.mockResolvedValue({ state: 'ready' })
    api.validate.mockResolvedValue(undefined)
  })
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('同源只填密钥即可登录，默认掩码且空白不可提交', async () => {
    const session = mount()
    expect(secret().type).toBe('password')
    fireEvent.change(secret(), { target: { value: '  ' } })
    expect(enter().disabled).toBe(true)
    fireEvent.change(secret(), { target: { value: ' sample ' } })
    fireEvent.click(enter())
    await waitFor(() => expect(session.login).toHaveBeenCalledWith({ name: 'default', baseUrl: '', sk: 'sample' }))
    expect(api.validate).toHaveBeenCalledWith({ baseUrl: '', sk: 'sample' })
  })

  it('切换网关后必须指定地址，验证失败不保存，切回后不残留远程地址', async () => {
    api.validate.mockRejectedValueOnce({ status: 401 })
    const session = mount()
    fireEvent.change(secret(), { target: { value: 'sample' } })
    fireEvent.click(screen.getByRole('button', { name: '切换网关' }))
    expect(enter().disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('其他网关地址'), { target: { value: 'https://gateway.test/' } })
    fireEvent.click(enter())
    expect(await screen.findByText(/Secret Key 无法识别/)).toBeTruthy()
    expect(session.login).not.toHaveBeenCalled()
    expect(api.validate).toHaveBeenCalledWith({ baseUrl: 'https://gateway.test', sk: 'sample' })
    fireEvent.click(screen.getByRole('button', { name: '切回当前网关' }))
    fireEvent.click(enter())
    await waitFor(() => expect(api.validate).toHaveBeenLastCalledWith({ baseUrl: '', sk: 'sample' }))
  })

  it('恢复档案不回显密钥，删除前告知本机影响并允许取消', async () => {
    const session = mount([{ id: 'x', name: 'default', baseUrl: '', sk: 'stored-key' }])
    expect(document.body.textContent).not.toContain('stored-key')
    expect(secret().value).toBe('')
    expect(screen.getByText(/更新同名档案/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '删除档案 default' }))
    expect(await screen.findByText(/收藏和调用历史/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(session.removeProfile).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /^default/ }))
    expect(session.switchTo).toHaveBeenCalledWith('default')
  })

  it('实例恢复入口仍能直达安装页', async () => {
    api.status.mockResolvedValueOnce({ state: 'recovery' })
    mount()
    expect((await screen.findByRole('link', { name: '查看恢复说明' })).getAttribute('href')).toBe('/setup')
  })
})
