import type { AgentTask } from '@tool-bridge/sdk/client'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { AgentWindowProvider } from '@/components/collaboration/AgentWindow'
import { SessionContext, type SessionState } from '@/lib/session-context'
import { CollaborationPage } from '@/pages/CollaborationPage'
import { WorkspacePage } from '@/pages/WorkspacePage'

vi.mock('@/lib/queries', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/queries')>(),
  useRegistryList: () => ({ data: { items: [] } }),
  useHistory: () => [],
}))

const profile = { id: 'first', name: 'work', baseUrl: 'https://gateway.test', sk: 'tbk_test' }
const account: SessionState = {
  active: profile, conn: profile, revision: 1, profiles: [],
  login: vi.fn(), logout: vi.fn(), removeProfile: vi.fn(), switchTo: vi.fn(),
}
function task(state: AgentTask['state'], instruction: string): AgentTask {
  const now = new Date().toISOString()
  return {
    id: crypto.randomUUID(), requestId: crypto.randomUUID(), senderId: crypto.randomUUID(),
    recipientId: crypto.randomUUID(), createdAt: now, updatedAt: now, to: 'agent://reviewer',
    expiresAt: new Date(Date.now() + 3600000).toISOString(), instruction, state,
    ...(['claimed', 'needs_review', 'declined', 'completed'].includes(state) && { claimantId: crypto.randomUUID() }),
    ...(['declined', 'completed'].includes(state) && { report: '报告正文' }),
  }
}

let cache: QueryClient
let router: ReturnType<typeof createMemoryRouter>
const list = vi.fn<(input: { box: 'inbox' | 'sent', cursor?: string }) => Response | Promise<Response>>()
let detail: AgentTask | undefined

function page(session = account) {
  return (
    <QueryClientProvider client={cache}>
      <SessionContext.Provider value={session}>
        <AgentWindowProvider><RouterProvider router={router} /></AgentWindowProvider>
      </SessionContext.Provider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  cache = new QueryClient()
  router = createMemoryRouter([
    { path: '/', element: <WorkspacePage /> },
    { path: '/collaboration', element: <CollaborationPage /> },
  ])
  detail = undefined
  list.mockReset().mockImplementation(() => Response.json({ items: [] }))
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() })
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const input = JSON.parse(String(options.body))
    if (url === profile.baseUrl + '/~tasks/list') return list(input)
    if (url === profile.baseUrl + '/~tasks/get' && detail?.id === input.id) return Response.json(detail)
    throw new Error('unexpected request')
  })
})

afterEach(() => {
  cleanup()
  router.dispose()
  cache.clear()
  vi.unstubAllGlobals()
})

