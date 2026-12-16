import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, useLocation } from 'react-router'
import { DevicesPage } from '@/pages/system/DevicesPage'

const state = vi.hoisted(() => ({
  conn: { baseUrl: 'https://gateway.example.test', sk: 'tbk_dashboard' },
  revision: 1,
  devices: [{ path: 'device/laptop', deviceId: 'raw:laptop', kind: 'directory', online: false }],
  fetchNextPage: vi.fn(),
  refetch: vi.fn(async () => ({ isError: false })),
}))
vi.mock('@/lib/queries', () => ({
  useRegistryList: () => ({
    data: { items: state.devices }, hasNextPage: true, isFetchingNextPage: false,
    isPending: false, isError: false, isRefetching: false,
    fetchNextPage: state.fetchNextPage, refetch: state.refetch,
  }),
}))
vi.mock('@/lib/session-context', () => ({ useSession: () => ({ conn: state.conn, revision: state.revision }) }))
vi.mock('@/components/device/DeviceMailboxPanel', () => ({
  DeviceMailboxPanel: ({ targets }: { targets: unknown[] }) => <div data-testid="mailbox">{JSON.stringify(targets)}</div>,
}))
function Location() {
  return <output data-testid="location">{useLocation().search}</output>
}
function page(url = '/manage/devices') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <DevicesPage />
      <Location />
    </MemoryRouter>,
  )
}
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  state.conn.baseUrl = 'https://gateway.example.test'
})

describe('设备工作台', () => {
  it('首屏保留离线设备、工具入口与分页，按真实 deviceId 传递邮箱目标', () => {
    page()
    expect(screen.getByLabelText('已加载设备摘要').textContent).toBe('已加载 1 台 · 在线 0 · 疑似失联 0 · 离线 1')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('link', { name: '打开 device/laptop' }).getAttribute('href')).toBe('/nodes/device/laptop?tab=invoke')
    expect(screen.getByTestId('mailbox').textContent).toContain('raw:laptop')
    fireEvent.click(screen.getByRole('button', { name: /加载下一页/ }))
    expect(state.fetchNextPage).toHaveBeenCalledOnce()
  })
  it('深链接打开连接流程，关闭保留其他查询参数，连接命令不包含 SK', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    page('/manage/devices?connect=1&view=all')
    expect(screen.getByRole('dialog', { name: '连接设备' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText('设备码'))
    fireEvent.click(screen.getByRole('button', { name: '复制连接命令' }))
    await screen.findByText('已复制')
    expect(writeText).toHaveBeenCalledWith('tb connect https://gateway.example.test --pair')
    expect(screen.getByText('tb connect https://gateway.example.test --pair')).toBeTruthy()
    expect(screen.getByRole('dialog').textContent).not.toContain(state.conn.sk)
    fireEvent.change(screen.getByLabelText('设备码'), { target: { value: 'M7KF-W2QP' } })
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByTestId('location').textContent).toBe('?view=all')
    fireEvent.click(screen.getByRole('button', { name: '连接设备' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect((screen.getByLabelText('设备码') as HTMLInputElement).value).toBe('')
  })
  it('空态提供可操作的首次接入引导', () => {
    const devices = state.devices
    state.devices = []
    page()
    state.devices = devices
    fireEvent.click(screen.getByRole('button', { name: '连接第一台设备' }))
    expect(screen.getByRole('dialog', { name: '连接设备' })).toBeTruthy()
  })
  it('仅主动展开后提供任意命令的申请示例，默认复制仍然只注册', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    page('/manage/devices?connect=1')
    expect(screen.queryByRole('button', { name: '复制任意命令申请' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '申请 Shell 或目录访问' }))
    expect(screen.getByText(/以 root 运行将允许远程管理整台机器/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '复制任意命令申请' }))
    await screen.findByText('已复制')
    expect(writeText).toHaveBeenCalledWith('tb connect https://gateway.example.test --pair --allow \'*\'')
    fireEvent.click(screen.getByRole('button', { name: '复制连接命令' }))
    expect(writeText).toHaveBeenLastCalledWith('tb connect https://gateway.example.test --pair')
    expect((screen.getByLabelText('设备码') as HTMLInputElement).value).toBe('')
  })
})

const requestId = '71aa4938-6234-4183-b6ef-e2889a20e29a'
const userCode = 'M7KF-W2QP'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function review(status: string, extra = {}) {
  return json({
    requestId, deviceId: 'macbook', status,
    expiresAt: new Date(Date.now() + 300_000).toISOString(), ...extra,
  })
}

