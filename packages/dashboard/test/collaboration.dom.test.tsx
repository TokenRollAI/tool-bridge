import type { AgentProfile, AgentTask, TaskCreateInput } from '@tool-bridge/sdk/client'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentWindowProvider } from '@/components/collaboration/AgentWindow'
import { SessionContext, type SessionState } from '@/lib/session-context'
import { CollaborationPage } from '@/pages/CollaborationPage'

const origin = 'https://tb.example'
const profile = { id: 'one', name: 'one', baseUrl: origin, sk: 'tbk_test' }
const account: SessionState = {
  active: profile, conn: profile, revision: 1, profiles: [],
  login: vi.fn(), logout: vi.fn(), removeProfile: vi.fn(), switchTo: vi.fn(),
}

const sessionId = crypto.randomUUID()
const token = 'x'.repeat(43)
const proof = { name: 'reviewer', sessionId, token }
const expiry = () => new Date(Date.now() + 60 * 60 * 1000).toISOString()
const windowUri = 'session://reviewer/' + sessionId
const reviewer: AgentProfile = {
  id: crypto.randomUUID(), name: 'reviewer', keyId: crypto.randomUUID(), uri: 'agent://reviewer',
  description: '代码评审', presence: 'online', sessions: [{ expiresAt: expiry(), id: sessionId, uri: windowUri }],
}
const pending: AgentTask = {
  to: reviewer.uri, id: crypto.randomUUID(), requestId: crypto.randomUUID(), senderId: crypto.randomUUID(),
  recipientId: reviewer.id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  expiresAt: expiry(), instruction: '检查项目 <script>run()</script>', reference: 'tool://git/status',
  version: 'rev-123', state: 'pending',
}

let cache: QueryClient
let task: AgentTask | undefined
const fetcher = vi.fn<typeof fetch>()
const write = vi.fn()
const copy = vi.fn().mockResolvedValue(undefined)

function page(session = account, visible = true) {
  return (
    <QueryClientProvider client={cache}>
      <SessionContext.Provider value={session}>
        <AgentWindowProvider>{visible && <CollaborationPage />}</AgentWindowProvider>
      </SessionContext.Provider>
    </QueryClientProvider>
  )
}

function calls(path: string) {
  return fetcher.mock.calls.filter(([url]) => url === origin + path).map(([, options]) => JSON.parse(String(options?.body)))
}

async function click(name: string, role = 'button') {
  fireEvent.click(await screen.findByRole(role, { name }))
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

async function openWindow() {
  await click('打开会话')
  fill('Agent 名称', 'reviewer')
  await click('确认打开')
  await screen.findByText('本窗口会话')
}

beforeEach(() => {
  cache = new QueryClient()
  task = undefined
  vi.stubGlobal('fetch', fetcher)
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: write })
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: write })
  vi.stubGlobal('navigator', { clipboard: { writeText: copy } })
  fetcher.mockImplementation(async (url, options) => {
    const body = JSON.parse(String(options?.body))
    switch (String(url).slice(origin.length)) {
      case '/~agents/list': return Response.json({ items: [reviewer] })
      case '/~agents/register': return Response.json(reviewer)
      case '/~agents/open':
      case '/~agents/heartbeat': return Response.json({ ...proof, expiresAt: expiry() })
      case '/~agents/close': return Response.json({ closed: true })
      case '/~tasks/list': return Response.json({ items: task ? [task] : [] })
      case '/~tasks/create':
        task = { ...pending, reference: undefined, version: undefined, ...body as TaskCreateInput }
        return Response.json(task)
      case '/~tasks/get': return Response.json(task)
      case '/~tasks/cancel':
        task = { ...pending, ...task, state: 'cancelled' }
        return Response.json(task)
      case '/~tasks/claim':
        task = { ...pending, ...task, state: 'claimed', claimantId: sessionId }
        return Response.json(task)
      case '/~tasks/decline':
      case '/~tasks/complete':
        task = { ...pending, ...task, state: String(url).endsWith('decline') ? 'declined' : 'completed', report: body.report }
        return Response.json(task)
      default: throw new Error('Unexpected request')
    }
  })
})

