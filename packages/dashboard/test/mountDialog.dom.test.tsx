import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import validator from '@rjsf/validator-ajv8'
import { MemoryRouter } from 'react-router'
import type { CatalogListItem } from '@/lib/types'
import { SessionContext, type SessionState } from '@/lib/session-context'

const AMAP: CatalogListItem = {
  description: 'AMap',
  digest: 'd1',
  exportDetails: {
    actions: {
      auth: { kind: 'single', required: true },
      id: 'actions',
      kind: 'tool',
    },
  },
  exports: ['actions'],
  id: 'amap',
  nodeKinds: ['tool'],
}

const calls: Array<{ args: Record<string, unknown>, commandPath: string }> = []

vi.stubGlobal('ResizeObserver', class {
  disconnect() {}
  observe() {}
  unobserve() {}
})

vi.mock('@/lib/queries', () => ({
  useInvalidate: () => () => {},
  useIntegrationCatalog: () => ({ data: [AMAP] }),
  usePluginList: () => ({
    data: { items: [] },
    fetchNextPage: async () => {},
    hasNextPage: false,
    isFetchingNextPage: false,
  }),
  useSecretList: () => ({ data: { items: [{ name: 'shared-key' }] }, hasNextPage: false }),
  useInvoke: () => ({
    isPending: false,
    mutateAsync: async (input: { args: Record<string, unknown>, commandPath: string }) => {
      calls.push(input)
      return { json: {} }
    },
  }),
  useOAuthAuthorize: () => ({ mutate: () => {} }),
}))

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: () => {} }),
}))

vi.mock('@/components/ui/toast', () => ({ toast: { success: () => {}, info: () => {}, error: () => {} } }))

// 验证真实 RJSF 交互，但不把 Vite/RJSF 的冷转换时延计入 RTL 的断言超时。
await import('@/components/SchemaFormRenderer')
const { MountDialog } = await import('@/pages/system/forms/MountDialog')

afterEach(() => {
  cleanup()
  calls.length = 0
  vi.restoreAllMocks()
})

async function pickBuiltinTool(): Promise<void> {
  render(
    <MemoryRouter>
      <MountDialog existingPaths={[]} />
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByRole('button', { name: /挂载节点/ }))
  await waitFor(
    () => expect(screen.getByLabelText(/^path.*\*$/)).toBeDefined(),
    { timeout: 5_000 },
  )

  fireEvent.click(screen.getByRole('button', { name: 'mcp — MCP server' }))
  await waitFor(() => expect(screen.getByText('tool — plugin 工具源')).toBeDefined())
  fireEvent.click(screen.getByText('tool — plugin 工具源'))

  await waitFor(() => expect(screen.getByText('选择 plugin…')).toBeDefined())
  fireEvent.click(screen.getAllByRole('combobox')[0]!)
  await waitFor(() => expect(screen.getByText('amap')).toBeDefined())
  fireEvent.click(screen.getByText('amap'))
}