function submit(code = 'm7kfw2qp') {
  fireEvent.change(screen.getByLabelText('设备码'), { target: { value: code } })
  fireEvent.click(screen.getByRole('button', { name: '查看申请' }))
}

describe('设备配对审批', () => {
  const privileged = {
    runAs: 'root', shell: { allow: ['*'] },
    fs: { roots: ['/srv/project one', '/srv/' + 'ab'.repeat(200) + '/项目'], readOnly: true },
  }

  it('完整呈现 root 请求和只读目录，逐项核对后才把原权限回传审批', async () => {
    const request = { deviceId: 'sg-vps', access: privileged, ttlSeconds: 600 }
    const fetcher = vi.fn().mockResolvedValueOnce(review('pending', request)).mockResolvedValueOnce(review('approved', request))
    vi.stubGlobal('fetch', fetcher)
    page('/manage/devices?connect=1')
    submit()
    const approve = await screen.findByRole('button', { name: '批准配对' }) as HTMLButtonElement
    expect(screen.getByText('root（设备自报）')).toBeTruthy()
    expect(screen.getByText('任意命令')).toBeTruthy()
    expect(screen.getByText('只读目录')).toBeTruthy()
    expect(screen.getByText('10 分钟')).toBeTruthy()
    for (const path of privileged.fs.roots) expect(screen.getByText(path).textContent).toBe(path)
    expect(screen.getByRole('alert').textContent).toContain('完全控制这台设备')
    expect(screen.getByRole('alert').textContent).toContain('只读设置不限制 Shell')
    expect(screen.queryByText(/不会自动共享文件或命令/)).toBeNull()
    expect(approve.disabled).toBe(true)
    fireEvent.click(approve)
    expect(fetcher).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('checkbox', { name: /确认开放上述权限/ }))
    expect(approve.disabled).toBe(false)
    fireEvent.click(approve)
    await screen.findByText(/等待设备领取凭据/)
    expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({ userCode, requestId, access: privileged })
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByText('任意命令')).toBeTruthy()
  })

  it('普通用户的白名单和读写路径分别列出，拒绝不要求勾选或携带权限', async () => {
    const request = { access: { runAs: 'user', shell: { allow: ['git', 'ls'] }, fs: { roots: ['/srv/repo'], readOnly: false } } }
    const fetcher = vi.fn().mockResolvedValueOnce(review('pending', request)).mockResolvedValueOnce(review('denied', request))
    vi.stubGlobal('fetch', fetcher)
    page('/manage/devices?connect=1')
    submit()
    await screen.findByText('普通用户（设备自报）')
    expect(screen.getByText('读写目录')).toBeTruthy()
    expect(screen.getByText('/srv/repo')).toBeTruthy()
    expect(screen.getByText('git')).toBeTruthy()
    expect(screen.getByText('ls')).toBeTruthy()
    expect(screen.queryByText('任意命令')).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('修改或删除文件')
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    await screen.findByText(/已拒绝配对/)
    expect(fetcher.mock.calls[1]![0]).toBe(state.conn.baseUrl + '/~device/pair/deny')
    expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({ userCode, requestId })
  })

  it('即使重复输入同一个设备码也不会沿用上次勾选的权限', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(review('pending', { access: privileged }))
      .mockResolvedValueOnce(review('pending', { access: { runAs: 'user', fs: privileged.fs } }))
    vi.stubGlobal('fetch', fetcher)
    page('/manage/devices?connect=1')
    submit()
    fireEvent.click(await screen.findByRole('checkbox', { name: /确认开放上述权限/ }))
    fireEvent.click(screen.getByRole('button', { name: '重新输入' }))
    submit()
    await screen.findByText('未开放')
    expect((screen.getByRole('button', { name: '批准配对' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('alert').textContent).not.toContain('Shell')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('用短码读取，确认后才按精确申请批准，已领取与在线分开反馈', async () => {
    const persist = vi.fn()
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: persist })
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: persist })
    const fetcher = vi.fn()
      .mockResolvedValueOnce(review('pending', { ttlSeconds: 7200 }))
      .mockResolvedValueOnce(review('approved', { ttlSeconds: 7200 }))
      .mockResolvedValueOnce(review('consumed', { ttlSeconds: 7200 }))
    vi.stubGlobal('fetch', fetcher)
    page('/manage/devices?connect=1&view=all')
    expect(fetcher).not.toHaveBeenCalled()
    submit()
    const approve = await screen.findByRole('button', { name: '批准配对' })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(screen.getByText('device/macbook')).toBeTruthy()
    expect(screen.getByText('2 小时')).toBeTruthy()
    expect(screen.getByText(userCode)).toBeTruthy()
    // The approval button is committed before the effect moves focus to the warning.
    const warning = screen.getByText(/只批准你自己发起的配对/)
    await waitFor(() => expect(document.activeElement).toBe(warning))
    expect(screen.getByText(/不会自动共享文件或命令/)).toBeTruthy()
    fireEvent.click(approve)
    await screen.findByText(/等待设备领取凭据/)
    expect(screen.queryByRole('button', { name: '批准配对' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '查询状态' }))
    await screen.findByText(/设备已领取凭据/)
    expect(screen.queryByText(userCode)).toBeNull()
    expect(screen.getByTestId('location').textContent).toBe('?connect=1&view=all')
    expect(persist).not.toHaveBeenCalled()
    expect(fetcher.mock.calls.map(([url, init]) => {
      expect(init.method).toBe('POST')
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer ' + state.conn.sk)
      return [url, JSON.parse(init.body)]
    })).toEqual([
      [state.conn.baseUrl + '/~device/pair/inspect', { userCode }],
      [state.conn.baseUrl + '/~device/pair/approve', { userCode, requestId }],
      [state.conn.baseUrl + '/~device/pair/inspect', { userCode }],
    ])
    fireEvent.click(screen.getByRole('button', { name: '设备列表' }))
    expect(state.refetch).toHaveBeenCalledOnce()
    expect(screen.getByTestId('location').textContent).toBe('?view=all')
  })

  it('未指定期限时提示长期，拒绝后可继续处理新码', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(review('pending')).mockResolvedValueOnce(review('denied'))
    vi.stubGlobal('fetch', fetcher)
    page('/manage/devices?connect=1')
    submit(userCode)
    await screen.findByText('长期有效，直至撤销')
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    await screen.findByText(/已拒绝配对/)
    expect(fetcher.mock.calls[1]![0]).toBe(state.conn.baseUrl + '/~device/pair/deny')
    expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({ userCode, requestId })
    fireEvent.click(screen.getByRole('button', { name: '继续配对' }))
    expect((screen.getByLabelText('设备码') as HTMLInputElement).value).toBe('')
  })

  it('审批结果不确定时保留短码并要求重新查询，禁止直接重发', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(review('pending')).mockRejectedValueOnce(new Error('lost response')).mockResolvedValueOnce(review('approved'))
    vi.stubGlobal('fetch', fetcher)
    page('/manage/devices?connect=1')
    submit(userCode)
    const approve = await screen.findByRole('button', { name: '批准配对' })
    fireEvent.click(approve)
    fireEvent.click(approve)
    await screen.findByText(/暂时无法确认操作结果/)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: '批准配对' })).toBeNull()
    expect((screen.getByLabelText('设备码') as HTMLInputElement).value).toBe(userCode)
    fireEvent.click(screen.getByRole('button', { name: '查看申请' }))
    await screen.findByText(/等待设备领取凭据/)
    expect(fetcher.mock.calls[2]![0]).toBe(state.conn.baseUrl + '/~device/pair/inspect')
  })

  it.each([
    ['permission_denied', 403, '需要 system/sk 管理权限'],
    ['not_found', 404, '设备码无效或已过期'],
    ['conflict', 409, '设备名已被占用'],
    ['rate_limited', 429, '请求过于频繁'],
  ])('仅按错误码展示恢复步骤，不回显上游消息 %s', async (code, status, message) => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ code, message: 'unsafe ' + userCode, retryable: false }, status))
    vi.stubGlobal('fetch', fetcher)
    page('/manage/devices?connect=1')
    submit()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(message)
    expect(alert.textContent).not.toContain(userCode)
    expect(screen.queryByRole('button', { name: '批准配对' })).toBeNull()
  })

  it('输入格式不正确时保留输入和焦点，不发送短码', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    page('/manage/devices?connect=1')
    submit('M7KF')
    await screen.findByText(/请检查设备码/)
    const input = screen.getByLabelText('设备码') as HTMLInputElement
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('M7KF')
    expect(fetcher).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: userCode } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('短码过期后不能提交审批', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(review('pending', { expiresAt: new Date(0).toISOString() })))
    page('/manage/devices?connect=1')
    submit()
    await screen.findByText(/申请已过期/)
    expect(screen.queryByRole('button', { name: '批准配对' })).toBeNull()
  })

  it('切换连接后旧配对信息不保留', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(review('pending', { access: privileged })))
    const { rerender } = page('/manage/devices?connect=1')
    submit(userCode)
    fireEvent.click(await screen.findByRole('checkbox', { name: /确认开放上述权限/ }))
    state.revision++
    rerender(
      <MemoryRouter>
        <DevicesPage />
        <Location />
      </MemoryRouter>,
    )
    expect(screen.queryByRole('button', { name: '批准配对' })).toBeNull()
    expect(screen.queryByText('任意命令')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect((screen.getByLabelText('设备码') as HTMLInputElement).value).toBe('')
  })

  it('非 HTTPS 外部网关不展示配对命令或提交入口', () => {
    state.conn.baseUrl = 'http://insecure.example.test'
    page('/manage/devices?connect=1')
    expect(screen.getByRole('alert').textContent).toContain('HTTPS')
    expect(screen.queryByLabelText('设备码')).toBeNull()
    expect(screen.queryByText(/tb connect/)).toBeNull()
  })
})

