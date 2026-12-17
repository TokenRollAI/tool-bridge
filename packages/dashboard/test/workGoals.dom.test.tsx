import type { AgentTask, WorkChange, WorkItem, WorkSnapshot } from '@tool-bridge/sdk/client'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { AgentWindowProvider } from '@/components/collaboration/AgentWindow'
import { SessionContext, type SessionState } from '@/lib/session-context'
import { CollaborationPage } from '@/pages/CollaborationPage'
import { TaskInbox } from '@/components/workbench/TaskInbox'
import '@/components/workbench/WorkBoard'

const profile = { id: 'first', name: 'work', baseUrl: 'https://gateway.test', sk: 'tbk_test' }
const account: SessionState = {
  active: profile, conn: profile, revision: 1, profiles: [],
  login: vi.fn(), logout: vi.fn(), removeProfile: vi.fn(), switchTo: vi.fn(),
}
const now = new Date().toISOString()
function task(state: AgentTask['state'], instruction: string): AgentTask {
  return {
    id: crypto.randomUUID(), requestId: crypto.randomUUID(), senderId: crypto.randomUUID(),
    recipientId: crypto.randomUUID(), createdAt: now, updatedAt: now, to: 'agent://reviewer',
    expiresAt: new Date(Date.now() + 3600000).toISOString(), instruction, state,
    ...(['claimed', 'declined', 'completed'].includes(state) && { claimantId: crypto.randomUUID() }),
    ...(['declined', 'completed'].includes(state) && { report: '私有报告正文' }),
  }
}
const a = task('pending', '收集样本')
const b = task('claimed', '核对样本')
const c = task('completed', '提交结论')
const d = task('declined', '拒绝样本')
const sent = [a, b, c, d]
function item({ id, state, updatedAt, to }: AgentTask, options: Partial<WorkItem> = {}): WorkItem {
  return { id, state, updatedAt, to, decision: 'open', goal: '样本复核', ...options }
}

let cache: QueryClient
let snapshot: WorkSnapshot
const work = vi.fn<() => Response | Promise<Response>>()
const organize = vi.fn<(body: WorkChange) => Response | Promise<Response>>()
const write = vi.fn()
function page(revision = 1, collaboration = false) {
  return (
    <QueryClientProvider client={cache}>
      <SessionContext.Provider value={{ ...account, revision }}>
        <MemoryRouter initialEntries={['/collaboration?box=sent']}>
          <AgentWindowProvider>{collaboration ? <CollaborationPage /> : <TaskInbox />}</AgentWindowProvider>
        </MemoryRouter>
      </SessionContext.Provider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  cache = new QueryClient()
  snapshot = { revision: 7, observedAt: now, unavailable: 0, items: [] }
  write.mockClear()
  work.mockReset().mockImplementation(() => Response.json(snapshot))
  organize.mockReset().mockImplementation((change) => {
    if (change.action === 'clearUnavailable') {
      snapshot = { ...snapshot, unavailable: 0, revision: snapshot.revision + 1 }
      return Response.json(snapshot)
    }
    const items = change.action === 'track'
      ? sent.filter(task => change.ids.includes(task.id)).map(task => item(task, {
          goal: change.goal,
          followAt: change.followAt === undefined ? snapshot.items.find(previous => previous.id === task.id)?.followAt : change.followAt ?? undefined,
        }))
      : change.action === 'review'
        ? [item(sent.find(task => task.id === change.id)!, { decision: change.decision, decidedAt: change.decision === 'open' ? undefined : now })]
        : []
    snapshot = { ...snapshot, revision: snapshot.revision + 1, items }
    return Response.json(snapshot)
  })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: write })
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: write })
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const input = JSON.parse(String(options.body))
    switch (url.slice(profile.baseUrl.length)) {
      case '/~tasks/list': return Response.json({ items: input.box === 'sent' ? sent : [] })
      case '/~tasks/get': return Response.json(sent.find(row => row.id === input.id))
      case '/~tasks/work': return work()
      case '/~tasks/organize': return organize(input)
      default: throw new Error('unexpected request')
    }
  })
})
afterEach(() => {
  vi.useRealTimers()
  cleanup()
  cache.clear()
  vi.unstubAllGlobals()
})