describe('工作台的近期委托', () => {
  it('同时读收发箱，合并相同任务，并按本人下一步选择交接方向', async () => {
    const duplicate = task('pending', '收到的评审')
    const review = task('needs_review', '核查部署')
    const declined = task('declined', '核对拒绝原因')
    const expired = task('expired', '旧授权')
    const sent = [duplicate, declined, expired, review, task('pending', '等对方领取'), task('completed', '检查交付')]
    const inbox = [duplicate, declined, task('expired', '我收到的旧委托'), task('claimed', '编写报告')]
    list.mockImplementation(({ box }) => Response.json({ items: box === 'sent' ? sent : inbox }))
    render(page())
    await screen.findByText('收到的评审')
    const panel = within(screen.getByRole('tabpanel'))
    const links = panel.getAllByRole('link')
    expect(links).toHaveLength(4)
    expect(links[0]?.textContent).toContain('先核实已做的工作')
    expect(links[3]?.getAttribute('href')).toBe('/collaboration?box=inbox&task=' + duplicate.id)
    expect(panel.getByRole('link', { name: /核对拒绝原因/ }).getAttribute('href')).toBe('/collaboration?box=sent&task=' + declined.id)
    expect(screen.queryByText('我收到的旧委托')).toBeNull()
    fireEvent.keyDown(screen.getByRole('tab', { name: /待处理/ }), { key: 'ArrowRight' })
    expect(screen.getByText('等对方领取')).toBeTruthy()
    expect(screen.getByText('编写报告')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /已交付/ }))
    expect(screen.getByText('检查交付')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /全部/ }))
    expect(screen.getAllByRole('listitem')).toHaveLength(8)
    expect(JSON.stringify(cache.getQueryCache().getAll().map(q => q.state.data))).not.toContain('报告正文')
  })

  it('收发两次读取跨过会话失效时，即使更新时间相同也不再引导领取或交付', async () => {
    const before = [task('pending', '已过期'), task('claimed', '要复核')]
    const after = before.map(row => ({ ...row, state: row.state === 'pending' ? 'expired' : 'needs_review' }))
    list.mockImplementation(({ box }) => Response.json({ items: box === 'sent' ? before : after }))
    render(page())
    await screen.findByText('待核查')
    expect(screen.getByText('已失效')).toBeTruthy()
    expect(screen.queryByText('核对要求后领取')).toBeNull()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
  })

  it('分别保留两个游标，翻页失败只重试对应页，保留已加载项', async () => {
    const first = task('pending', '新的工作')
    const second = task('pending', '更早的工作')
    let fail = true
    list.mockImplementation(({ box, cursor }) => {
      if (box === 'sent') return Response.json({ items: [], cursor: 'sent-page' })
      if (!cursor) return Response.json({ items: [first], cursor: 'inbox-page' })
      if (fail) throw new Error('offline')
      return Response.json({ items: [first, second] })
    })
    render(page())
    await screen.findByText(/发件箱、收件箱还有更早/)
    fireEvent.click(screen.getByRole('button', { name: /加载更早的收件箱/ }))
    const retry = await screen.findByRole('button', { name: '重试收件箱' })
    expect(screen.getByText('新的工作')).toBeTruthy()
    fail = false
    fireEvent.click(retry)
    await screen.findByText('更早的工作')
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByText(/发件箱还有更早/)).toBeTruthy()
    expect(list.mock.calls.filter(([p]) => p.box === 'sent')).toHaveLength(1)
    expect(list).toHaveBeenLastCalledWith({ box: 'inbox', limit: 25, cursor: 'inbox-page' })
  })

  it('只在两边确认空时显示管理者起点，保留一行常用入口', async () => {
    list.mockImplementation(({ box }) => {
      if (box === 'sent') throw new Error('offline')
      return Response.json({ items: [] })
    })
    render(page())
    const retry = await screen.findByRole('button', { name: '重试发件箱' })
    expect(screen.queryByText('tb workspace init manager')).toBeNull()
    list.mockImplementation(() => Response.json({ items: [] }))
    fireEvent.click(retry)
    await screen.findByText('tb workspace init manager')
    expect(screen.getByRole('link', { name: '打开工作空间' }).getAttribute('href')).toBe('/workspace')
    expect(screen.getByRole('link', { name: '发起委托' }).getAttribute('href')).toBe('/collaboration?new=1')
    expect(screen.getByRole('link', { name: 'Agent 目录' }).getAttribute('href')).toBe('/collaboration?box=agents')
    const shortcuts = within(screen.getByRole('region', { name: '常用入口' }))
    expect(shortcuts.getAllByRole('link').map(a => a.getAttribute('href'))).toEqual(['/workspace', '/tools', '/manage/devices'])
    expect(shortcuts.getByRole('button', { name: '添加工具' })).toBeTruthy()
    expect(screen.queryByRole('tablist')).toBeNull()
  })

  it('刷新失败时仍可打开旧列表，切换凭据后不显示旧身份结果', async () => {
    const old = task('pending', '原账号的工作')
    list.mockImplementation(({ box }) => Response.json({ items: box === 'inbox' ? [old] : [] }))
    const view = render(page())
    await screen.findByText(old.instruction)
    list.mockImplementation(() => {
      throw new Error('offline')
    })
    fireEvent.click(screen.getByRole('button', { name: '刷新委托' }))
    await screen.findByText(/收件箱刷新失败/)
    expect(screen.getByText(old.instruction)).toBeTruthy()
    list.mockImplementation(() => Response.json({ items: [] }))
    const other = { ...profile, sk: 'another-test-key' }
    view.rerender(page({ ...account, active: other, conn: other, revision: 2 }))
    expect(screen.queryByText(old.instruction)).toBeNull()
    await screen.findByText('tb workspace init manager')
    expect(JSON.stringify(cache.getQueryCache().getAll().map(q => q.queryKey))).not.toContain(other.sk)
  })

  it('网关拒绝访问时隐藏对应邮箱的缓存，不把未授权显示成空账号', async () => {
    const old = task('pending', '无权再看的工作')
    list.mockImplementation(({ box }) => Response.json({ items: box === 'inbox' ? [old] : [] }))
    render(page())
    await screen.findByText(old.instruction)
    list.mockImplementation(({ box }) => box === 'sent'
      ? Response.json({ items: [] })
      : Response.json({ code: 'permission_denied', message: 'private', retryable: false }, { status: 403 }))
    fireEvent.click(screen.getByRole('button', { name: '刷新委托' }))
    await screen.findByText(/当前身份没有权限/)
    expect(screen.queryByText(old.instruction)).toBeNull()
    expect(screen.queryByText('tb workspace init manager')).toBeNull()
  })

  it('打开已发出的委托详情，后退还原页签和行焦点', async () => {
    detail = task('completed', '交接验收')
    list.mockImplementation(({ box }) => Response.json({ items: box === 'sent' ? [detail] : [] }))
    render(page())
    await screen.findByText('交接验收')
    fireEvent.click(screen.getByRole('tab', { name: /已交付/ }))
    fireEvent.click(screen.getByRole('link', { name: /交接验收/ }))
    await screen.findByRole('dialog')
    expect(await screen.findByText('报告正文')).toBeTruthy()
    expect(router.state.location.search).toBe('?box=sent')
    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(screen.getByRole('tab', { name: /已交付/ }).getAttribute('aria-selected')).toBe('true'))
    expect(document.activeElement).toBe(screen.getByRole('link', { name: /交接验收/ }))
  })
})