describe('Linux 一键接入', () => {
  const inviteCode = 'z'.repeat(43)
  const invite = () => json({ userCode, inviteCode, expiresAt: new Date(Date.now() + 300_000).toISOString() })
  function button(name: string) {
    return screen.getByRole('button', { name }) as HTMLButtonElement
  }
  function start() {
    const view = page('/manage/devices?view=all')
    fireEvent.click(button('添加 Linux 设备'))
    expect(document.activeElement).toBe(screen.getByLabelText('设备名称'))
    fireEvent.change(screen.getByLabelText('设备名称'), { target: { value: 'sg-vps' } })
    return view
  }

  it('主动生成普通用户长期注册命令，单独复制，不在页面、URL 或存储保留命令和设备码', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const persist = vi.fn()
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: persist })
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: persist })
    const fetcher = vi.fn().mockResolvedValueOnce(invite())
    vi.stubGlobal('fetch', fetcher)
    start()
    expect(button('长期 · systemd').getAttribute('aria-pressed')).toBe('true')
    expect(button('仅注册').getAttribute('aria-pressed')).toBe('true')
    expect(fetcher).not.toHaveBeenCalled()
    fireEvent.click(button('生成接入命令'))
    const copy = await screen.findByRole('button', { name: '复制接入命令' })
    expect(fetcher).toHaveBeenCalledOnce()
    const [url, init] = fetcher.mock.calls[0]!
    expect(url).toBe(state.conn.baseUrl + '/~device/pair/invite')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ deviceId: 'sg-vps', runAs: 'user' })
    expect(writeText).not.toHaveBeenCalled()
    fireEvent.click(copy)
    await screen.findByText(/已复制，请粘贴/)
    const command = writeText.mock.calls[0]![0]
    expect(command).toContain(inviteCode)
    expect(command).toContain(state.conn.baseUrl)
    expect(command).not.toContain(state.conn.sk)
    expect(command).not.toContain(userCode)
    expect(command).not.toContain('--allow')
    expect(command).not.toContain('--ttl')
    expect(document.body.innerHTML).not.toContain(inviteCode)
    expect(document.body.innerHTML).not.toContain(userCode)
    expect(screen.getByTestId('location').textContent).toBe('?view=all')
    expect(persist).not.toHaveBeenCalled()
    fireEvent.click(button('关闭'))
    fireEvent.click(button('添加 Linux 设备'))
    expect(screen.queryByRole('button', { name: '复制接入命令' })).toBeNull()
    expect((screen.getByLabelText('设备名称') as HTMLInputElement).value).toBe('')
  })

  it('完全命令权限须二次确认，变更运行身份或期限清除确认，前台凭据只给两小时', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(invite())
    vi.stubGlobal('fetch', fetcher)
    start()
    fireEvent.click(button('完全命令权限'))
    const generate = button('生成接入命令')
    expect(generate.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'))
    expect(generate.disabled).toBe(false)
    fireEvent.click(button('root'))
    expect(generate.disabled).toBe(true)
    expect(screen.getByRole('alert').textContent).toContain('完全控制整台设备')
    fireEvent.click(screen.getByRole('checkbox', { name: /root/ }))
    fireEvent.click(button('临时 · 前台'))
    expect(generate.disabled).toBe(true)
    fireEvent.click(generate)
    expect(fetcher).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(generate)
    await screen.findByRole('button', { name: '复制接入命令' })
    expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual({
      deviceId: 'sg-vps', runAs: 'root', allow: ['*'], ttlSeconds: 7200,
    })
  })

  it('领取后清除命令，列表里同名设备有新鲜心跳才报告接入完成', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(invite()).mockResolvedValueOnce(review('consumed', { deviceId: 'sg-vps' }))
    vi.stubGlobal('fetch', fetcher)
    const registry = (lastSeenAt: string) => ({
      isError: false,
      data: { pages: [{ items: [{ kind: 'directory', path: 'device/sg-vps', online: true, lastSeenAt }] }] },
    })
    state.refetch.mockResolvedValueOnce(registry(new Date(0).toISOString())).mockResolvedValueOnce(registry(new Date().toISOString()))
    start()
    fireEvent.click(button('生成接入命令'))
    fireEvent.click(await screen.findByRole('button', { name: '查询状态' }))
    await screen.findByText(/设备已领取凭据，尚未确认在线/)
    expect(screen.queryByRole('button', { name: '复制接入命令' })).toBeNull()
    expect(fetcher.mock.calls[1]![0]).toBe(state.conn.baseUrl + '/~device/pair/inspect')
    expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({ userCode })
    await waitFor(() => expect(state.refetch).toHaveBeenCalledOnce())
    expect(screen.queryByText(/接入完成/)).toBeNull()
    fireEvent.click(button('查询状态'))
    await screen.findByText(/接入完成，设备已在线/)
    expect(state.refetch).toHaveBeenCalledTimes(2)
    expect(fetcher).toHaveBeenCalledTimes(2)
    fireEvent.click(button('完成'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('恢复页面时清除过期命令，禁止继续复制或查询', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(invite())
    vi.stubGlobal('fetch', fetcher)
    start()
    fireEvent.click(button('生成接入命令'))
    await screen.findByRole('button', { name: '复制接入命令' })
    const time = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301_000)
    try {
      fireEvent(document, new Event('visibilitychange'))
      expect(screen.getByRole('alert').textContent).toContain('接入命令已过期')
      expect(screen.queryByRole('button', { name: '复制接入命令' })).toBeNull()
      expect(screen.queryByRole('button', { name: '查询状态' })).toBeNull()
      expect(fetcher).toHaveBeenCalledOnce()
    } finally {
      time.mockRestore()
    }
  })

  it('自动查询只发送短码，网关判定失效后清除命令并停止轮询', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(invite())
      .mockResolvedValueOnce(review('approved', { deviceId: 'sg-vps' }))
      .mockResolvedValueOnce(json({ code: 'not_found', message: userCode, retryable: false }, 404))
    vi.stubGlobal('fetch', fetcher)
    start()
    vi.useFakeTimers()
    try {
      await act(async () => {
        fireEvent.click(button('生成接入命令'))
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(button('复制接入命令')).toBe(document.activeElement)
      expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({ userCode })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(screen.getByRole('alert').textContent).toContain('接入命令已失效')
      expect(document.body.innerHTML).not.toContain(userCode)
      expect(screen.queryByRole('button', { name: '复制接入命令' })).toBeNull()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000)
      })
      expect(fetcher).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('切换连接会中止生成，迟到的响应不会出现在新连接', async () => {
    let respond!: (value: Response) => void
    const fetcher = vi.fn().mockReturnValue(new Promise<Response>((resolve) => {
      respond = resolve
    }))
    vi.stubGlobal('fetch', fetcher)
    const { rerender } = start()
    fireEvent.click(button('生成接入命令'))
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
    const signal = fetcher.mock.calls[0]![1].signal
    state.revision++
    rerender(
      <MemoryRouter>
        <DevicesPage />
        <Location />
      </MemoryRouter>,
    )
    expect(signal.aborted).toBe(true)
    await act(async () => {
      respond(invite())
    })
    expect(screen.queryByRole('button', { name: '复制接入命令' })).toBeNull()
    expect((screen.getByLabelText('设备名称') as HTMLInputElement).value).toBe('')
  })

  it('校验设备名，拒绝回显网关错误，保留手动审批入口', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ code: 'permission_denied', message: inviteCode, retryable: false }, 403))
    vi.stubGlobal('fetch', fetcher)
    start()
    const field = screen.getByLabelText('设备名称')
    fireEvent.change(field, { target: { value: 'wrong/name' } })
    expect(button('生成接入命令').disabled).toBe(true)
    fireEvent.change(field, { target: { value: 'sg-vps' } })
    fireEvent.click(button('生成接入命令'))
    expect((await screen.findByRole('alert')).textContent).toContain('需要 system/sk 管理权限')
    expect(document.body.innerHTML).not.toContain(inviteCode)
    fireEvent.click(button('用设备码审批'))
    expect(document.activeElement).toBe(screen.getByLabelText('设备码'))
    expect(screen.getByTestId('location').textContent).toBe('?view=all&connect=1')
  })
})
