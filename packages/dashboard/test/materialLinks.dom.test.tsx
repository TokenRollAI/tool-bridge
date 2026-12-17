import type { WorkspaceLink, WorkspaceLinks } from '@tool-bridge/sdk/client'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MaterialLinks } from '@/components/workspace-builder/MaterialLinks'
import { SessionContext, type SessionState } from '@/lib/session-context'

const profile = { id: 'a', name: 'a', baseUrl: 'https://example.test', sk: 'tbk_current' }
const session: SessionState = {
  active: profile, conn: profile, revision: 1, profiles: [],
  login: vi.fn(), logout: vi.fn(), removeProfile: vi.fn(), switchTo: vi.fn(),
}
const id = crypto.randomUUID()
const owner = crypto.randomUUID()
const now = new Date().toISOString()
const left = { uri: 'context://notes/spec', path: 'team/notes', sourceId: 'a'.repeat(64), version: 'spec-v1' }
const right = { uri: 'context://notes/Report', path: left.path, sourceId: 'b'.repeat(64), version: 'report-v2' }
const proposal: WorkspaceLink = { id, left, right, proposedAt: now, proposedBy: owner, status: 'proposed' }
const confirmed: WorkspaceLink = { ...proposal, confirmedAt: now, confirmedBy: owner, status: 'confirmed' }
const empty: WorkspaceLinks = { revision: 0, items: [], unavailable: [] }
const snapshot = { ...empty, revision: 1, items: [proposal] }
const list = '/~workspace/links/list'
const change = '/~workspace/links/change'
const resolve = '/~workspace/materials/resolve'
const fetcher = vi.fn<typeof fetch>()

function page(revision = 1) {
  return <SessionContext.Provider value={{ ...session, revision }}><MaterialLinks /></SessionContext.Provider>
}

function requests() {
  return fetcher.mock.calls.map(([url, init]) => {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + profile.sk)
    return [String(url).slice(profile.baseUrl.length), JSON.parse(String(init?.body))]
  })
}