async function click(name: string, role = 'button') {
  fireEvent.click(await screen.findByRole(role, { name }))
}
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}
function failure(status: number) {
  return Response.json({ code: status === 404 ? 'not_found' : 'permission_denied', message: '私有错误', retryable: false }, { status })
}

describe('按目标跟进', () => {
  it('核对报告时按需打开同版证据，切换登录后清除正文且不写入判断', async () => {
    snapshot.items = [item(c)]
    const input = { uri: 'context://notes/spec', path: 'team/notes', sourceId: 'a'.repeat(64), version: 'spec-v1' }
    const artifact = { ...input, uri: 'context://notes/result', sourceId: 'b'.repeat(64), version: 'result-v1' }
    const content = '同版证据原文'
    const original = globalThis.fetch
    const open = vi.fn(() => Response.json({ ...artifact, contentType: 'text/plain', content }))
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      if (url.endsWith('/~tasks/get')) return Response.json({ ...c, inputs: [input], artifacts: [artifact] })
      if (url.endsWith('/~workspace/materials/open')) {
        expect(JSON.parse(String(options.body))).toEqual(artifact)
        return open()
      }
      return original(url, options)
    })
    const view = render(page())
    await click('按目标跟进')
    await click('核对报告')
    await screen.findByText(c.report!)
    expect(screen.getByText(input.uri)).toBeDefined()
    expect(screen.getByText(/result-v1/)).toBeDefined()
    expect(open).not.toHaveBeenCalled()
    await click('打开此版本 ' + artifact.uri)
    await screen.findByText(content)
    expect(open).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(cache.getQueriesData({}))).not.toContain(content)
    view.rerender(page(2))
    expect(screen.queryByText(content)).toBeNull()
    expect(organize).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })

  it('默认首页不读目标，批量添加只提交明确填写的目标和本地时间', async () => {
    render(page())
    await screen.findByText(d.instruction)
    expect(work).not.toHaveBeenCalled()
    await click('按目标跟进')
    await click('从已发出添加跟进')
    for (const row of [a, b]) fireEvent.click(await screen.findByRole('checkbox', { name: new RegExp(row.instruction) }))
    fill('目标名称', 'tbk_private')
    expect(screen.getByRole('button', { name: '保存跟进（2）' }).hasAttribute('disabled')).toBe(true)
    fill('目标名称', '  验证发布  ')
    const local = '2027-04-09T14:30'
    fill('下次跟进（本地时间，可选）', local)
    await click('保存跟进（2）')
    await screen.findByText(/已保存到工作台/)
    expect(organize).toHaveBeenCalledExactlyOnceWith({
      action: 'track', ids: [a.id, b.id], goal: '验证发布', revision: 7, followAt: new Date(local).toISOString(),
    })
    expect(write).not.toHaveBeenCalled()
  })

  it.each(['2027-04-09T14:30', ''])('混选已交付时暂停提交，恢复选择仍保留时间意图「%s」', async (local) => {
    snapshot.items = [item(b, { followAt: now })]
    render(page())
    await click('按目标跟进')
    await click('从已发出添加跟进')
    fireEvent.click(await screen.findByRole('checkbox', { name: /核对样本/ }))
    fill('目标名称', '新归属')
    const label = '下次跟进（本地时间，可选）'
    if (local) fill(label, local)
    else await click('清除时间')
    const completed = screen.getByRole('checkbox', { name: /提交结论/ })
    fireEvent.click(completed)
    expect(screen.getByText(/请只选待领取或进行中的委托/).textContent).toContain(local ? '保留你填写' : '选择清除')
    expect(screen.getByRole('button', { name: '保存跟进（2）' }).hasAttribute('disabled')).toBe(true)
    fireEvent.submit(screen.getByLabelText('目标名称').closest('form')!)
    expect(organize).not.toHaveBeenCalled()
    fireEvent.click(completed)
    expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe(local)
    await click('保存跟进（1）')
    await screen.findByText(/已保存到工作台/)
    expect(organize).toHaveBeenCalledExactlyOnceWith({
      action: 'track', ids: [b.id], revision: 7, goal: '新归属', followAt: local ? new Date(local).toISOString() : null,
    })
  })

  it('取消时间设置后允许混选，保留原提醒且不发送 followAt', async () => {
    snapshot.items = [item(b, { followAt: now })]
    render(page())
    await click('按目标跟进')
    await click('从已发出添加跟进')
    fireEvent.click(await screen.findByRole('checkbox', { name: /核对样本/ }))
    fill('目标名称', '统一目标')
    await click('清除时间')
    fireEvent.click(screen.getByRole('checkbox', { name: /提交结论/ }))
    await click('取消时间设置')
    await click('保存跟进（2）')
    await screen.findByText(/已保存到工作台/)
    expect(organize).toHaveBeenCalledExactlyOnceWith({ action: 'track', ids: [b.id, c.id], revision: 7, goal: '统一目标' })
  })

  it('满额时二次确认清理，仅保留完整可见集合，忽略页面筛选', async () => {
    snapshot.items = [item(a, { goal: '待领取目标' }), item(c)]
    snapshot.unavailable = 98
    render(page())
    await click('按目标跟进')
    await click('从已发出添加跟进')
    fireEvent.click(await screen.findByRole('checkbox', { name: /核对样本/ }))
    fill('目标名称', '新任务')
    expect(screen.getByText(/其中有 98 项不可见/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '保存跟进（1）' }).hasAttribute('disabled')).toBe(true)
    await click('关闭')
    await click('只看待判断', 'checkbox')
    expect(screen.queryByText('待领取目标')).toBeNull()
    await click('清除不可见跟进')
    await screen.findByText(/移除 98 条不可见的个人跟进.*权限恢复.*不会恢复.*原委托和报告仍保留/)
    await click('取消')
    expect(organize).not.toHaveBeenCalled()
    await click('清除不可见跟进')
    fireEvent(document, new Event('visibilitychange'))
    expect(work).toHaveBeenCalledTimes(1)
    await click('确认清除')
    await screen.findByText(/已清除不可见跟进/)
    expect(organize).toHaveBeenCalledExactlyOnceWith({ action: 'clearUnavailable', keep: [a.id, c.id], revision: 7 })
    expect(screen.queryByText('清除不可见跟进')).toBeNull()
    await click('只看待判断', 'checkbox')
    expect(screen.getByText('待领取目标')).toBeTruthy()
    await click('从已发出添加跟进')
    fireEvent.click(await screen.findByRole('checkbox', { name: /核对样本/ }))
    fill('目标名称', '新任务')
    expect(screen.getByRole('button', { name: '保存跟进（1）' }).hasAttribute('disabled')).toBe(false)
  })

  it('全部不可见也能清理，遇到并发变化需按最新数量重新确认', async () => {
    snapshot.unavailable = 100
    organize.mockImplementationOnce(() => Response.json({ code: 'conflict', message: 'private', retryable: false }, { status: 409 }))
    render(page())
    await click('按目标跟进')
    await click('清除不可见跟进')
    await click('确认清除')
    await screen.findByText(/委托状态已变化/)
    expect(organize).toHaveBeenCalledExactlyOnceWith({ action: 'clearUnavailable', keep: [], revision: 7 })
    snapshot = { ...snapshot, revision: 8, unavailable: 99, items: [item(a)] }
    await click('重新读取')
    await click('清除不可见跟进')
    await screen.findByText(/移除 99 条不可见的个人跟进/)
    expect(organize).toHaveBeenCalledTimes(1)
    await click('确认清除')
    await screen.findByText(/已清除不可见跟进/)
    expect(organize).toHaveBeenLastCalledWith({ action: 'clearUnavailable', keep: [a.id], revision: 8 })
  })

  it('调整归属保留提醒，清除传 null，确认移除只传 ID', async () => {
    snapshot.items = [item(a, { followAt: now })]
    render(page())
    await click('按目标跟进')
    await click('调整跟进')
    fill('目标名称', '上线前')
    await click('保存调整')
    await waitFor(() => expect(screen.queryByLabelText('目标名称')).toBeNull())
    await click('调整跟进')
    await click('清除时间')
    await click('保存调整')
    await waitFor(() => expect(screen.queryByLabelText('目标名称')).toBeNull())
    await click('调整跟进')
    await click('移除跟进')
    await click('确认移除')
    expect(organize.mock.calls.flat()).toEqual([
      { action: 'track', goal: '上线前', ids: [a.id], revision: 7 },
      { action: 'track', goal: '上线前', followAt: null, ids: [a.id], revision: 8 },
      { action: 'untrack', ids: [a.id], revision: 9 },
    ])
  })

  it.each([
    [c, '核对报告', '验收通过', 'accepted'],
    [c, '核对报告', '待修改', 'changes'],
    [d, '核实原委托', '标为已核实', 'checked'],
    [d, '查看原委托', '撤销判断', 'open'],
  ] as const)('先从原委托核对证据再提交判断 $2', async (row, open, action, decision) => {
    snapshot.items = [item(row, decision === 'open' ? { decision: 'checked', decidedAt: now } : {})]
    snapshot.unavailable = 1
    render(page())
    await click('按目标跟进')
    await screen.findByText(/仅依据可见部分/)
    expect(screen.queryByText(row.report!)).toBeNull()
    await click(open)
    await screen.findByText(row.report!)
    await click(action)
    await screen.findByText(/已保存到工作台/)
    expect(organize).toHaveBeenCalledExactlyOnceWith({
      action: 'review', revision: 7, id: row.id, updatedAt: row.updatedAt, state: row.state, decision,
    })
    expect(JSON.stringify(cache.getQueryCache().getAll().map(q => q.state.data))).not.toContain(row.report)
    expect(write).not.toHaveBeenCalled()
  })

  it('只看待判断按目标筛选，同一目标保留所有委托，刷新仍沿用筛选', async () => {
    snapshot.items = [item(a), item(c), item(d, { goal: '历史目标', decision: 'checked', decidedAt: now })]
    render(page())
    await click('按目标跟进')
    await screen.findByText('2 个目标，1 个需要判断')
    await click('只看待判断', 'checkbox')
    expect(screen.queryByText('历史目标')).toBeNull()
    expect(screen.getAllByRole('button', { name: '调整跟进' })).toHaveLength(2)
    await click('刷新跟进')
    await screen.findByText('样本复核')
    expect(screen.queryByText('历史目标')).toBeNull()
    await click('只看待判断', 'checkbox')
    expect(screen.getByText('历史目标')).toBeTruthy()
    expect(work).toHaveBeenCalledTimes(2)
  })

  it.each([false, true])('按网关时间仅在到点时重读，编辑中延后到关闭时（编辑 %s）', async (editing) => {
    const pending = Promise.withResolvers<Response>()
    work.mockImplementationOnce(() => pending.promise)
    render(page())
    await click('按目标跟进')
    await waitFor(() => expect(work).toHaveBeenCalledTimes(1))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const followAt = '2035-01-01T00:00:10.000Z'
    snapshot = { ...snapshot, items: [item(a, { followAt })], observedAt: '2035-01-01T00:00:00.000Z' }
    await act(async () => pending.resolve(Response.json(snapshot)))
    if (editing) fireEvent.click(screen.getByRole('button', { name: '调整跟进' }))
    await act(() => vi.advanceTimersByTimeAsync(9999))
    expect(work).toHaveBeenCalledTimes(1)
    snapshot.observedAt = followAt
    await act(() => vi.advanceTimersByTimeAsync(1))
    if (editing) {
      expect(work).toHaveBeenCalledTimes(1)
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '关闭' })))
    }
    expect(work).toHaveBeenCalledTimes(2)
    expect(screen.getByText('已到跟进时间')).toBeTruthy()
    await act(() => vi.advanceTimersByTimeAsync(120000))
    expect(work).toHaveBeenCalledTimes(2)
  })

  it('回到可见页面重读一次，打开编辑器会取消在途刷新', async () => {
    const late = Promise.withResolvers<Response>()
    snapshot.items = [item(a)]
    render(page())
    await click('按目标跟进')
    await screen.findByText('样本复核')
    work.mockImplementationOnce(() => late.promise)
    fireEvent(document, new Event('visibilitychange'))
    await waitFor(() => expect(work).toHaveBeenCalledTimes(2))
    await click('调整跟进')
    fill('目标名称', '正在编辑')
    await act(async () => late.resolve(Response.json({ ...snapshot, items: [] })))
    expect(screen.getByDisplayValue('正在编辑')).toBeTruthy()
    expect(screen.getByText('样本复核')).toBeTruthy()
  })

  it('打开原委托时版本变化，阻止按旧数据验收', async () => {
    snapshot.items = [item(c, { updatedAt: new Date(Date.parse(now) - 1000).toISOString() })]
    render(page())
    await click('按目标跟进')
    await click('核对报告')
    await screen.findByText(/委托状态已变化/)
    expect(screen.queryByText('验收通过')).toBeNull()
    expect(screen.queryByText(c.report!)).toBeNull()
    expect(organize).not.toHaveBeenCalled()
  })

  it('保存结果不明，隐藏旧判断并只允许重新读取', async () => {
    snapshot.items = [item(c)]
    organize.mockRejectedValueOnce(new Error('offline'))
    render(page())
    await click('按目标跟进')
    await click('核对报告')
    await click('验收通过')
    await screen.findByText(/未能确认是否保存成功/)
    expect(screen.queryByText('样本复核')).toBeNull()
    snapshot.items = [item(c, { decision: 'accepted', decidedAt: now })]
    await click('重新读取')
    await screen.findByText('1 个目标，0 个需要判断')
    expect(organize).toHaveBeenCalledTimes(1)
  })

  it('协作页和已发出详情都能找到跟进入口', async () => {
    render(page(1, true))
    const row = (await screen.findByText(a.instruction)).closest('li')!
    expect(screen.getByRole('button', { name: '添加跟进' })).toBeTruthy()
    fireEvent.click(within(row).getByRole('button', { name: '查看委托' }))
    await click('按目标跟进')
    await screen.findByLabelText('目标名称')
    fill('目标名称', '调研')
    await click('保存跟进（1）')
    await screen.findByText(/已保存到工作台/)
    expect(organize).toHaveBeenCalledExactlyOnceWith({ action: 'track', ids: [a.id], goal: '调研', revision: 7 })
  })

  it('旧网关明确提示，重试后收到的旧身份结果不跨登录展示', async () => {
    work.mockImplementationOnce(() => failure(404))
    const view = render(page())
    await click('按目标跟进')
    await screen.findByText(/网关不支持按目标跟进/)
    const late = Promise.withResolvers<Response>()
    work.mockImplementationOnce(() => late.promise)
    await click('重新读取')
    await waitFor(() => expect(work).toHaveBeenCalledTimes(2))
    view.rerender(page(2))
    await act(async () => late.resolve(Response.json({ ...snapshot, items: [item(a)] })))
    expect(screen.queryByText('样本复核')).toBeNull()
    expect(screen.queryByText('私有错误')).toBeNull()
  })

  it.each(['刷新', '写入'])('%s 撤权后清除目标、证据和收发箱，离线重试不会复现', async (action) => {
    snapshot.items = [item(c)]
    render(page())
    await screen.findByText(d.instruction)
    await click('按目标跟进')
    await screen.findByText('样本复核')
    if (action === '刷新') {
      work.mockImplementationOnce(() => failure(403))
      await click('刷新跟进')
    } else {
      organize.mockImplementationOnce(() => failure(403))
      await click('核对报告')
      await click('待修改')
    }
    await screen.findByText(/当前身份没有权限/)
    work.mockRejectedValueOnce(new Error('offline'))
    await click('重新读取')
    await screen.findByText(/无法确认结果/)
    expect(screen.queryByText('样本复核')).toBeNull()
    expect(screen.queryByText(c.report!)).toBeNull()
    expect(JSON.stringify(cache.getQueryCache().getAll().map(q => q.state.data))).not.toContain(d.instruction)
  })
})