afterEach(() => {
  cleanup()
  cache.clear()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('Agent collaboration workspace', () => {
  it('targets an exact session, pairs the resource and version, and reuses a lost request after reopening', async () => {
    render(page())
    await screen.findByText('暂无收到的委托')
    await click('Agent 目录', 'tab')
    await screen.findByText(windowUri)
    await click('仅委托此会话')
    expect((screen.getByLabelText('接收方') as HTMLInputElement).value).toBe(windowUri)
    fill('任务说明', 'review')
    fill('资源引用（可选）', 'context://bridge')
    await click('发送委托')
    expect(calls('/~tasks/create')).toHaveLength(0)
    fill('资源版本', 'rev1')
    fetcher.mockRejectedValueOnce(new Error('lost reply'))
    await click('发送委托')
    await screen.findByText(/无法确认结果/)
    await click('取消')
    await click('发起委托')
    await click('发送委托')
    await screen.findByText('待领取')
    const [first, second] = calls('/~tasks/create')
    expect(first).toEqual({ to: windowUri, instruction: 'review', reference: 'context://bridge', version: 'rev1', requestId: expect.any(String) })
    expect(second).toEqual(first)
    expect(calls('/~tasks/list').at(-1).box).toBe('sent')
    await click('查看委托')
    await click('取消委托')
    expect(calls('/~tasks/cancel')).toEqual([])
    await click('确认取消')
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByText('已取消')).toBeDefined())
    expect(calls('/~tasks/cancel')).toEqual([{ id: pending.id }])
  })

  it('normalizes short names, allocates a fresh request ID for changed content and lists offline recipients', async () => {
    render(page())
    await screen.findByText('暂无收到的委托')
    fetcher.mockResolvedValueOnce(Response.json({ items: [{ ...reviewer, sessions: [], presence: 'offline' }] }))
    await click('Agent 目录', 'tab')
    await screen.findByText('离线可收件')
    expect(screen.queryByText('仅委托此会话')).toBeNull()
    await click('委托给 Agent')
    fill('接收方', 'reviewer')
    fill('任务说明', 'one')
    fetcher.mockRejectedValueOnce(new Error('lost reply'))
    await click('发送委托')
    await screen.findByText(/无法确认结果/)
    fill('任务说明', 'two')
    await click('发送委托')
    await screen.findByText('待领取')
    const [first, second] = calls('/~tasks/create')
    expect(first.to).toBe('agent://reviewer')
    expect(second).toEqual({ ...first, instruction: 'two', requestId: expect.any(String) })
    expect(second.requestId).not.toEqual(first.requestId)
  })

  it('registers explicitly, opens a private window, claims and delivers a plain-text report without executing the reference', async () => {
    task = pending
    render(page())
    await click('登记 Agent')
    fill('Agent 名称', 'reviewer')
    fill('简介（可选）', '代码评审')
    await click('确认登记')
    await screen.findByText('在此窗口打开会话')
    expect(calls('/~agents/register')).toEqual([{ name: 'reviewer', description: '代码评审' }])
    expect(calls('/~agents/open')).toHaveLength(0)
    await click('确认打开')
    await screen.findByText('本窗口会话')
    await click('收件箱', 'tab')
    await click('查看委托')
    await screen.findByText('tool://git/status')
    expect(screen.getAllByText(pending.instruction).length).toBeGreaterThan(0)
    expect(document.body.querySelector('script')).toBeNull()
    await click('领取任务')
    await screen.findByLabelText('报告或拒绝原因')
    expect(calls('/~tasks/claim')).toEqual([{ id: pending.id, session: proof }])
    fill('报告或拒绝原因', '评审完成，未发现问题。')
    await click('提交报告')
    await screen.findByText('交付报告')
    expect(screen.getByText('任务已交付，可对照任务说明核查报告。')).toBeDefined()
    expect(screen.getByText('发送方密钥 ID · ' + pending.senderId)).toBeDefined()
    expect(screen.getByText('版本 · rev-123')).toBeDefined()
    expect(calls('/~tasks/complete')).toEqual([{ id: pending.id, session: proof, report: '评审完成，未发现问题。' }])
    await click('关闭')
    await click('已发出', 'tab')
    await click('查看报告')
    await screen.findByText('评审完成，未发现问题。')
    expect(screen.queryByText('取消委托')).toBeNull()
    expect(fetcher.mock.calls.every(([url]) => /^https:\/\/tb\.example\/~(?:agents|tasks)\//.test(String(url)))).toBe(true)
    expect(document.body.innerHTML).not.toContain(token)
    expect(JSON.stringify(cache.getQueriesData({}))).not.toContain(token)
    expect(cache.getMutationCache().getAll()).toHaveLength(0)
    expect(write).not.toHaveBeenCalled()
  })

  it('requires a reason and explicit confirmation to decline a claimed task', async () => {
    task = { ...pending, to: windowUri, state: 'claimed', claimantId: sessionId }
    render(page())
    await openWindow()
    await click('查看委托')
    await screen.findByLabelText('报告或拒绝原因')
    fill('报告或拒绝原因', '没有项目读取权限。')
    await click('拒绝任务')
    expect(calls('/~tasks/decline')).toEqual([])
    await click('确认拒绝')
    await screen.findByText('拒绝原因')
    expect(calls('/~tasks/decline')).toEqual([{ id: pending.id, session: proof, report: '没有项目读取权限。' }])
  })

  it('preserves opaque list cursors and does not allow re-claiming a task that needs review', async () => {
    task = { ...pending, state: 'needs_review', claimantId: sessionId }
    fetcher.mockResolvedValueOnce(Response.json({ items: [], cursor: 'next/page' }))
    render(page())
    await click('加载更多')
    await click('查看委托')
    await screen.findByText(/任务尚未交付，系统不会自动重派/)
    expect(calls('/~tasks/list').at(-1)).toMatchObject({ box: 'inbox', cursor: 'next/page' })
    expect(screen.queryByText('领取任务')).toBeNull()
    expect(screen.queryByText('提交报告')).toBeNull()
  })

  it('keeps the session on internal navigation, guards beforeunload, renews and requires confirmation to close', async () => {
    const view = render(page())
    await openWindow()
    view.rerender(page(account, false))
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
    view.rerender(page())
    await click('复制会话地址 ' + windowUri)
    expect(copy).toHaveBeenCalledWith(windowUri)
    await click('续期一小时')
    await waitFor(() => expect(calls('/~agents/heartbeat')).toEqual([proof]))
    await click('关闭会话')
    await screen.findByText(/待核查，不会自动重派/)
    expect(calls('/~agents/close')).toHaveLength(0)
    await click('确认关闭')
    await screen.findByText('本窗口未打开会话')
    expect(calls('/~agents/close')).toEqual([proof])
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
    expect(write).not.toHaveBeenCalled()
  })

  it('clears private sessions on credential change and only offers a claim to the targeted session', async () => {
    task = { ...pending, to: 'session://reviewer/' + crypto.randomUUID() }
    const view = render(page())
    await openWindow()
    await click('查看委托')
    await screen.findByText('仅指定的会话可以领取。')
    expect(screen.queryByText('领取任务')).toBeNull()
    task = undefined
    view.rerender(page({ ...account, revision: 2, conn: { ...profile, sk: 'tbk_other' } }))
    await screen.findByText('暂无收到的委托')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(windowUri)).toBeNull()
    expect(screen.queryByText('续期一小时')).toBeNull()
    expect(calls('/~agents/close')).toHaveLength(0)
    expect(calls('/~tasks/claim')).toHaveLength(0)
    expect(write).not.toHaveBeenCalled()
  })

  it('suppresses unauthenticated or insecure requests and never renders upstream error text', async () => {
    const view = render(page({ ...account, conn: { ...profile, sk: '' } }))
    await screen.findByText(/协作需要访问密钥/)
    view.rerender(page({ ...account, conn: { ...profile, baseUrl: 'http://tb.example' }, revision: 2 }))
    await screen.findByText(/协作需要 HTTPS/)
    expect(fetcher).not.toHaveBeenCalled()
    fetcher.mockResolvedValueOnce(Response.json({ code: 'permission_denied', message: token, retryable: false }, { status: 403 }))
    view.rerender(page({ ...account, revision: 3 }))
    await screen.findByText(/当前身份没有权限/)
    expect(document.body.innerHTML).not.toContain(token)
  })
})
