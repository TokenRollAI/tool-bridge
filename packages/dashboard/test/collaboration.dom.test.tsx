import type { AgentProfile, AgentTask, ResourceHit, TaskCreateInput } from '@tool-bridge/sdk/client'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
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

const bound = { uri: 'device://mac/projects/bridge', revision: 'tb-project-v1:' + 'a'.repeat(64), files: 4, bytes: 2048 }
const claimed: AgentTask = { ...pending, reference: undefined, version: undefined, project: bound, state: 'claimed', claimantId: sessionId }
const fileText = 'private preview\nconst keyword = "<script>run()</script>"\n'
const fileResult = { action: 'read', revision: bound.revision, content: fileText, version: 'v1' }
const spec = { uri: 'context://notes/spec.md', path: 'team/notes', sourceId: 'a'.repeat(64), version: 'spec-v1' }
const reportRef = { uri: 'context://notes/report.md', path: 'team/notes', sourceId: 'b'.repeat(64), version: 'report-v1' }
const openMaterial = '/~workspace/materials/open'
const resolveMaterial = '/~workspace/materials/resolve'
function contextMatch(ref: typeof spec) {
  const { uri, path } = ref
  return Response.json({
    state: 'found', partial: false,
    items: [{ uri, path, kind: 'context', name: 'notes', selector: uri.split('/').at(-1) }],
  })
}
const content = '![image](https://example.invalid/external.png) <script>alert(1)</script>'
function projectHit(deviceId: string, presence: ResourceHit['presence'] = 'online'): ResourceHit {
  return { kind: 'context', name: 'bridge', uri: 'context://bridge', path: 'device/' + deviceId + '/projects/bridge', deviceId, presence, project: true }
}

function conflict() {
  return Response.json({ code: 'conflict', message: 'private version metadata', retryable: false }, { status: 409 })
}

let cache: QueryClient
let task: AgentTask | undefined
const fetcher = vi.fn<typeof fetch>()
const write = vi.fn()
const copy = vi.fn().mockResolvedValue(undefined)

