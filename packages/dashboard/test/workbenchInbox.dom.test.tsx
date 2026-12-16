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
    expect(list).toHaveBeenLastCalledWith({ box: 'inbox', limit: 100, cursor: 'inbox-page' })
  })

  it.each([['A'], ['B']])('首个游标 A，下一页返回 %s 时识别循环，单箱从头恢复', async (next) => {
    const old = task('pending', '循环前的委托')
    const fresh = task('pending', '恢复后的委托')
    list.mockImplementation(({ box, cursor }) => {
      if (box === 'sent') return Response.json({ items: [] })
      if (!cursor) return Response.json({ items: [old], cursor: 'A' })
      return Response.json({ items: [], cursor: cursor === 'A' ? next : 'A' })
    })
    render(page())
    await screen.findByText(old.instruction)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '委托' } })
    const more = screen.getByRole('button', { name: '继续查找更早的委托' })
    fireEvent.click(more)
    if (next === 'B') {
      await waitFor(() => expect(cache.isFetching()).toBe(0))
      await waitFor(() => expect(more.hasAttribute('disabled')).toBe(false))
      fireEvent.click(more)
    }
    await screen.findByText(/收件箱分页游标重复/)
    expect(screen.getByText(/尚未搜完/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /继续查找|加载更早/ })).toBeNull()
    expect(screen.getByText(old.instruction)).toBeTruthy()
    expect(list.mock.calls.filter(([p]) => p.cursor).map(([p]) => p.cursor)).toEqual(next === 'B' ? ['A', 'B'] : ['A'])
    list.mockClear().mockImplementation(() => Response.json({ items: [fresh] }))
    fireEvent.click(screen.getByRole('button', { name: '从头加载收件箱' }))
    await screen.findByText(fresh.instruction)
    expect(list).toHaveBeenCalledTimes(1)
    expect(list).toHaveBeenCalledWith({ box: 'inbox', limit: 25 })
    expect(screen.queryByText(old.instruction)).toBeNull()
    expect(screen.getByText(/已搜索全部/)).toBeTruthy()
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
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '工作' } })
    expect(screen.getByText(/已搜索全部/)).toBeTruthy()
    let fail!: () => void
    const pending = new Promise<Response>((_, reject) => {
      fail = () => reject(new Error('offline'))
    })
    list.mockImplementation(({ box }) => box === 'inbox' ? pending : Response.json({ items: [] }))
    fireEvent.click(screen.getByRole('button', { name: '刷新委托' }))
    await screen.findByText(/正在刷新收件箱/)
    expect(screen.queryByText(/已搜索全部/)).toBeNull()
    expect(screen.getByText(old.instruction)).toBeTruthy()
    fail()
    await screen.findByText(/收件箱刷新失败，保留上次结果/)
    expect(screen.getByText(old.instruction)).toBeTruthy()
    list.mockImplementation(() => Response.json({ items: [] }))
    const other = { ...profile, sk: 'another-test-key' }
    view.rerender(page({ ...account, active: other, conn: other, revision: 2 }))
    expect(screen.queryByText(old.instruction)).toBeNull()
    await screen.findByText('tb workspace init manager')
    expect(JSON.stringify(cache.getQueryCache().getAll().map(q => q.queryKey))).not.toContain(other.sk)
  })

  it('后台重取空列表时，等两箱都确认后才显示管理者起点', async () => {
    render(page())
    await screen.findByText('tb workspace init manager')
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
      finish = resolve
    })
    list.mockImplementation(({ box }) => box === 'sent' ? pending : Response.json({ items: [] }))
    act(() => {
      void cache.invalidateQueries({ predicate: query => query.queryKey.includes('workbench') })
    })
    await screen.findByText(/正在刷新发件箱/)
    expect(screen.queryByText('tb workspace init manager')).toBeNull()
    finish(Response.json({ code: 'unavailable', message: 'offline', retryable: false }, { status: 503 }))
    await screen.findByText(/发件箱刷新失败，保留上次结果/)
    expect(screen.queryByText('tb workspace init manager')).toBeNull()
    list.mockImplementation(() => Response.json({ items: [] }))
    fireEvent.click(screen.getByRole('button', { name: '重试发件箱' }))
    await screen.findByText('tb workspace init manager')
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
    fireEvent.change(screen.getByRole('textbox', { name: '搜索委托' }), { target: { value: '交接 REVIEWER' } })
    expect(cache.getQueryCache().findAll({ predicate: q => q.queryKey.includes('workbench-position') })).toHaveLength(0)
    expect(screen.queryByText('交接验收')).toBeNull()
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
    expect(screen.getByDisplayValue('交接 REVIEWER')).toBeTruthy()
    expect(router.state.location.search).toBe('')
    expect(localStorage.setItem).not.toHaveBeenCalled()
  })

  it.each(['token=example', 'custom-key'])('点开详情时不保存敏感搜索词 %s，返回仍定位原行', async (search) => {
    const conn = { ...profile, sk: 'custom-key' }
    detail = task('pending', '测试 ' + search)
    list.mockImplementation(({ box }) => Response.json({ items: box === 'inbox' ? [detail] : [] }))
    render(page({ ...account, active: conn, conn }))
    await screen.findByText(detail.instruction)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: search } })
    fireEvent.click(screen.getByRole('link', { name: /测试/ }))
    await screen.findByRole('dialog')
    const saved = cache.getQueryCache().find({ predicate: q => q.queryKey.includes('workbench-position') })
    expect(saved?.state.data).toMatchObject({ id: detail.id, search: '' })
    await act(() => router.navigate(-1))
    expect(screen.queryByDisplayValue(search)).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('link', { name: /测试/ }))
  })

  it.each([401, 403])('%i 清除历史位置、核对和当前输入，断网重试不恢复', async (status) => {
    detail = task('needs_review', '私有委托')
    const allowed = task('pending', '仍可查看')
    list.mockImplementation(({ box }) => Response.json({ items: box === 'sent' ? [detail] : [allowed] }))
    render(page())
    await screen.findByText(detail.instruction)
    fireEvent.click(screen.getByRole('button', { name: '标为已核对' }))
    await waitFor(() => expect(screen.queryByText('私有委托')).toBeNull())
    fireEvent.click(screen.getByRole('tab', { name: /已核对/ }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '私有' } })
    fireEvent.click(screen.getByRole('link', { name: /私有委托/ }))
    await screen.findByRole('dialog')
    await act(() => router.navigate(-1))
    await screen.findByDisplayValue('私有')
    await waitFor(() => expect(screen.getByRole('button', { name: '刷新委托' }).hasAttribute('disabled')).toBe(false))
    const saved = cache.getQueryCache().find({ predicate: q => q.queryKey.includes('workbench-position') })!
    cache.setQueryData([...saved.queryKey.slice(0, -1), 'earlier'], saved.state.data)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '临时原文' } })
    expect(cache.getQueryData(saved.queryKey)).toBeUndefined()
    list.mockImplementation(({ box }) => box === 'sent'
      ? Response.json({ code: 'permission_denied', message: 'private', retryable: false }, { status })
      : Response.json({ items: [allowed] }))
    fireEvent.click(screen.getByRole('button', { name: '刷新委托' }))
    await screen.findByText(status === 401 ? /请使用有效的访问密钥/ : /当前身份没有权限/)
    expect(cache.getQueryCache().findAll({ predicate: q => q.queryKey.includes('workbench-position') })).toHaveLength(0)
    expect(cache.getQueryCache().find({ predicate: q => q.queryKey.includes('workbench-reviews') })?.state.data).toEqual([])
    expect(screen.queryByDisplayValue('临时原文')).toBeNull()
    expect(!!screen.queryByText(allowed.instruction)).toBe(status === 403)
    list.mockImplementation(() => {
      throw new Error('offline')
    })
    fireEvent.click(screen.getByRole('button', { name: status === 401 ? '重试收发箱' : '重试发件箱' }))
    await screen.findByText(/发件箱读取失败/)
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('')
    expect(screen.getByRole('tab', { name: /待处理/ }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByText(detail.instruction)).toBeNull()
    expect(!!screen.queryByText(allowed.instruction)).toBe(status === 403)
  })

  it('搜索只查已加载的摘要，按一次并行翻两箱各一页，保留未搜完和单箱重试', async () => {
    const first = Array.from({ length: 25 }, (_, i) => task('pending', '新委托' + i))
    const target = task('declined', '更早的拒绝')
    let resolveSent!: (value: Response) => void
    const sentPage = new Promise<Response>((resolve) => {
      resolveSent = resolve
    })
    let fail = true
    list.mockImplementation(({ box, cursor }) => {
      if (!cursor) return Response.json({ items: first, cursor: box + '-next' })
      if (box === 'sent') return sentPage
      if (fail) throw new Error('offline')
      return Response.json({ items: [target] })
    })
    render(page())
    await screen.findByText(/仅统计已加载的 25 项/)
    const input = screen.getByRole('textbox', { name: '搜索委托' })
    fireEvent.change(input, { target: { value: target.id.slice(0, 12).toUpperCase() } })
    expect(screen.getByText(/尚未搜完/)).toBeTruthy()
    expect(screen.queryByRole('listitem')).toBeNull()
    expect(list).toHaveBeenCalledTimes(2)
    expect(list).toHaveBeenCalledWith({ box: 'sent', limit: 25 })
    expect(list).toHaveBeenCalledWith({ box: 'inbox', limit: 25 })
    fireEvent.click(screen.getByRole('button', { name: '继续查找更早的委托' }))
    const retry = await screen.findByRole('button', { name: '重试收件箱' })
    expect(list).toHaveBeenCalledTimes(4)
    expect(list).toHaveBeenCalledWith({ box: 'sent', limit: 100, cursor: 'sent-next' })
    expect(list).toHaveBeenCalledWith({ box: 'inbox', limit: 100, cursor: 'inbox-next' })
    resolveSent(Response.json({ items: [target], cursor: 'sent-third' }))
    await screen.findByText(target.instruction)
    fail = false
    fireEvent.click(retry)
    await waitFor(() => expect(screen.queryByRole('button', { name: '重试收件箱' })).toBeNull())
    expect(list).toHaveBeenCalledTimes(5)
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByText(/仅搜索已加载的 26 项，待处理匹配 1 项，尚未搜完/)).toBeTruthy()
    fireEvent.change(input, { target: { value: '报告正文' } })
    expect(screen.queryByRole('listitem')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '清空委托搜索' }))
    expect(document.activeElement).toBe(input)
    expect(screen.getAllByRole('listitem')).toHaveLength(26)
  })

  it('仅可核对待核查和发出的拒绝、失效，全部保留原状态并可逐项恢复', async () => {
    const inbox = [task('needs_review', '收到待核查'), task('declined', '收到已拒绝'), task('expired', '收到已失效'), task('pending', '待领取的委托'), task('claimed', '已领取的委托')]
    const sent = [task('declined', '发出已拒绝'), task('expired', '发出已失效'), task('pending', '等待领取的委托')]
    list.mockImplementation(({ box }) => Response.json({ items: box === 'sent' ? sent : inbox }))
    render(page())
    await screen.findByText('收到待核查')
    expect(screen.getByText(/本窗口.*不改变委托状态/)).toBeTruthy()
    for (const name of ['收到待核查', '发出已拒绝', '发出已失效']) {
      const row = screen.getByText(name).closest('li')!
      fireEvent.click(within(row).getByRole('button', { name: '标为已核对' }))
      await waitFor(() => expect(screen.queryByText(name)).toBeNull())
    }
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByText('待领取的委托')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /全部/ }))
    expect(screen.getAllByRole('listitem')).toHaveLength(8)
    expect(screen.queryByRole('button', { name: '标为已核对' })).toBeNull()
    expect(screen.getAllByRole('button', { name: '恢复待处理' })).toHaveLength(3)
    fireEvent.click(screen.getByRole('tab', { name: /已核对/ }))
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText('已失效')).toBeTruthy()
    expect(screen.getByText('待核查')).toBeTruthy()
    const row = screen.getByText('已拒绝').closest('li')!
    fireEvent.click(within(row).getByRole('button', { name: '恢复待处理' }))
    await waitFor(() => expect(screen.queryByText('发出已拒绝')).toBeNull())
    fireEvent.click(screen.getByRole('tab', { name: /待处理/ }))
    expect(screen.getByText('发出已拒绝')).toBeTruthy()
    expect(list).toHaveBeenCalledTimes(2)
    expect(localStorage.setItem).not.toHaveBeenCalled()
  })

  it('保留相同快照的核对，状态或更新时间变化后重新提示，切换身份清空筛选和核对', async () => {
    let row = task('needs_review', '检查数据')
    list.mockImplementation(({ box }) => Response.json({ items: box === 'sent' ? [row] : [] }))
    const ui = render(page())
    await screen.findByText(row.instruction)
    async function check() {
      fireEvent.click(screen.getByRole('button', { name: '标为已核对' }))
      await waitFor(() => expect(screen.queryByText(row.instruction)).toBeNull())
    }
    await check()
    fireEvent.click(screen.getByRole('button', { name: '刷新委托' }))
    await waitFor(() => expect(cache.isFetching()).toBe(0))
    expect(screen.queryByText(row.instruction)).toBeNull()
    row = { ...row, updatedAt: new Date(Date.parse(row.updatedAt) + 1000).toISOString() }
    fireEvent.click(screen.getByRole('button', { name: '刷新委托' }))
    await screen.findByText(row.instruction)
    await check()
    row = { ...row, state: 'declined', report: '拒绝原因' }
    fireEvent.click(screen.getByRole('button', { name: '刷新委托' }))
    await screen.findByText('已拒绝')
    await check()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '私有筛选词' } })
    ui.rerender(page({ ...account, revision: 2 }))
    await screen.findByText(row.instruction)
    expect(screen.queryByDisplayValue('私有筛选词')).toBeNull()
    expect(screen.getByRole('button', { name: '标为已核对' })).toBeTruthy()
  })

  it('只在发件箱看到的待领取委托，收件箱未读完时保留归属判断', async () => {
    const mine = task('pending', '自己也可以接手')
    list.mockImplementation(({ box, cursor }) => box === 'sent' || cursor
      ? Response.json({ items: [mine] })
      : Response.json({ items: [], cursor: 'next' }))
    render(page())
    const load = await screen.findByRole('button', { name: '继续核对收发箱' })
    expect(screen.queryByText('等待对方领取')).toBeNull()
    expect(screen.getByRole('tab', { name: /^进行中\s*0$/ })).toBeTruthy()
    fireEvent.click(load)
    await screen.findByText('核对要求后领取')
    expect(screen.getByRole('tab', { name: /^待处理\s*1$/ })).toBeTruthy()
    expect(screen.queryByText(/暂时无法确定/)).toBeNull()
  })

  it('身份失效后两箱旧页不可见，后续断网也不会恢复缓存', async () => {
    const old = task('pending', '之前读取的内容')
    list.mockImplementation(() => Response.json({ items: [old], cursor: 'next' }))
    render(page())
    await screen.findByText(old.instruction)
    let late!: (value: Response) => void
    const pending = new Promise<Response>((resolve) => {
      late = resolve
    })
    list.mockImplementation(({ box }) => box === 'sent'
      ? Response.json({ code: 'permission_denied', message: 'expired', retryable: false }, { status: 401 })
      : pending)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '之前' } })
    fireEvent.click(screen.getByRole('button', { name: '继续查找更早的委托' }))
    await screen.findByText(/请使用有效的访问密钥/)
    late(Response.json({ items: [old] }))
    expect(screen.queryByText(old.instruction)).toBeNull()
    list.mockImplementation(() => {
      throw new Error('offline')
    })
    fireEvent.click(screen.getByRole('button', { name: '刷新委托' }))
    await screen.findByText(/发件箱读取失败/)
    expect(screen.queryByText(old.instruction)).toBeNull()
    expect(screen.queryByText('tb workspace init manager')).toBeNull()
    expect(screen.queryByText(/保留上次结果/)).toBeNull()
  })
})
