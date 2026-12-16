import { ArrowRight, CheckCheck, ChevronRight, CircleCheck, CircleDashed, CircleOff, CircleX, Clock3, Inbox, RefreshCw, ScanSearch, Search, Send, UsersRound, X } from 'lucide-react'
import { Alert, InputGroup, InputGroupAddon, InputGroupInput, SegmentedControl, Spinner } from '@tokenroll/juice/primitives'
import { lazy, memo, Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { skipToken, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { isSensitiveWorkspaceText, pairingOrigin } from '@tool-bridge/sdk/client'
import { Link, useLocation } from 'react-router'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { collaborationError } from '@/components/collaboration/shared'
import { PageHeader } from '@/components/PageHeader'
import { ApiError, withClient } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { Surface } from '@/components/ui/card'
import { useKeyBase } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { filterInbox, type InboxView, inboxViews, reviewKey, reviewLimit, setReviewed } from './inboxFilters'
import { type Box, type TaskItem, taskViews } from './tasks'

const WorkBoard = lazy(() => import('./WorkBoard'))

function useBox(box: Box, enabled: boolean, clearInboxState: () => void) {
  const conn = useConn()
  const cache = useQueryClient()
  const prefix = [...useKeyBase(), 'collaboration-list', 'workbench']
  const queryKey = [...prefix, box]
  const query = useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const page = await withClient(conn, client => client.tasks.list({
        // Keep initial reads small. An explicit request for older tasks can use a full page.
        box, ...(pageParam ? { cursor: pageParam, limit: 100 } : { limit: 25 }),
      }, { signal })).catch((error) => {
        // 权限错误后即使重试断网，也不能重新显示旧页或沿用旧游标。
        if (!signal.aborted && error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          if (error.status === 401) {
            // 同时翻两箱时，另一箱的在途响应也可能带回合并前的旧页。
            void cache.cancelQueries({ queryKey: [...prefix, box === 'sent' ? 'inbox' : 'sent'] })
          }
          cache.setQueriesData({ queryKey: error.status === 401 ? prefix : queryKey }, () => ({ pages: [], pageParams: [] }))
          clearInboxState()
        }
        throw error
      })
      // 返回工作台时复用已翻过的页，不保留报告和项目材料。
      return { cursor: page.cursor, items: page.items.map(({ id, instruction, state, to, updatedAt }) => ({ id, instruction, state, to, updatedAt })) }
    },
    // 只检查本次翻页链，后台从头重取时也不会重复请求同一游标。
    getNextPageParam: (page, _pages, _param, params) => page.cursor && !params.includes(page.cursor) ? page.cursor : undefined,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
  })
  const items = useMemo(() => query.data?.pages.flatMap(page => page.items) ?? [], [query.data])
  return {
    name: box === 'sent' ? '发件箱' : '收件箱',
    items,
    more: query.hasNextPage,
    repeatedCursor: !!query.data?.pages.at(-1)?.cursor && !query.hasNextPage,
    restart: () => cache.resetQueries({ queryKey, exact: true }),
    unauthorized: query.error instanceof ApiError && query.error.status === 401,
    query,
  }
}

const icons = {
  needs_review: ScanSearch, declined: CircleX, expired: Clock3, cancelled: CircleOff,
  claimed: CircleDashed, completed: CircleCheck, pending: Inbox,
}
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

type TaskLinkProps = {
  checked: boolean
  item: TaskItem
  onReview: (key: string, checked: boolean) => void
  remember: (id: string, top: number) => void
  restoreTop?: number
  view: InboxView
}