describe('高级挂载的内置凭证体验', () => {
  it('只显示 API key，提交时自动先保管凭证再挂载', async () => {
    await pickBuiltinTool()
    await waitFor(() => expect(screen.getByLabelText(/API key/)).toBeDefined())

    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).not.toContain('authRef')
    fireEvent.change(screen.getByLabelText(/^path.*\*$/), { target: { value: 'tools/amap' } })
    fireEvent.change(screen.getByLabelText(/^描述.*\*$/), { target: { value: 'AMap' } })
    fireEvent.change(screen.getByLabelText(/API key/), { target: { value: 'amap-key' } })
    fireEvent.click(screen.getByRole('button', { name: '挂载 tools/amap' }))

    await waitFor(() => expect(calls.length).toBe(2))
    expect(calls.map(call => call.commandPath)).toEqual([
      'system/secret/set',
      'system/registry/write',
    ])
    expect(calls[0]?.args).toEqual({ name: 'integration-tools%2Famap', value: 'amap-key' })
    expect(calls[1]?.args).toMatchObject({
      config: { provider: 'amap', authRef: 'integration-tools%2Famap' },
      path: 'tools/amap',
    })
  }, 15_000)

  it('schema 驱动的 MCP 字段保留条件认证与最终 wire 形状', async () => {
    render(
      <MemoryRouter>
        <MountDialog existingPaths={[]} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: /挂载节点/ }))
    fireEvent.change(await screen.findByLabelText(/^path.*\*$/), {
      target: { value: 'providers/mcp' },
    })
    fireEvent.change(screen.getByLabelText(/^描述.*\*$/), { target: { value: 'MCP' } })
    fireEvent.change(screen.getByLabelText(/^url.*\*$/), {
      target: { value: 'https://mcp.example.com/mcp' },
    })

    fireEvent.click(screen.getByRole('button', { name: '无（公开上游）' }))
    fireEvent.click(await screen.findByText('authRef — 静态凭证'))
    fireEvent.change(await screen.findByLabelText(/^authRef.*\*$/), {
      target: { value: 'mcp-token' },
    })
    fireEvent.change(screen.getByLabelText('静态 headers（每行 Name=value）'), {
      target: { value: 'X-Tenant=alpha' },
    })
    fireEvent.click(screen.getByRole('button', { name: '挂载 providers/mcp' }))

    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toMatchObject({
      commandPath: 'system/registry/write',
      args: {
        path: 'providers/mcp',
        config: {
          kind: 'mcp',
          url: 'https://mcp.example.com/mcp',
          authRef: 'mcp-token',
          headers: { 'X-Tenant': 'alpha' },
        },
      },
    })
  }, 15_000)

  it('MCP OAuth 表单可提交预注册 client id 与 secret ref', async () => {
    render(
      <MemoryRouter>
        <MountDialog existingPaths={[]} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: /挂载节点/ }))
    fireEvent.change(await screen.findByLabelText(/^path.*\*$/), {
      target: { value: 'providers/home-assistant' },
    })
    fireEvent.change(screen.getByLabelText(/^描述.*\*$/), { target: { value: 'Home Assistant' } })
    fireEvent.change(screen.getByLabelText(/^url.*\*$/), {
      target: { value: 'https://ha.example/api/mcp' },
    })

    fireEvent.click(screen.getByRole('button', { name: '无（公开上游）' }))
    fireEvent.click(await screen.findByText('oauth — 网关托管 OAuth'))
    fireEvent.change(await screen.findByLabelText(/预注册 clientId/), {
      target: { value: 'ha-client' },
    })
    fireEvent.change(screen.getByLabelText(/clientSecretRef/), {
      target: { value: 'ha-client-secret' },
    })
    fireEvent.click(screen.getByRole('button', { name: '挂载 providers/home-assistant' }))

    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toMatchObject({
      commandPath: 'system/registry/write',
      args: {
        path: 'providers/home-assistant',
        config: {
          kind: 'mcp',
          url: 'https://ha.example/api/mcp',
          auth: 'oauth',
          oauthClient: {
            clientId: 'ha-client',
            clientSecretRef: 'ha-client-secret',
          },
        },
      },
    })
  }, 15_000)
})

const gateway = 'https://gateway.example.test'
const profile = { id: 'names', name: 'test', baseUrl: gateway, sk: 'tbk_current' }
const session: SessionState = {
  active: profile, conn: profile, revision: 1, profiles: [],
  login: vi.fn(), logout: vi.fn(), removeProfile: vi.fn(), switchTo: vi.fn(),
}
const httpTools = ['list_calendars', 'find_slots', 'list_calendars'].map(name => ({
  name, description: 'private description', method: 'POST', pathTemplate: '/private',
  inputSchema: { type: 'object', properties: { name: { type: 'string' } } },
}))
const operations = ['list_calendars', 'find_slots']

