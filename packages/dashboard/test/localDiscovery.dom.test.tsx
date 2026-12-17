import { type WorkDiscovery, workPreviewApproval, type WorkSnapshot } from '@tool-bridge/sdk/client'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { SessionContext, type SessionState } from '@/lib/session-context'
import WorkBoard from '@/components/workbench/WorkBoard'

const profile = { id: 'first', name: 'work', baseUrl: 'https://gateway.test', sk: 'tbk_test' }
const account: SessionState = {
  active: profile, conn: profile, revision: 1, profiles: [],
  login: vi.fn(), logout: vi.fn(), removeProfile: vi.fn(), switchTo: vi.fn(),
}
const now = new Date().toISOString()
const snapshot: WorkSnapshot = {
  revision: 1, observedAt: now, unavailable: 0,
  items: [{ id: crypto.randomUUID(), goal: '核对样本', state: 'pending', decision: 'open', to: 'agent://reviewer', updatedAt: now }],
}
const approval = 'a'.repeat(64)
const past = new Date(Date.now() - 3 * 86400000).toISOString()
const data: WorkDiscovery = {
  version: 1, kind: 'tb.work.discovery', repo: 'owner/project', sources: ['codex', 'agy'], days: 14,
  observedAt: now, partial: false, unmatched: { codex: 3, agy: 2 },
  items: [
    { number: 42, state: 'MERGED', status: 'saved', goal: '核对样本', matches: { codex: 0, agy: 1 }, basis: ['url'], updatedAt: now, approval },
    { number: 56, state: 'OPEN', status: 'changed', goal: '旧目标\' $(echo test)', matches: { codex: 1, agy: 0 }, basis: ['branch'], updatedAt: past, approval },
    { number: 70, state: 'CLOSED', status: 'new', matches: { codex: 0, agy: 0 }, basis: [], updatedAt: past, approval },
  ],
}

let cache: QueryClient
const request = vi.fn(async () => Response.json(snapshot))
const write = vi.fn()
function page(revision = 1) {
  return (
    <QueryClientProvider client={cache}>
      <SessionContext.Provider value={{ ...account, revision }}>
        <WorkBoard />
      </SessionContext.Provider>
    </QueryClientProvider>
  )
}
beforeEach(() => {
  cache = new QueryClient()
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('fetch', request.mockClear())
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: write.mockClear() })
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: write })
})
afterEach(() => {
  cleanup()
  cache.clear()
  vi.unstubAllGlobals()
})

async function click(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
}
function choose(bytes = new TextEncoder().encode(JSON.stringify(data)), size = bytes.byteLength) {
  const file = { name: '私人文件.json', size, arrayBuffer: vi.fn(async () => bytes.buffer) }
  fireEvent.change(screen.getByLabelText('选择本机工作发现 JSON'), { target: { files: [file] } })
  return file
}
function json(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value))
}