const TaskLink = memo(function TaskLink({ item, checked, onReview, remember, restoreTop, view }: TaskLinkProps) {
  const key = reviewKey(item)
  const { task, box, label, next, priority } = item
  const Icon = icons[task.state]
  const link = useRef<HTMLAnchorElement>(null)
  useLayoutEffect(() => {
    const row = link.current
    if (restoreTop === undefined || !row) return
    row.focus({ preventScroll: true })
    const main = row.closest('main')
    if (main) main.scrollTop += row.getBoundingClientRect().top - restoreTop
    row.scrollIntoView({ block: 'nearest' })
  }, [restoreTop])

  return (
    <li className="flex min-w-0 items-center">
      <Link
        className="group grid min-h-16 min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 px-3 py-2 text-xs transition-colors hover:bg-muted/65 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none md:grid-cols-[5rem_minmax(0,1fr)_auto_1rem] md:px-4"
        id={`workbench-task-${task.id}`}
        onClick={event => remember(task.id, event.currentTarget.getBoundingClientRect().top)}
        ref={link}
        to={`/collaboration?box=${box}&task=${task.id}`}
      >
        <span className={cn('flex items-center gap-1.5 font-medium', priority === 0 || priority === 2 ? 'text-signal' : priority === 1 ? 'text-warn' : 'text-muted-foreground')}>
          <Icon className="size-4" />
          {label}
        </span>
        <span className="col-span-2 min-w-0 md:col-span-1">
          <span className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere] md:block md:truncate" dir="auto">{task.instruction}</span>
          <span className="mt-1 flex min-w-0 items-center gap-2 text-muted-foreground">
            <span className="shrink-0">{box === 'inbox' ? '收到' : '发出'}</span>
            <span className="truncate font-mono" title={task.to}>{task.to}</span>
            <time className="shrink-0 tabular-nums" dateTime={task.updatedAt}>{dateFormat.format(new Date(task.updatedAt))}</time>
          </span>
        </span>
        <span className="col-start-2 row-start-1 flex items-center justify-end gap-1 text-right text-muted-foreground group-hover:text-foreground md:col-start-auto md:row-start-auto">
          {checked ? '已核对' : next}
          <ChevronRight className="size-3.5 shrink-0 md:hidden" />
        </span>
        <ChevronRight className="hidden size-4 text-muted-foreground group-hover:text-foreground md:block" />
      </Link>
      {key && (
        <Button
          aria-describedby={`workbench-task-${task.id}`}
          className="mr-1 min-h-9 shrink-0 px-2! text-xs! text-muted-foreground md:mr-2"
          onClick={(event) => {
            if (view !== 'all') {
              const row = event.currentTarget.closest('li')
              const nextRow = row?.nextElementSibling ?? row?.previousElementSibling
              const target = nextRow?.querySelector('button') ?? nextRow?.querySelector('a') ?? row?.closest<HTMLElement>('[role="tabpanel"]')
              target?.focus({ preventScroll: true })
            }
            onReview(key, !checked)
          }}
          size="sm"
          title={checked ? '恢复到本窗口的待处理' : '仅从本窗口的待处理移出，不改变委托状态'}
          variant="ghost"
        >
          {checked ? '恢复待处理' : '标为已核对'}
        </Button>
      )}
    </li>
  )
})

function TaskSearch({ search, onChange }: { onChange: (value: string) => void, search: string }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <InputGroup className="lg:max-w-72">
      <InputGroupAddon><Search aria-hidden="true" className="size-4" /></InputGroupAddon>
      <InputGroupInput
        aria-label="搜索委托"
        autoComplete="off"
        className="text-base! sm:text-sm!"
        maxLength={256}
        onChange={event => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) onChange('')
        }}
        placeholder="搜索委托内容、Agent 或任务 ID"
        ref={input}
        spellCheck={false}
        value={search}
      />
      {search && (
        <InputGroupAddon>
          <Button
            aria-label="清空委托搜索"
            className="min-h-9 min-w-9"
            onClick={() => {
              onChange('')
              input.current?.focus()
            }}
            size="icon-sm"
            variant="ghost"
          >
            <X />
          </Button>
        </InputGroupAddon>
      )}
    </InputGroup>
  )
}

function StartHere() {
  return (
    <Surface as="section" className="rounded-lg!" padding="lg" variant="flat">
      <h2 className="text-base font-semibold">从第一个管理者开始</h2>
      <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">
        当前连接还没有委托。在终端运行
        {' '}
        <code className="font-mono text-[13px] text-foreground">tb workspace init manager</code>
        {' '}
        新建管理者目录，再到工作空间选择资源。
      </p>
      <Button asChild className="mt-4 min-h-10" size="sm" variant="outline">
        <Link to="/workspace">
          打开工作空间
          <ArrowRight />
        </Link>
      </Button>
    </Surface>
  )
}

type Position = { id?: string, search: string, top?: number, view: InboxView }