async function openHttp() {
  const fetcher = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', fetcher)
  render(
    <SessionContext.Provider value={session}>
      <MemoryRouter>
        <MountDialog defaultKind="http" existingPaths={[]} />
      </MemoryRouter>
    </SessionContext.Provider>,
  )
  fireEvent.click(screen.getByRole('button', { name: /挂载节点/ }))
  fireEvent.change(await screen.findByLabelText(/^endpoint.*\*$/), { target: { value: 'https://private.example.test' } })
  fireEvent.change(screen.getByLabelText(/^tools（HttpToolDef/), { target: { value: JSON.stringify(httpTools) } })
  fireEvent.change(screen.getByLabelText(/^authRef（可空）/), { target: { value: 'existing-credential' } })
  const path = screen.getByLabelText(/^path.*\*$/) as HTMLInputElement
  expect(fetcher).not.toHaveBeenCalled()
  expect(calls).toHaveLength(0)
  return { fetcher, path }
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

describe('HTTP 名称建议', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps static HTTP choices usable without AJV runtime schema compilation under CSP', async () => {
    const matchBranch = vi.spyOn(validator, 'isValid')
    const runtime = vi.spyOn(validator, 'rawValidation')
    await openHttp()
    expect(matchBranch).not.toHaveBeenCalled()
    expect(runtime).not.toHaveBeenCalled()
  })

  it('previews just distinct operation names, then fills an empty path only on request', async () => {
    const { fetcher, path } = await openHttp()
    fetcher.mockResolvedValueOnce(Response.json({ name: 'calendar', source: 'local' }))
    click('建议名称')
    await screen.findByText('calendar')
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0]![0]).toBe(gateway + '/~assistant/name')
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({ operations })
    expect(path.value).toBe('')
    click('采用名称')
    expect(path.value).toBe('calendar')
    expect(document.activeElement).toBe(path)
    expect(calls).toHaveLength(0)
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('requires fresh consent, shows exactly what goes to the provider, and preserves a manually entered path', async () => {
    const { fetcher, path } = await openHttp()
    fireEvent.change(path, { target: { value: 'custom/path' } })
    fetcher.mockResolvedValueOnce(Response.json({ name: 'calendar', source: 'local' }))
      .mockResolvedValueOnce(Response.json({ name: 'calendar', source: 'local', reason: 'timeout' }))
      .mockResolvedValueOnce(Response.json({ name: 'calendar-tools', source: 'deepseek' }))
    click('建议名称')
    await screen.findByText('calendar')
    click('使用 DeepSeek')
    const list = screen.getByRole('list', { name: '将发送的操作名' })
    expect(within(list).getAllByRole('listitem').map(el => el.textContent)).toEqual(operations)
    const model = screen.getByLabelText('内置 DeepSeek 节点路径')
    const consent = screen.getByRole('checkbox', { name: /可能产生模型费用/ })
    const send = screen.getByRole('button', { name: '确认发送并建议名称' }) as HTMLButtonElement
    fireEvent.change(model, { target: { value: 'models/demo' } })
    expect(send.disabled).toBe(true)
    fireEvent.click(consent)
    fireEvent.change(model, { target: { value: 'models/deepseek' } })
    expect(send.disabled).toBe(true)
    expect(fetcher).toHaveBeenCalledOnce()
    fireEvent.click(consent)
    fireEvent.click(send)
    await screen.findByText(/模型请求超时/)
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]?.body))).toEqual({
      operations, deepseekPath: 'models/deepseek', allowExternal: true,
    })
    expect(send.disabled).toBe(true)
    expect(screen.getByText('calendar')).toBeTruthy()
    fireEvent.click(consent)
    fireEvent.click(send)
    await screen.findByText('calendar-tools')
    expect(screen.queryByRole('button', { name: '采用名称' })).toBeNull()
    expect(path.value).toBe('custom/path')
    expect(calls).toHaveLength(0)
  })

  it('rejects invalid definitions locally and discards a late response after a manual edit', async () => {
    const { fetcher, path } = await openHttp()
    const tools = screen.getByLabelText(/^tools（HttpToolDef/)
    fireEvent.change(tools, { target: { value: '{}' } })
    click('建议名称')
    expect(screen.getByText(/请检查 tools JSON/)).toBeTruthy()
    fireEvent.change(tools, { target: { value: JSON.stringify([{ ...httpTools[0], pathTemplate: undefined, path: '/wrong-field' }]) } })
    click('建议名称')
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('tools[0]')
    expect(alert.textContent).toContain('pathTemplate')
    expect(alert.textContent).not.toContain('/wrong-field')
    expect(fetcher).not.toHaveBeenCalled()
    fireEvent.change(tools, { target: { value: JSON.stringify(httpTools) } })
    const pending = Promise.withResolvers<Response>()
    fetcher.mockReturnValueOnce(pending.promise)
    click('建议名称')
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
    fireEvent.change(path, { target: { value: 'user-preference' } })
    expect(fetcher.mock.calls[0]![1]?.signal?.aborted).toBe(true)
    await act(async () => pending.resolve(Response.json({ name: 'calendar', source: 'local' })))
    expect(screen.queryByText('calendar')).toBeNull()
    expect(path.value).toBe('user-preference')
    expect(calls).toHaveLength(0)
  })
})