describe('本机线索', () => {
  it('只读对照已加载的目标，按证据和快照日筛选，不发请求或持久化', async () => {
    render(page())
    await click('查看本机线索')
    expect(screen.getByText(/^tb work discover/).textContent).toBe('tb work discover --github owner/repo --days 14 --out ~/tb-work.json')
    expect(screen.getByText('--pr-titles').parentElement?.textContent).toMatch(/默认不含标题.*GitHub PR 标题.*敏感信息/)
    expect(screen.getByText(/快照含仓库名.*目标标签.*妥善保管/)).toBeTruthy()
    choose()
    await screen.findByText(data.repo)
    fireEvent(document, new Event('visibilitychange'))
    const panel = within(screen.getByRole('dialog'))
    expect(panel.getByText(/与当前跟进同名/)).toBeTruthy()
    expect(panel.queryByText('已验收')).toBeNull()
    expect(panel.getByText(/未归属.*Codex 3 条.*agy 2 条/)).toBeTruthy()
    const link = panel.getByRole('link', { name: 'PR #42' })
    expect(link.getAttribute('href')).toBe('https://github.com/owner/project/pull/42')
    expect(link.getAttribute('rel')).toContain('noreferrer')
    expect(document.querySelector('[src], [rel=prefetch]')).toBeNull()
    await click('待核对 1')
    expect(panel.getAllByRole('link').map(row => row.textContent)).toEqual(['PR #56'])
    await click('链接')
    expect(panel.getAllByRole('link')).toEqual([link])
    await click('查看调整方法')
    expect(panel.getByText(/默认沿用本机已有目标/).textContent).toContain('手动追加 --goal')
    expect(panel.getByText(/^tb work remember/).textContent).toBe(`tb work remember 42 --github owner/project --days 14 --codex --agy --approve ${await workPreviewApproval(data, data.items[0]!)}`)
    await click('分支')
    expect(panel.getAllByRole('link')).toHaveLength(1)
    await click('查看保存命令')
    const command = `tb work remember 56 --github owner/project --days 14 --codex --agy --approve ${await workPreviewApproval(data, data.items[1]!)}`
    expect(panel.getByText(/^tb work remember/).textContent).toBe(command)
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await click('复制保存命令')
    expect(writeText).toHaveBeenCalledExactlyOnceWith(command)
    await click('仅 PR')
    expect(panel.getByRole('link', { name: 'PR #70' })).toBeTruthy()
    fireEvent.click(panel.getByRole('checkbox', { name: '只看快照当日更新' }))
    expect(panel.queryAllByRole('link')).toHaveLength(0)
    await click('全部')
    expect(panel.getAllByRole('link')).toHaveLength(1)
    expect(request).toHaveBeenCalledTimes(1)
    await click('关闭')
    await screen.findByRole('button', { name: '查看本机线索' })
    expect(request).toHaveBeenCalledTimes(2)
    expect(write).not.toHaveBeenCalled()
    expect(cache.getQueryCache().getAll()).toHaveLength(0)
  })

  it('长 PR 标题和已保存目标仅作文本展示，链接和剪贴板都不采用其中的内容', async () => {
    render(page())
    await click('查看本机线索')
    const title = `<img src=x> $(echo test) --goal https://example.test/${'x'.repeat(180)}`
    const goal = `旧目标' $(echo test) ${'y'.repeat(60)}`
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    choose(json({ ...data, items: [{ ...data.items[0], title, goal }, { ...data.items[2], title: '核对样本' }] }))
    const panel = within(screen.getByRole('dialog'))
    expect((await panel.findByText(title)).closest('a, button')).toBeNull()
    expect(panel.getByText(goal)).toBeTruthy()
    expect(panel.queryByRole('img')).toBeNull()
    expect(panel.queryByText(/与当前跟进同名/)).toBeNull()
    expect(panel.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
      'https://github.com/owner/project/pull/42', 'https://github.com/owner/project/pull/70',
    ])
    expect(panel.queryByRole('button', { name: '复制保存命令' })).toBeNull()
    await click('查看调整方法')
    expect(writeText).not.toHaveBeenCalled()
    await click('复制保存命令')
    expect(writeText).toHaveBeenCalledExactlyOnceWith(`tb work remember 42 --github owner/project --days 14 --codex --agy --approve ${await workPreviewApproval(data, { ...data.items[0]!, title, goal })}`)
    expect(request).toHaveBeenCalledTimes(1)
    expect(write).not.toHaveBeenCalled()
  })

  it('仅 PR 时不把未选择的索引计为零，更换文件会清除已展开的命令', async () => {
    render(page())
    await click('查看本机线索')
    const onlyPulls = { ...data, sources: [], unmatched: { codex: 0, agy: 0 }, items: [data.items[2]] }
    choose(json(onlyPulls))
    await screen.findByText(/仅 GitHub，未读取/)
    expect(screen.queryByRole('group', { name: '按证据筛选' })).toBeNull()
    await click('查看保存命令')
    expect(screen.getByText(/首次保存用 PR-70/)).toBeTruthy()
    expect(screen.getByText(/^tb work remember/).textContent).toBe(`tb work remember 70 --github owner/project --days 14 --approve ${await workPreviewApproval({ ...data, sources: [] }, data.items[2]!)}`)
    choose(json({ ...onlyPulls, partial: true, items: [{ ...data.items[2], approval: undefined }] }))
    await screen.findByText(/不能保存/)
    expect(screen.queryByText(/^tb work remember/)).toBeNull()
    choose(json({ ...onlyPulls, items: [] }))
    await screen.findByText(/此范围内没有 PR/)
  })

  it('旧网关也能在本机预览，缺少 WebCrypto 时不提供保存命令', async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 404 }))
    vi.stubGlobal('crypto', { randomUUID: webcrypto.randomUUID.bind(webcrypto) })
    render(page())
    await click('查看本机线索')
    choose()
    await screen.findByText(/此浏览器无法核对预览/)
    expect(screen.getByText(data.repo)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '查看保存命令' })).toBeNull()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('过期且部分可见时提示范围，不提供保存命令', async () => {
    render(page())
    await click('查看本机线索')
    choose(json({ ...data, observedAt: past, partial: true, items: data.items.map(item => ({ ...item, updatedAt: past, approval: undefined })) }))
    await screen.findByText(/结果不完整.*不能保存/)
    expect(screen.getByText(/可能已过期/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /查看保存命令|查看调整方法/ })).toBeNull()
  })

  it('接受恰好 128 KiB，超限不读，拒绝损坏的 UTF-8、非法仓库、编号和额外字段，错误不回显', async () => {
    render(page())
    await click('查看本机线索')
    const bytes = new Uint8Array(128 * 1024).fill(32)
    bytes.set(json(data))
    choose(bytes)
    await screen.findByText(data.repo)
    const oversized = choose(bytes, bytes.byteLength + 1)
    expect(oversized.arrayBuffer).not.toHaveBeenCalled()
    expect(screen.queryByText(data.repo)).toBeNull()
    const malformed = json(data)
    // A permissive decoder would leave a valid goal containing a replacement character.
    malformed[malformed.indexOf(0xe6)] = 0xff
    for (const input of [
      malformed, json({ ...data, repo: 'evil/..' }), json({ ...data, repo: 'evil/repo;echo' }),
      json({ ...data, items: [{ ...data.items[0], number: '1;exit' }] }),
      json({ ...data, items: [{ ...data.items[0], title: '私人内容\n伪造命令' }] }),
      json({ ...data, title: '私人内容' }), json({ ...data, partial: true }),
    ]) {
      await act(async () => {
        choose(input)
      })
      expect(screen.getByRole('alert').textContent).toContain('无法读取快照')
      expect(document.body.textContent).not.toMatch(/私人|evil|owner\/project/)
      expect(screen.queryByRole('link')).toBeNull()
    }
  })

  it('关闭和切换登录均清空，迟到的读取不能覆盖新预览', async () => {
    const view = render(page())
    await click('查看本机线索')
    choose()
    await screen.findByText(data.repo)
    await click('关闭')
    await click('查看本机线索')
    expect(screen.queryByText(data.repo)).toBeNull()
    const pending = Promise.withResolvers<ArrayBuffer>()
    fireEvent.change(screen.getByLabelText('选择本机工作发现 JSON'), { target: { files: [{ size: 100, arrayBuffer: () => pending.promise }] } })
    await click('关闭')
    await click('查看本机线索')
    choose(json({ ...data, repo: 'owner/next' }))
    await screen.findByText('owner/next')
    await act(async () => pending.resolve(json(data).buffer))
    expect(screen.queryByText(data.repo)).toBeNull()
    view.rerender(page(2))
    expect(screen.queryByText('owner/next')).toBeNull()
    await click('查看本机线索')
    expect(screen.queryByText('owner/next')).toBeNull()
  })
})