function useInboxState(sk: string) {
  const cache = useQueryClient()
  // WorkspacePage 按 useKeyBase 重挂载，SessionProvider 在身份变化时清空缓存。
  const base = useKeyBase()
  const [keys] = useState(() => ({
    reviews: [...base, 'workbench-reviews'],
    position: [...base, 'workbench-position'],
  }))
  const locationKey = useLocation().key
  const returnKey = useMemo(() => [...keys.position, locationKey], [keys, locationKey])
  const [position, setPosition] = useState<Position>(() => cache.getQueryData<Position>(returnKey) ?? { view: 'attention', search: '' })
  const { data } = useQuery<string[]>({
    queryKey: keys.reviews, queryFn: skipToken, initialData: [], gcTime: Infinity,
  })
  const reviewed = useMemo(() => new Set(data), [data])
  const onReview = useCallback((key: string, checked: boolean) => {
    cache.setQueryData<string[]>(keys.reviews, previous => setReviewed(previous ?? [], key, checked))
  }, [cache, keys])
  // 搜索时复用仍匹配的行，点开详情时才读取最新筛选条件。
  const latestPosition = useRef(position)
  const remember = useCallback((id: string, top: number) => {
    const { view, search } = latestPosition.current
    cache.setQueryData<Position>(returnKey, { view, search: isSensitiveWorkspaceText(search, sk) ? '' : search, id, top })
  }, [cache, returnKey, sk])
  function change(view: InboxView, search: string) {
    if (latestPosition.current.id) cache.removeQueries({ queryKey: returnKey, exact: true })
    const next = { view, search }
    latestPosition.current = next
    setPosition(next)
  }
  const clearInboxState = useCallback(() => {
    // 搜索和核对跨两箱合并，任一箱失权都要清除当前身份的所有历史位置。
    cache.removeQueries({ queryKey: keys.position })
    cache.setQueryData<string[]>(keys.reviews, [])
    const initial: Position = { view: 'attention', search: '' }
    latestPosition.current = initial
    setPosition(initial)
  }, [cache, keys])
  return { position, reviewed, onReview, remember, change, clearInboxState }
}