async function click(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

function paste(label: string, value: unknown) {
  fireEvent.paste(screen.getByLabelText(label), { clipboardData: { getData: () => JSON.stringify(value) } })
}

beforeEach(() => {
  fetcher.mockReset().mockRejectedValue(new Error('Unexpected request'))
  vi.stubGlobal('fetch', fetcher)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('材料关联', () => {
  it('只在打开后读取，粘贴引用和指定条目地址可提出关联，核对双方版本后另行确认', async () => {
    const hit = { kind: 'context', name: 'notes', path: right.path, uri: right.uri, selector: 'Report' }
    for (const data of [empty, { state: 'found', partial: false, items: [hit] }, right, snapshot, left, right,
      { ...empty, revision: 2, items: [confirmed] }, { ...empty, revision: 3 }]) fetcher.mockResolvedValueOnce(Response.json(data))
    render(page())
    expect(fetcher).not.toHaveBeenCalled()
    await click('材料关联')
    await click('新建关联')
    paste('材料一', left)
    fireEvent.change(screen.getByLabelText('材料二'), { target: { value: right.uri } })
    expect(requests()).toEqual([[list, {}]])
    await click('读取材料二版本')
    await screen.findByText(right.uri)
    expect(requests()).toEqual([[list, {}], ['/~discover', { query: right.uri, exact: true }], [resolve, { uri: right.uri, path: right.path }]])
    await click('提出关联')
    await screen.findByText('待确认')
    expect(requests().at(-1)).toEqual([change, { action: 'propose', revision: 0, left, right }])
    expect(screen.queryByText('确认关联')).toBeNull()
    expect(screen.getByText('提出人 · ' + owner)).toBeDefined()
    fireEvent.click(screen.getAllByRole('button', { name: '查看来源' })[0]!)
    expect(screen.getByText(left.path, { exact: false })).toBeDefined()
    expect(screen.getByText(left.sourceId)).toBeDefined()
    await click('核对两个版本')
    await screen.findByText('两份版本均一致')
    expect(requests().slice(4)).toEqual([left, right].map(({ uri, path }) => [resolve, { uri, path }]))
    await click('确认关联')
    await screen.findByText('已确认')
    expect(screen.getByText(/确认人/).textContent).toContain(owner)
    expect(requests().at(-1)).toEqual([change, { action: 'confirm', revision: 1, id }])
    await click('解除关联')
    await click('取消')
    expect(fetcher).toHaveBeenCalledTimes(7)
    await click('解除关联')
    await click('确认解除')
    await screen.findByText(/还没有关联/)
    expect(requests().at(-1)).toEqual([change, { action: 'remove', revision: 2, id }])
    expect(fetcher).toHaveBeenCalledTimes(8)
  })

  it('敏感字段、正文、重复端点和已关联的反向组合不能写入', async () => {
    fetcher.mockResolvedValueOnce(Response.json(snapshot))
    render(page())
    await click('材料关联')
    await click('新建关联')
    for (const bad of [{ ...left, content: 'private text' }, { ...left, version: profile.sk }, { ...left, uri: 'context://notes' }]) {
      paste('材料一', bad)
      expect(screen.getByRole('alert').textContent).toContain('完整的 Context 引用')
      expect(document.body.innerHTML).not.toContain(profile.sk)
      expect(document.body.innerHTML).not.toContain('private text')
    }
    paste('材料一', right)
    paste('材料二', right)
    expect(screen.getByText(/两份不同/)).toBeDefined()
    await click('更换材料二')
    paste('材料二', left)
    expect(screen.getByText(/已有关联/)).toBeDefined()
    expect(screen.getByRole('button', { name: '提出关联' }).hasAttribute('disabled')).toBe(true)
    expect(requests()).toEqual([[list, {}]])
  })

  it('换版阻止确认，失去权限只保留关联 ID 并允许解除', async () => {
    for (const result of [snapshot, left, { ...right, version: 'changed' }, { ...empty, revision: 1, unavailable: [id] }, { ...empty, revision: 2 }]) {
      fetcher.mockResolvedValueOnce(Response.json(result))
    }
    render(page())
    await click('材料关联')
    await click('核对两个版本')
    await screen.findByText(/来源或版本已变化/)
    expect(screen.queryByText('确认关联')).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(3)
    await click('重新读取')
    await screen.findByText(id)
    for (const ref of [left, right]) expect(document.body.textContent).not.toContain(ref.uri)
    expect(screen.queryByText('核对两个版本')).toBeNull()
    await click('解除关联')
    await click('确认解除')
    await screen.findByText(/还没有关联/)
    expect(requests().slice(3)).toEqual([[list, {}], [change, { action: 'remove', id, revision: 1 }]])
  })

  it('读取失败、写冲突和回执丢失均不重试，重新读回前禁用写入', async () => {
    fetcher.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json(snapshot))
      .mockResolvedValueOnce(Response.json({ code: 'conflict', message: 'private', retryable: false }, { status: 409 }))
      .mockResolvedValueOnce(Response.json(snapshot)).mockRejectedValueOnce(new Error('lost'))
    render(page())
    await click('材料关联')
    await screen.findByText(/读取失败/)
    for (const reason of [/来源或版本已变化/, /未能确认是否保存/]) {
      await click('重新读取')
      await click('解除关联')
      await click('确认解除')
      await screen.findByText(reason)
      expect(screen.queryByText('解除关联')).toBeNull()
      expect(screen.queryByText('新建关联')).toBeNull()
      expect(document.body.innerHTML).not.toContain('private')
    }
    expect(requests().map(([route]) => route)).toEqual([list, list, change, list, change])
  })

  it('关闭或切换身份中止在途读取并清空来源与草稿', async () => {
    const late = Promise.withResolvers<Response>()
    fetcher.mockReturnValueOnce(late.promise).mockResolvedValueOnce(Response.json(empty)).mockResolvedValueOnce(Response.json(empty))
    const view = render(page())
    await click('材料关联')
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
    await click('关闭')
    expect(fetcher.mock.calls[0]![1]?.signal?.aborted).toBe(true)
    await click('材料关联')
    await click('新建关联')
    paste('材料一', left)
    await act(async () => late.resolve(Response.json(snapshot)))
    expect(screen.queryByText(right.uri)).toBeNull()
    view.rerender(page(2))
    expect(screen.queryByRole('dialog')).toBeNull()
    await click('材料关联')
    await screen.findByText(/还没有关联/)
    expect(screen.queryByText(left.uri)).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
})