function page(session = account, visible = true, route = '/collaboration') {
  return (
    <QueryClientProvider client={cache}>
      <SessionContext.Provider value={session}>
        <MemoryRouter initialEntries={[route]}>
          <AgentWindowProvider>{visible && <CollaborationPage />}</AgentWindowProvider>
        </MemoryRouter>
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

async function pendingInSent() {
  const sent = await screen.findByRole('tabpanel', { name: '已发出' })
  await within(sent).findByText('待领取')
  return within(sent)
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
      case '/~discover':
        return Response.json({ items: [projectHit('mac'), projectHit('linux')], partial: false, state: 'found' })
      case '/~agents/list': return Response.json({ items: [reviewer] })
      case '/~agents/register': return Response.json(reviewer)
      case '/~agents/open':
      case '/~agents/heartbeat': return Response.json({ ...proof, expiresAt: expiry() })
      case '/~agents/close': return Response.json({ closed: true })
      case '/~tasks/list': return Response.json({ items: task ? [task] : [] })
      case '/~tasks/create': {
        const { project, ...input } = body as TaskCreateInput
        task = { ...pending, reference: undefined, version: undefined, ...input, project: project ? { ...bound, uri: project } : undefined }
        return Response.json(task)
      }
      case '/~tasks/get': return Response.json(task)
      case '/~tasks/review': {
        const { revision } = bound
        if (body.action === 'list') {
          const entries = body.path ? [{ kind: 'file', name: 'index.ts' }] : [{ kind: 'directory', name: 'src' }, { kind: 'file', name: 'notes.txt' }]
          return Response.json({ action: 'list', revision, entries, truncated: false })
        }
        if (body.action === 'grep') {
          return Response.json({ action: 'grep', revision, matches: [{ path: 'src/index.ts', line: 2, text: 'const keyword' }], truncated: true })
        }
        return Response.json(fileResult)
      }
      case '/~tasks/cancel':
        task = { ...pending, ...task, state: 'cancelled' }
        return Response.json(task)
      case '/~tasks/claim':
        task = { ...pending, ...task, state: 'claimed', claimantId: sessionId }
        return Response.json(task)
      case '/~tasks/decline':
      case '/~tasks/complete':
        task = { ...pending, ...task, state: String(url).endsWith('decline') ? 'declined' : 'completed', report: body.report, artifacts: body.artifacts }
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
  it('reads an input URI only when requested and can combine it with a pinned JSON reference', async () => {
    render(page())
    await screen.findByText('暂无收到的委托')
    await click('发起委托')
    fill('接收方', 'reviewer')
    fill('任务说明', 'Review')
    await click('添加输入材料')
    const field = screen.getByLabelText('输入材料引用') as HTMLTextAreaElement
    fireEvent.paste(field, { clipboardData: { getData: () => 'context://notes/' + profile.sk } })
    expect(field.value).toBe('')
    fireEvent.paste(field, { clipboardData: { getData: () => spec.uri } })
    expect(field.value).toBe(spec.uri)
    expect(calls('/~discover')).toEqual([])
    expect(calls(resolveMaterial)).toEqual([])
    expect(screen.getByRole('button', { name: '发送委托' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: '读取版本' }).getAttribute('type')).toBe('button')
    fetcher.mockResolvedValueOnce(contextMatch(spec)).mockResolvedValueOnce(Response.json(spec))
    await click('读取版本')
    await screen.findByText(spec.uri)
    expect(calls('/~discover')).toEqual([{ query: spec.uri, exact: true }])
    expect(calls(resolveMaterial)).toEqual([{ uri: spec.uri, path: spec.path }])
    expect(calls('/~tasks/create')).toEqual([])
    await click('添加输入材料')
    fill('输入材料引用', JSON.stringify(reportRef))
    await click('发送委托')
    await pendingInSent()
    expect(calls('/~tasks/create')[0].inputs).toEqual([spec, reportRef])
    expect(calls(resolveMaterial)).toHaveLength(1)
    expect(calls(openMaterial)).toEqual([])
  })

  it('blocks ambiguous artifact addresses and submits only the explicitly resolved version', async () => {
    task = claimed
    render(page())
    await openWindow()
    await click('查看委托')
    await click('添加交付成果')
    fill('报告或拒绝原因', '已核对')
    fill('交付成果引用', reportRef.uri)
    expect(calls('/~discover')).toEqual([])
    fetcher.mockResolvedValueOnce(Response.json({ state: 'partial', partial: true, items: [] }))
    await click('读取版本')
    await screen.findByText(/无法核对唯一来源/)
    expect(calls(resolveMaterial)).toEqual([])
    expect(screen.getByRole('button', { name: '提交报告' }).hasAttribute('disabled')).toBe(true)
    fetcher.mockResolvedValueOnce(contextMatch(reportRef)).mockResolvedValueOnce(Response.json(reportRef))
    await click('读取版本')
    await screen.findByText(reportRef.uri)
    expect(calls('/~tasks/complete')).toEqual([])
    await click('提交报告')
    await screen.findByText('交付报告')
    expect(calls('/~tasks/complete')).toEqual([{ id: claimed.id, session: proof, report: '已核对', artifacts: [reportRef] }])
    expect(calls(openMaterial)).toEqual([])
    expect(document.body.innerHTML).not.toContain(token)
  })

  it.each(['取消添加', '关闭', '切换身份'])('discards in-flight material lookups on %s', async (action) => {
    const view = render(page())
    await screen.findByText('暂无收到的委托')
    await click('发起委托')
    await click('添加输入材料')
    fill('输入材料引用', spec.uri)
    const late = Promise.withResolvers<Response>()
    fetcher.mockResolvedValueOnce(contextMatch(spec)).mockReturnValueOnce(late.promise)
    await click('读取版本')
    await waitFor(() => expect(calls(resolveMaterial)).toHaveLength(1))
    const signal = fetcher.mock.calls.at(-1)![1]?.signal
    if (action === '切换身份') view.rerender(page({ ...account, revision: 2 }))
    else await click(action)
    expect(signal?.aborted).toBe(true)
    await act(async () => late.resolve(Response.json(spec)))
    expect(screen.queryByText(spec.uri)).toBeNull()
    expect(calls('/~tasks/create')).toEqual([])
  })

  it('keeps validated inputs alongside a project and only reuses the request for the original versions', async () => {
    render(page())
    await screen.findByText('暂无收到的委托')
    await click('发起委托')
    fill('接收方', 'reviewer')
    fill('任务说明', 'Review')
    await click('添加输入材料')
    for (const bad of [[], [spec, spec], { ...spec, extra: 'body' }, { ...spec, version: profile.sk }]) {
      fill('输入材料引用', JSON.stringify(bad))
      expect((screen.getByLabelText('输入材料引用') as HTMLTextAreaElement).value).toBe('')
      expect(screen.getByRole('button', { name: '发送委托' }).hasAttribute('disabled')).toBe(true)
      expect(document.body.innerHTML).not.toContain(profile.sk)
    }
    const paste = (value: unknown) => fireEvent.paste(screen.getByLabelText('输入材料引用'), {
      clipboardData: { getData: () => JSON.stringify(value) },
    })
    expect(paste({ ...spec, content: 'private text' })).toBe(false)
    expect(document.body.innerHTML).not.toContain('private text')
    expect(paste([spec, reportRef])).toBe(false)
    expect(screen.queryByLabelText('资源版本')).toBeNull()
    await click('核验项目版本', 'checkbox')
    await click(bound.uri)
    fetcher.mockRejectedValueOnce(new Error('lost'))
    await click('发送委托')
    await screen.findByText(/无法确认结果/)
    await click('取消')
    await click('发起委托')
    await click(bound.uri)
    fetcher.mockRejectedValueOnce(new Error('lost'))
    await click('发送委托')
    await screen.findByText(/无法确认结果/)
    await click('移除 ' + reportRef.uri)
    await click('添加输入材料')
    const changed = { ...reportRef, version: 'v2' }
    fill('输入材料引用', JSON.stringify(changed))
    await click('发送委托')
    await pendingInSent()
    const [first, retry, next] = calls('/~tasks/create')
    expect(first).toMatchObject({ project: bound.uri, inputs: [spec, reportRef] })
    expect(retry).toEqual(first)
    expect(next.requestId).not.toBe(first.requestId)
    expect(next.inputs).toEqual([spec, changed])
    expect(calls(openMaterial)).toEqual([])
  })

  it('submits artifacts from the claiming window without sending credentials in references or accepting them on decline', async () => {
    task = { ...claimed, inputs: [spec] }
    render(page())
    await openWindow()
    await click('查看委托')
    await click('添加交付成果')
    fill('报告或拒绝原因', '已核对')
    fill('交付成果引用', JSON.stringify({ ...reportRef, version: token }))
    expect(document.body.innerHTML).not.toContain(token)
    expect(screen.getByRole('button', { name: '提交报告' }).hasAttribute('disabled')).toBe(true)
    fill('交付成果引用', JSON.stringify(reportRef))
    expect(screen.getByRole('button', { name: '拒绝任务' }).hasAttribute('disabled')).toBe(true)
    fetcher.mockResolvedValueOnce(conflict())
    await click('提交报告')
    await screen.findByText(/材料来源、版本或委托状态已变化/)
    await click('提交报告')
    await screen.findByText('交付报告')
    expect(await screen.findByText(reportRef.uri)).toBeDefined()
    expect(calls('/~tasks/complete')).toEqual(Array(2).fill({ id: claimed.id, session: proof, report: '已核对', artifacts: [reportRef] }))
    expect(calls(openMaterial)).toEqual([])
    expect(JSON.stringify(cache.getQueriesData({}))).not.toContain(token)
    expect(write).not.toHaveBeenCalled()
  })

  it('formats report text without active content, preserves the original and only expands full identifiers on demand', async () => {
    const ref = { ...reportRef, version: 'f'.repeat(64) }
    task = { ...pending, state: 'completed', report: '核查记录', claimantId: sessionId, artifacts: [ref] }
    const inert = [
      '[查看](https://example.invalid/read)', '![图](https://example.invalid/image.png)',
      '<https://example.invalid/path>', '<img src="https://example.invalid/live.png">',
      '<button>执行</button>', '[外部][id]', '![截图][id]', '[id]: https://example.invalid/file',
    ]
    const source = ['# 检查结论', '核对 **两个版本**', '- 已读\n- 已核对', ...inert].join('\n\n')
    render(page())
    await click('查看报告')
    await screen.findByText(ref.uri)
    expect(document.body.textContent).not.toContain(ref.version)
    expect(document.body.textContent).not.toContain(ref.sourceId)
    await click('查看来源')
    expect(screen.getByText(ref.version)).toBeDefined()
    await click('复制来源标识 ' + ref.sourceId)
    expect(copy).toHaveBeenCalledWith(ref.sourceId)
    await click('收起来源')
    expect(calls(openMaterial)).toEqual([])
    fetcher.mockResolvedValueOnce(Response.json({ ...ref, content: source, contentType: 'text/markdown; charset=utf-8' }))
    const before = fetcher.mock.calls.length
    await click('打开此版本 ' + ref.uri)
    const body = await screen.findByLabelText('文件正文')
    expect(within(body).getByRole('heading', { name: '检查结论' })).toBeDefined()
    expect(within(body).getAllByRole('listitem')).toHaveLength(2)
    expect(body.querySelector('strong')?.textContent).toBe('两个版本')
    expect(body.querySelector('a, img, iframe, script, button, input, [src], [href]')).toBeNull()
    for (const text of inert) expect(body.textContent).toContain(text)
    await click('查看原文')
    const raw = screen.getByLabelText('文件正文')
    expect(raw.textContent).toBe(source)
    expect(raw.querySelector('h1, a, img, button')).toBeNull()
    await click('返回预览')
    expect(screen.getByRole('heading', { name: '检查结论' })).toBeDefined()
    expect(fetcher).toHaveBeenCalledTimes(before + 1)
    expect(calls(openMaterial)).toEqual([ref])
    expect(document.body.textContent).not.toContain(ref.sourceId)
  })

  it('only opens explicit same-version references and clears content on conflict, revocation and close', async () => {
    task = { ...claimed, inputs: [spec], artifacts: [reportRef], state: 'completed', report: '核查记录' }
    render(page())
    await click('查看报告')
    await screen.findByText(reportRef.uri)
    expect(screen.getByText(spec.uri)).toBeDefined()
    expect(calls(openMaterial)).toEqual([])
    const doc = { ...reportRef, content, contentType: 'text/markdown' }
    fetcher.mockResolvedValueOnce(Response.json(doc))
    await click('打开此版本 ' + reportRef.uri)
    expect((await screen.findByLabelText('文件正文')).textContent).toBe(content)
    expect(document.querySelector('img, script')).toBeNull()
    expect(calls(openMaterial)).toEqual([reportRef])
    expect(JSON.stringify(cache.getQueriesData({}))).not.toContain(content)
    for (const [response, reason] of [
      [conflict(), /来源或版本已变化/],
      [Response.json({ ...doc, version: 'other' }), /无法核实来源和版本/],
      [Response.json({ code: 'permission_denied', message: 'private', retryable: false }, { status: 403 }), /当前身份无法读取/],
    ] as const) {
      fetcher.mockResolvedValueOnce(response)
      await click('重新核验 ' + reportRef.uri)
      await screen.findByText(reason)
      expect(screen.queryByLabelText('文件正文')).toBeNull()
      fetcher.mockResolvedValueOnce(Response.json(doc))
      await click('重新核验 ' + reportRef.uri)
      await screen.findByLabelText('文件正文')
    }
    await click('关闭预览')
    expect(screen.queryByLabelText('文件正文')).toBeNull()
    expect(write).not.toHaveBeenCalled()
  })

  it('discards late reads after closing the preview or switching accounts', async () => {
    task = { ...claimed, inputs: [spec] }
    const view = render(page())
    await click('查看委托')
    for (const close of [true, false]) {
      const pendingRead = Promise.withResolvers<Response>()
      fetcher.mockReturnValueOnce(pendingRead.promise)
      await click('打开此版本 ' + spec.uri)
      const signal = fetcher.mock.calls.at(-1)![1]!.signal
      if (close) await click('关闭预览')
      else view.rerender(page({ ...account, revision: 2 }))
      expect(signal?.aborted).toBe(true)
      await act(async () => pendingRead.resolve(Response.json({ ...spec, content, contentType: 'text/plain' })))
      expect(screen.queryByLabelText('文件正文')).toBeNull()
    }
  })

  it('opens a workbench link on the right side of a task and never acts from the URL', async () => {
    task = pending
    render(page(account, true, '/collaboration?box=sent&task=' + task.id + '&action=cancel'))
    expect(await screen.findByRole('button', { name: '取消委托' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '已发出' }).getAttribute('aria-selected')).toBe('true')
    expect(calls('/~tasks/get')).toEqual([{ id: pending.id }])
    expect(calls('/~tasks/cancel')).toHaveLength(0)
    await click('关闭')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('opens a blank delegation without accepting an untrusted recipient', async () => {
    render(page(account, true, '/collaboration?new=1&to=other'))
    expect((await screen.findByLabelText('接收方') as HTMLInputElement).value).toBe('')
    expect(calls('/~tasks/create')).toHaveLength(0)
  })

  it('reads only on demand, searches literal text and rechecks the selected file without caching', async () => {
    task = claimed
    render(page())
    await openWindow()
    await click('查看委托')
    await screen.findByText(bound.revision)
    expect(calls('/~tasks/review')).toEqual([])
    await click('查看项目文件')
    await click('打开目录 src')
    await click('读取文件 index.ts')
    expect((await screen.findByLabelText('文件正文')).textContent).toBe(fileText)
    expect(document.querySelector('script')).toBeNull()
    await click('上一级')
    await click('根目录')
    await screen.findByText('notes.txt')
    fill('项目关键词', 'keyword')
    await click('搜索')
    await screen.findByText(/结果不完整/)
    await click('读取文件 src/index.ts 第 2 行')
    const body = await screen.findByLabelText('文件正文')
    expect(body.querySelector('mark')?.textContent).toContain('const keyword')
    const base = { id: claimed.id, session: proof }
    expect(calls('/~tasks/review')).toEqual([
      { ...base, action: 'list', offset: 0, limit: 80 },
      { ...base, action: 'list', path: 'src', offset: 0, limit: 80 },
      { ...base, action: 'read', path: 'src/index.ts' },
      { ...base, action: 'list', path: 'src', offset: 0, limit: 80 },
      { ...base, action: 'list', offset: 0, limit: 80 },
      { ...base, action: 'grep', pattern: 'keyword', literal: true, ignoreCase: true, limit: 40, offset: 0 },
      { ...base, action: 'read', path: 'src/index.ts' },
    ])
    const cached = JSON.stringify(cache.getQueriesData({}))
    for (const value of [token, 'private preview', 'keyword']) expect(cached).not.toContain(value)
    expect(cache.getMutationCache().getAll()).toHaveLength(0)
    expect(write).not.toHaveBeenCalled()
    await click('刷新状态')
    await screen.findByText('查看项目文件')
    expect(document.body.textContent).not.toContain('private preview')
    expect(calls('/~tasks/review')).toHaveLength(7)
  })

  it('follows server offsets and requests the original directory and search pages again after reading a match', async () => {
    task = claimed
    render(page())
    await openWindow()
    await click('查看委托')
    await screen.findByText(bound.revision)
    fetcher.mockResolvedValueOnce(Response.json({
      action: 'list', revision: bound.revision, entries: [{ kind: 'file', name: 'README.md' }], truncated: true, nextOffset: 1,
    }))
    await click('查看项目文件')
    await click('下一页')
    await click('打开目录 src')
    await screen.findByText('index.ts')
    fill('项目关键词', 'keyword')
    fetcher.mockResolvedValueOnce(Response.json({
      action: 'grep', revision: bound.revision, matches: [{ path: 'src/other.ts', line: 1, text: 'keyword' }], truncated: true, nextOffset: 1,
    }))
    await click('搜索')
    await click('下一页')
    await screen.findByText('第 2 页')
    expect((screen.getByRole('button', { name: '下一页' }) as HTMLButtonElement).disabled).toBe(true)
    const pageTwo = calls('/~tasks/review').at(-1)
    expect(pageTwo).toMatchObject({ action: 'grep', path: 'src', pattern: 'keyword', offset: 1, limit: 40, literal: true })
    await click('读取文件 src/index.ts 第 2 行')
    await screen.findByLabelText('文件正文')
    fill('项目关键词', 'draft')
    fetcher.mockResolvedValueOnce(Response.json({
      action: 'grep', revision: bound.revision, matches: [{ path: 'src/index.ts', line: 2, text: 'keyword verified again' }], truncated: false,
    }))
    await click('返回搜索结果')
    await screen.findByText('keyword verified again')
    expect(calls('/~tasks/review').at(-1)).toEqual(pageTwo)
    expect(screen.queryByLabelText('文件正文')).toBeNull()
    expect((screen.getByLabelText('项目关键词') as HTMLInputElement).value).toBe('keyword')
    expect(screen.getByText('第 2 页')).toBeDefined()
    await click('上一页')
    await screen.findByText('const keyword')
    expect(calls('/~tasks/review').at(-1)).toEqual({ ...pageTwo, offset: 0 })
    await click('上一级')
    await screen.findByText('index.ts')
    await click('根目录')
    await screen.findByText('notes.txt')
    expect(calls('/~tasks/review').at(-1)).toEqual({ id: task.id, session: proof, action: 'list', offset: 1, limit: 80 })
  })

  it('navigates directly by safe relative paths and renders at most one hundred lines of a huge file', async () => {
    task = claimed
    render(page())
    await openWindow()
    await click('查看委托')
    await click('查看项目文件')
    await screen.findByText('notes.txt')
    await click('路径直达')
    for (const path of ['/outside', '../outside', 'src/../outside', 'file://private', 'app.ts:0']) {
      fill('项目相对路径', path)
      expect((screen.getByRole('button', { name: '前往' }) as HTMLButtonElement).disabled).toBe(true)
    }
    expect(calls('/~tasks/review')).toHaveLength(1)
    fill('项目相对路径', 'src/deep/')
    await click('前往')
    await screen.findByText('index.ts')
    expect(calls('/~tasks/review').at(-1)).toMatchObject({ action: 'list', path: 'src/deep', limit: 80, offset: 0 })
    await click('路径直达')
    fill('项目相对路径', 'src/deep/large.ts:250001')
    fetcher.mockResolvedValueOnce(Response.json({ ...fileResult, content: '\n'.repeat(250000) + 'last source line\n' }))
    await click('前往')
    const body = await screen.findByLabelText('文件正文')
    expect(body.querySelector('mark')?.textContent).toContain('last source line')
    expect(body.querySelectorAll('[data-line]')).toHaveLength(1)
    expect(body.querySelector('[data-line="250001"]')).not.toBeNull()
    expect(calls('/~tasks/review').at(-1)).toEqual({ id: task.id, session: proof, action: 'read', path: 'src/deep/large.ts' })
    await click('上一段')
    expect(screen.getByLabelText('文件正文').querySelectorAll('[data-line]')).toHaveLength(100)
    expect(screen.queryByText('last source line')).toBeNull()
    await click('下一段')
    expect(screen.getByLabelText('文件正文').querySelector('mark')).toBeDefined()
    await click('收起文件')
    expect(screen.queryByLabelText('文件正文')).toBeNull()
    expect(calls('/~tasks/review')).toHaveLength(3)
  })

  it('fails closed if pagination is unsupported and preserves report drafts on a stale search page', async () => {
    task = claimed
    render(page())
    await openWindow()
    await click('查看委托')
    await screen.findByLabelText('报告或拒绝原因')
    fill('报告或拒绝原因', 'keep my draft')
    fetcher.mockResolvedValueOnce(Response.json({ code: 'invalid_argument', message: token, retryable: false }, { status: 400 }))
    await click('查看项目文件')
    await screen.findByText(/支持分页评审/)
    expect(document.body.textContent).not.toContain(token)
    expect(calls('/~tasks/review')).toHaveLength(1)
    await click('收起文件')
    await click('查看项目文件')
    await screen.findByText('notes.txt')
    fill('项目关键词', 'keyword')
    await click('搜索')
    await click('读取文件 src/index.ts 第 2 行')
    await screen.findByLabelText('文件正文')
    fetcher.mockResolvedValueOnce(conflict())
    await click('返回搜索结果')
    await screen.findByText(/请刷新状态并核对委托版本/)
    expect(screen.queryByLabelText('文件正文')).toBeNull()
    expect(screen.queryByLabelText('项目搜索结果')).toBeNull()
    await click('刷新状态')
    await screen.findByText('查看项目文件')
    expect(screen.queryByLabelText('项目关键词')).toBeNull()
    expect((screen.getByLabelText('报告或拒绝原因') as HTMLTextAreaElement).value).toBe('keep my draft')
  })

  it('shows public terminal commands before a project claim without exposing a window or suggesting transfer', async () => {
    task = { ...pending, project: bound, reference: undefined, version: undefined }
    render(page())
    await openWindow()
    await click('查看委托')
    await screen.findByText(/在浏览器领取后/)
    await click('用 Codex 或 Pi 领取')
    for (const cmd of ['tb task claim ' + task.id, 'tb task open ' + task.id + ' --codex', 'tb task open ' + task.id]) {
      const row = screen.getByText(cmd).parentElement!
      fireEvent.click(within(row).getByRole('button'))
      expect(copy).toHaveBeenLastCalledWith(cmd)
    }
    expect(calls('/~tasks/claim')).toHaveLength(0)
    expect(calls('/~tasks/review')).toHaveLength(0)
    expect(document.body.innerHTML).not.toContain(token)
    task = { ...task, to: windowUri }
    await click('刷新状态')
    await screen.findByText(/请在指定会话中领取并交付/)
    expect(screen.queryByText(/用 Codex 或 Pi 领取/)).toBeNull()
    expect(screen.queryByText(/tb task claim/)).toBeNull()
  })

  it('clears prior content and refuses a mismatched revision, denied response or a late reply after identity change', async () => {
    task = claimed
    const view = render(page())
    await openWindow()
    await click('查看委托')
    await click('查看项目文件')
    await click('读取文件 notes.txt')
    await screen.findByLabelText('文件正文')
    fill('项目关键词', 'keyword')
    fetcher.mockResolvedValueOnce(Response.json({
      action: 'grep', revision: 'tb-project-v1:' + 'f'.repeat(64), truncated: false,
      matches: [{ path: 'other.ts', line: 1, text: 'wrong revision' }],
    }))
    await click('搜索')
    await screen.findByText(/请刷新状态并核对委托版本/)
    expect(document.body.textContent).not.toContain('wrong revision')
    expect(document.body.textContent).not.toContain('private preview')
    await click('根目录')
    await screen.findByText('notes.txt')
    fetcher.mockResolvedValueOnce(Response.json({ code: 'permission_denied', message: token, retryable: false }, { status: 403 }))
    await click('读取文件 notes.txt')
    await screen.findByText(/读取失败/)
    expect(document.body.textContent).not.toContain(token)
    await click('根目录')
    await screen.findByText('notes.txt')
    let resolve!: (value: Response) => void
    fetcher.mockImplementationOnce(() => new Promise<Response>((done) => {
      resolve = done
    }))
    await click('读取文件 notes.txt')
    await waitFor(() => expect(resolve).toBeDefined())
    view.rerender(page({ ...account, revision: 2, conn: { ...profile, sk: 'tbk_other' } }))
    await act(async () => resolve(Response.json(fileResult)))
    expect(document.body.textContent).not.toContain('private preview')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('limits project reads to the claimant and removes the viewer after delivery', async () => {
    task = { ...claimed, claimantId: crypto.randomUUID() }
    render(page())
    await openWindow()
    await click('查看委托')
    await screen.findByText(/只有领取任务的会话/)
    expect(screen.queryByText('查看项目文件')).toBeNull()
    await click('关闭')
    task = claimed
    await click('已发出', 'tab')
    await click('查看委托')
    await screen.findByText(bound.revision)
    expect(screen.queryByText('查看项目文件')).toBeNull()
    await click('关闭')
    await click('收件箱', 'tab')
    await click('查看委托')
    await click('查看项目文件')
    await click('读取文件 notes.txt')
    await screen.findByLabelText('文件正文')
    fill('报告或拒绝原因', '已核对')
    await click('提交报告')
    await screen.findByText('交付报告')
    expect(screen.queryByText('查看项目文件')).toBeNull()
    expect(document.body.textContent).not.toContain('private preview')
  })

  it('binds only explicitly selected physical projects, retries the same URI idempotently and shows the returned digest', async () => {
    render(page())
    await screen.findByText('暂无收到的委托')
    await click('发起委托')
    fill('接收方', 'reviewer')
    fill('任务说明', 'review')
    fill('资源引用（可选）', 'context://bridge')
    fill('资源版本', 'manual')
    expect(calls('/~discover')).toHaveLength(0)
    await click('核验项目版本', 'checkbox')
    await screen.findByText(/有同名项目/)
    expect(calls('/~discover')).toEqual([{ project: true, kind: 'context', limit: 40 }])
    expect(screen.queryByLabelText('资源版本')).toBeNull()
    await click('发送委托')
    expect(calls('/~tasks/create')).toHaveLength(0)
    await click('device://linux/projects/bridge')
    fetcher.mockRejectedValueOnce(new Error('lost reply'))
    await click('发送委托')
    await screen.findByText(/无法确认结果/)
    await click(bound.uri)
    fetcher.mockRejectedValueOnce(new Error('lost reply'))
    await click('发送委托')
    await waitFor(() => expect(calls('/~tasks/create')).toHaveLength(2))
    await click('取消')
    await click('发起委托')
    await click(bound.uri)
    await click('发送委托')
    const sentBox = await pendingInSent()
    const [first, second, retry] = calls('/~tasks/create')
    expect(first.project).toBe('device://linux/projects/bridge')
    expect(first.requestId).not.toEqual(second.requestId)
    expect(second).toEqual({ to: reviewer.uri, instruction: 'review', requestId: expect.any(String), project: bound.uri })
    expect(retry).toEqual(second)
    fireEvent.click(sentBox.getByRole('button', { name: '查看委托' }))
    await screen.findByText(bound.revision)
    expect(screen.getByText(bound.uri)).toBeDefined()
    expect(screen.getByText('4 个文本文件 · 2,048 字节')).toBeDefined()
    expect(screen.getByText(/非 Git 提交/)).toBeDefined()
    expect(write).not.toHaveBeenCalled()
  })

  it('warns about incomplete searches, filters stale and mismatched devices, and clears hidden selections after a failed search', async () => {
    render(page())
    await screen.findByText('暂无收到的委托')
    await click('发起委托')
    fill('接收方', 'reviewer')
    fill('任务说明', 'review')
    fill('资源引用（可选）', 'context://bridge')
    fill('资源版本', 'manual')
    fetcher.mockResolvedValueOnce(Response.json({
      items: [projectHit('mac'), projectHit('old', 'offline'), projectHit('slow', 'stale'), { ...projectHit('wrong'), deviceId: 'other' }],
      state: 'partial', partial: true,
    }))
    await click('核验项目版本', 'checkbox')
    await screen.findByText(/结果不完整/)
    expect(within(screen.getByRole('list', { name: '在线项目' })).getAllByRole('button')).toHaveLength(1)
    await click(bound.uri)
    fill('项目名称或设备地址', 'other')
    fetcher.mockResolvedValueOnce(Response.json({ code: 'permission_denied', message: token, retryable: false }, { status: 403 }))
    await click('查找项目')
    await screen.findByText(/当前连接无权发现项目/)
    expect(calls('/~discover').at(-1).query).toBe('other')
    expect(document.body.innerHTML).not.toContain(token)
    await click('发送委托')
    expect(calls('/~tasks/create')).toHaveLength(0)
    await click('核验项目版本', 'checkbox')
    await click('发送委托')
    await pendingInSent()
    expect(calls('/~tasks/create')[0]).toEqual({
      to: reviewer.uri, instruction: 'review', requestId: expect.any(String), reference: 'context://bridge', version: 'manual',
    })
  })

  it('keeps the task and report intact on revision conflict and accepts a separate decline reason', async () => {
    task = { ...pending, project: bound, reference: undefined, version: undefined }
    render(page())
    await openWindow()
    await click('查看委托')
    await screen.findByText(bound.revision)
    fetcher.mockResolvedValueOnce(conflict())
    await click('领取任务')
    await screen.findByText(/请联系委托方取消原任务/)
    expect(screen.queryByLabelText('报告或拒绝原因')).toBeNull()
    await click('领取任务')
    await screen.findByLabelText('报告或拒绝原因')
    await click('查看项目文件')
    await click('读取文件 notes.txt')
    await screen.findByLabelText('文件正文')
    fill('报告或拒绝原因', '原始评审')
    fetcher.mockResolvedValueOnce(conflict())
    await click('提交报告')
    await screen.findByText(/可填写原因并拒绝任务/)
    expect(document.body.textContent).not.toContain('private preview')
    expect(screen.queryByText('查看项目文件')).toBeNull()
    expect((screen.getByLabelText('报告或拒绝原因') as HTMLTextAreaElement).value).toBe('原始评审')
    expect(document.body.textContent).not.toContain('private version metadata')
    fill('报告或拒绝原因', '版本已变化，请重新发起。')
    await click('拒绝任务')
    await click('确认拒绝')
    await screen.findByText('拒绝原因')
    expect(calls('/~tasks/decline')).toEqual([{ id: pending.id, session: proof, report: '版本已变化，请重新发起。' }])
  })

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
    await pendingInSent()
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
    await pendingInSent()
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