export function TaskInbox() {
  const conn = useConn()
  const unavailable = !conn.sk.trim()
    ? '切换到带访问密钥的连接后可查看委托。'
    : !pairingOrigin(conn.baseUrl) ? '请连接 HTTPS 网关根地址，本机回环地址可使用 HTTP。' : undefined
  const { position, reviewed, onReview, remember, change, clearInboxState } = useInboxState(conn.sk)
  const [mode, setMode] = useState<'tasks' | 'goals'>('tasks')
  const sent = useBox('sent', !unavailable && mode === 'tasks', clearInboxState)
  const inbox = useBox('inbox', !unavailable && mode === 'tasks', clearInboxState)
  const boxes = [sent, inbox]
  const unauthorized = boxes.find(box => box.unauthorized)
  const missingSent = sent.more || sent.repeatedCursor || sent.query.isError || sent.query.isPending
  const missingInbox = inbox.more || inbox.repeatedCursor || inbox.query.isError || inbox.query.isPending
  const rows = useMemo(() => taskViews(sent.items, inbox.items, {
    sent: missingSent, inbox: missingInbox,
  }), [sent.items, inbox.items, missingSent, missingInbox])
  const { view, search } = position
  const searching = !!search.trim()
  const filtered = useMemo(() => filterInbox(rows, search, reviewed), [rows, search, reviewed])
  const loadable = boxes.filter(box => box.more && !box.query.isError)
  function refresh() {
    boxes.forEach(({ query }) => void query.refetch())
  }
  const remaining = boxes.filter(box => box.more).map(box => box.name).join('、')
  const incomplete = boxes.some(({ query, repeatedCursor }) => query.isError || query.isPending || query.isRefetching || repeatedCursor)
  const partial = !!remaining || incomplete
  const busy = boxes.some(({ query }) => query.isFetching)
  const empty = !partial && rows.all.length === 0
  const preview = !searching && view === 'attention' && !rows.attention.length && rows.all.length > 0
  const visible = preview ? rows.all.slice(0, 3) : filtered[view]

  const heading = (
    <PageHeader
      actions={!unavailable && (
        <>
          {mode === 'tasks' && (
            <Button aria-label="刷新委托" className="min-h-9 min-w-9" disabled={busy} onClick={refresh} size="icon-sm" title="刷新委托" variant="ghost">
              <RefreshCw className={busy ? 'motion-safe:animate-spin' : ''} />
            </Button>
          )}
          <Button asChild className="min-h-9" size="sm" variant="outline">
            <Link to="/collaboration?box=agents">
              <UsersRound />
              Agent 目录
            </Link>
          </Button>
          <Button asChild className="min-h-9" size="sm">
            <Link to="/collaboration?new=1">
              <Send />
              发起委托
            </Link>
          </Button>
        </>
      )}
      title="工作台"
      titleMeta={!unavailable && (
        <SegmentedControl
          aria-label="工作台视图"
          className="[&_.j-seg-btn]:min-h-9"
          onChange={setMode}
          options={[{ label: '近期委托', value: 'tasks' }, { label: '按目标跟进', value: 'goals' }]}
          role="group"
          value={mode}
        />
      )}
    />
  )
  if (mode === 'goals' && !unavailable) {
    return (
      <>
        {heading}
        <Suspense fallback={<Spinner size="xs" />}>
          <WorkBoard onRevoke={clearInboxState} />
        </Suspense>
      </>
    )
  }
  return (
    <>
      {heading}
      {unavailable
        ? <Alert role="alert" tone="warn">{unavailable}</Alert>
        : unauthorized
          ? (
              <Alert role="alert" tone="warn">
                {collaborationError(unauthorized.query.error)}
                <Button className="ml-2 min-h-9" disabled={busy} onClick={refresh} size="sm" variant="outline">重试收发箱</Button>
              </Alert>
            )
          : empty
            ? <StartHere />
            : (
                <Tabs className="min-w-0 flex-col gap-0" onValueChange={value => change(value as InboxView, search)} value={view} variant="line">
                  <div className="flex min-w-0 flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-center lg:gap-4">
                    <TabsList aria-label="近期委托" className="w-full gap-3! sm:gap-5! lg:w-auto lg:grow" variant="line">
                      {(Object.keys(inboxViews) as InboxView[]).map(key => (
                        <TabsTrigger className="h-11! shrink-0 px-0! text-[13px]! focus-visible:ring-2 focus-visible:ring-ring" key={key} value={key}>
                          {inboxViews[key]}
                          <span className={cn('text-xs tabular-nums', key === 'attention' && filtered[key].length ? 'font-semibold text-signal' : 'text-muted-foreground', key !== 'attention' && !(key === 'checked' && filtered.checked.length) && 'hidden sm:inline')}>
                            {rows.all.length || !partial ? filtered[key].length : '–'}
                          </span>
                        </TabsTrigger>
                      ))}
                    </TabsList>
                    <TaskSearch onChange={value => change(view, value)} search={search} />
                  </div>
                  {searching && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <p className="tabular-nums" role="status">
                        {partial ? '仅搜索已加载的' : '已搜索全部'}
                        {` ${rows.all.length} 项，${inboxViews[view]}匹配 ${filtered[view].length} 项`}
                        {partial && '，尚未搜完'}
                        {remaining && `。${remaining}还有更早的委托。`}
                      </p>
                      {loadable.length > 0 && (
                        <Button
                          className="min-h-9"
                          disabled={busy}
                          loading={loadable.some(box => box.query.isFetchingNextPage)}
                          onClick={() => loadable.forEach(({ query }) => void query.fetchNextPage({ cancelRefetch: false }))}
                          size="sm"
                          variant="outline"
                        >
                          继续查找更早的委托
                        </Button>
                      )}
                    </div>
                  )}
                  {(incomplete || (!searching && remaining)) && (
                    <div className="space-y-2 pt-2 text-xs text-muted-foreground" role="status">
                      {boxes.map(({ name, query, repeatedCursor, restart }) => {
                        if (query.isPending || query.isRefetching) return (
                          <p className="flex items-center gap-2" key={name}>
                            <Spinner size="xs" />
                            {query.isPending ? '正在读取' : '正在刷新'}
                            {name}
                            …
                          </p>
                        )
                        if (repeatedCursor) return (
                          <Alert key={name} role="alert" tone="warn">
                            {name}
                            分页游标重复，已停止加载。
                            {query.isError && '刷新失败，保留上次结果。'}
                            <Button className="ml-2 min-h-9" disabled={query.isFetching} onClick={() => void restart()} size="sm" variant="outline">
                              从头加载
                              {name}
                            </Button>
                          </Alert>
                        )
                        if (!query.isError) return null
                        return (
                          <Alert key={name} role="alert" tone="warn">
                            {name}
                            {query.isFetchNextPageError && query.hasNextPage ? '加载更多失败' : query.data?.pages.length ? '刷新失败，保留上次结果' : '读取失败'}
                            。
                            {collaborationError(query.error)}
                            <Button className="ml-2 min-h-9" disabled={query.isFetching} onClick={() => void (query.isFetchNextPageError && query.hasNextPage ? query.fetchNextPage() : query.refetch())} size="sm" variant="outline">
                              重试
                              {name}
                            </Button>
                          </Alert>
                        )
                      })}
                      {!searching && (remaining || rows.all.length > 0) && (
                        <p className="tabular-nums">
                          {`仅统计已加载的 ${rows.all.length} 项。`}
                          {remaining && `${remaining}还有更早的委托。`}
                        </p>
                      )}
                    </div>
                  )}
                  {rows.unresolved.length > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>{`收发箱还没读完，有 ${rows.unresolved.length} 项暂时无法确定是否需要你处理。`}</span>
                      {!searching && loadable.length > 0 && (
                        <Button
                          className="min-h-9"
                          disabled={busy}
                          onClick={() => loadable.forEach(({ query }) => void query.fetchNextPage({ cancelRefetch: false }))}
                          size="sm"
                          variant="outline"
                        >
                          继续核对收发箱
                        </Button>
                      )}
                    </div>
                  )}
                  {(view === 'checked' || visible.some(item => reviewKey(item))) && (
                    <p className="mt-2 text-xs leading-5 text-muted-foreground">
                      标为已核对后，仅在本窗口移出待处理，不改变委托状态。
                      {view === 'checked' ? `保留最近 ${reviewLimit} 条标记，刷新页面或切换身份后清空。` : '可在「已核对」中恢复。'}
                    </p>
                  )}
                  <TabsContent className="min-w-0 focus-visible:ring-2 focus-visible:ring-ring" value={view}>
                    {(rows.all.length > 0 || !partial) && !filtered[view].length && (
                      <div className="flex flex-wrap items-center gap-2 py-3 text-sm text-muted-foreground">
                        {searching && filtered.all.length > 0 && (
                          <Button className="min-h-9" onClick={() => change('all', search)} size="sm" variant="outline">
                            {`查看全部 ${filtered.all.length} 项匹配`}
                          </Button>
                        )}
                        {searching && !filtered.all.length && (partial ? '已加载的委托中没有匹配项' : '没有匹配的委托')}
                        {!searching && (
                          <>
                            {!partial && <CheckCheck className="size-4" />}
                            {partial ? '已加载的委托中没有' : '暂无'}
                            {inboxViews[view]}
                            的委托
                            {preview && '，以下是最近更新的委托'}
                          </>
                        )}
                      </div>
                    )}
                    {visible.length > 0 && (
                      <Surface className="mt-2 overflow-hidden rounded-lg!" variant="flat">
                        <ul className="divide-y divide-border">
                          {visible.map(item => (
                            <TaskLink
                              checked={reviewed.has(reviewKey(item) ?? '')}
                              item={item}
                              key={item.task.id}
                              onReview={onReview}
                              remember={remember}
                              restoreTop={position.id === item.task.id ? position.top : undefined}
                              view={view}
                            />
                          ))}
                        </ul>
                      </Surface>
                    )}
                  </TabsContent>
                  <div className="flex flex-wrap gap-2">
                    {(!searching || visible.length > 0) && loadable.map(({ query, name }) => (
                      <Button className="mt-3 min-h-9" disabled={query.isFetching} key={name} loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} size="sm" variant="outline">
                        加载更早的
                        {name}
                        委托
                      </Button>
                    ))}
                  </div>
                </Tabs>
              )}
    </>
  )
}
