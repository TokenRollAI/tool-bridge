import { ArrowRight, CheckCheck, ChevronRight, CircleCheck, CircleDashed, CircleOff, CircleX, Clock3, Inbox, RefreshCw, ScanSearch, Send, UsersRound } from 'lucide-react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, Spinner } from '@tokenroll/juice/primitives'
import { useLayoutEffect, useRef, useState } from 'react'
import { pairingOrigin } from '@tool-bridge/sdk/client'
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
import { type Box, type TaskItem, taskViews, type View, views } from './tasks'

function useBox(box: Box, enabled: boolean) {
  const conn = useConn()
  const query = useInfiniteQuery({
    queryKey: [...useKeyBase(), 'collaboration-list', 'workbench', box],
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const page = await withClient(conn, client => client.tasks.list({
        box, limit: 25, ...(pageParam ? { cursor: pageParam } : {}),
      }, { signal }))
      // 返回工作台时复用已翻过的页，不保留报告和项目材料。
      return { cursor: page.cursor, items: page.items.map(({ id, instruction, state, to, updatedAt }) => ({ id, instruction, state, to, updatedAt })) }
    },
    getNextPageParam: page => page.cursor,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
  })
  const denied = query.error instanceof ApiError && (query.error.status === 401 || query.error.status === 403)
  return {
    name: box === 'sent' ? '发件箱' : '收件箱',
    items: denied ? [] : query.data?.pages.flatMap(page => page.items) ?? [],
    more: !denied && query.hasNextPage,
    query,
  }
}

const icons = {
  needs_review: ScanSearch, declined: CircleX, expired: Clock3, cancelled: CircleOff,
  claimed: CircleDashed, completed: CircleCheck, pending: Inbox,
}
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

function TaskLink({ item, remember, restoreTop }: { item: TaskItem, remember: (top: number) => void, restoreTop?: number }) {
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
    <li>
      <Link
        className="group grid min-h-16 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 px-3 py-3 text-xs transition-colors hover:bg-muted/65 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none sm:grid-cols-[5rem_minmax(0,1fr)_auto_1rem] sm:px-4"
        onClick={event => remember(event.currentTarget.getBoundingClientRect().top)}
        ref={link}
        to={`/collaboration?box=${box}&task=${task.id}`}
      >
        <span className={cn('flex items-center gap-1.5 font-medium', priority === 0 || priority === 2 ? 'text-signal' : priority === 1 ? 'text-warn' : 'text-muted-foreground')}>
          <Icon className="size-4" />
          {label}
        </span>
        <span className="col-span-2 min-w-0 sm:col-span-1">
          <span className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere] sm:block sm:truncate" dir="auto">{task.instruction}</span>
          <span className="mt-1 flex min-w-0 items-center gap-2 text-muted-foreground">
            <span className="shrink-0">{box === 'inbox' ? '收到' : '发出'}</span>
            <span className="truncate font-mono" title={task.to}>{task.to}</span>
            <time className="shrink-0 tabular-nums" dateTime={task.updatedAt}>{dateFormat.format(new Date(task.updatedAt))}</time>
          </span>
        </span>
        <span className="col-start-2 row-start-1 flex items-center gap-1 text-muted-foreground group-hover:text-foreground sm:col-start-auto sm:row-start-auto">
          {next}
          <ChevronRight className="size-3.5 sm:hidden" />
        </span>
        <ChevronRight className="hidden size-4 text-muted-foreground group-hover:text-foreground sm:block" />
      </Link>
    </li>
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

type ReturnPoint = { id: string, top: number, view: View }

export function TaskInbox() {
  const conn = useConn()
  const unavailable = !conn.sk.trim()
    ? '切换到带访问密钥的连接后可查看委托。'
    : !pairingOrigin(conn.baseUrl) ? '请连接 HTTPS 网关根地址，本机回环地址可使用 HTTP。' : undefined
  const sent = useBox('sent', !unavailable)
  const inbox = useBox('inbox', !unavailable)
  const boxes = [sent, inbox]
  const rows = taskViews(sent.items, inbox.items)
  const cache = useQueryClient()
  const returnKey = [...useKeyBase(), 'workbench-position', useLocation().key]
  const [point, setPoint] = useState(() => cache.getQueryData<ReturnPoint>(returnKey))
  const [view, setView] = useState<View>(point?.view ?? 'attention')
  function switchView(value: string) {
    setPoint(undefined)
    setView(value as View)
  }
  const remaining = boxes.filter(box => box.more).map(box => box.name).join('、')
  const partial = !!remaining || boxes.some(({ query }) => query.isError || query.isPending)
  const busy = boxes.some(({ query }) => query.isFetching)
  const empty = !partial && rows.all.length === 0
  const preview = view === 'attention' && rows.attention.length === 0 && rows.all.length > 0
  const visible = preview ? rows.all.slice(0, 3) : rows[view]

  return (
    <>
      <PageHeader
        actions={!unavailable && (
          <>
            <Button aria-label="刷新委托" className="min-h-9 min-w-9" disabled={busy} onClick={() => boxes.forEach(({ query }) => void query.refetch())} size="icon-sm" title="刷新委托" variant="ghost">
              <RefreshCw className={busy ? 'motion-safe:animate-spin' : ''} />
            </Button>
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
      />
      {unavailable
        ? <Alert role="alert" tone="warn">{unavailable}</Alert>
        : empty
          ? <StartHere />
          : (
              <Tabs className="min-w-0 flex-col gap-0" onValueChange={switchView} value={view} variant="line">
                <TabsList aria-label="近期委托" className="w-full gap-3! sm:gap-6!" variant="line">
                  {(Object.keys(views) as View[]).map(key => (
                    <TabsTrigger className="h-11! shrink-0 px-0! text-[13px]! focus-visible:ring-2 focus-visible:ring-ring" key={key} value={key}>
                      {views[key]}
                      <span className={cn('text-xs tabular-nums', key === 'attention' && rows[key].length ? 'font-semibold text-signal' : 'text-muted-foreground', key !== 'attention' && 'hidden sm:inline')}>
                        {rows.all.length || !partial ? rows[key].length : '–'}
                      </span>
                    </TabsTrigger>
                  ))}
                </TabsList>
                {partial && (
                  <div className="space-y-2 py-3 text-xs text-muted-foreground" role="status">
                    {boxes.map(({ name, items, query }) => {
                      if (query.isPending) return (
                        <p className="flex items-center gap-2" key={name}>
                          <Spinner size="xs" />
                          正在读取
                          {name}
                          …
                        </p>
                      )
                      if (!query.isError) return null
                      return (
                        <Alert key={name} role="alert" tone="warn">
                          {name}
                          {query.isFetchNextPageError ? '加载更多失败' : items.length ? '刷新失败，保留上次结果' : '读取失败'}
                          。
                          {collaborationError(query.error)}
                          <Button className="ml-2 min-h-9" disabled={query.isFetching} onClick={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())} size="sm" variant="outline">
                            重试
                            {name}
                          </Button>
                        </Alert>
                      )
                    })}
                    {(rows.all.length > 0 || remaining) && (
                      <p>
                        {`仅统计已加载的 ${rows.all.length} 项。`}
                        {remaining && `${remaining}还有更早的委托。`}
                      </p>
                    )}
                  </div>
                )}
                <TabsContent className="min-w-0 focus-visible:ring-2 focus-visible:ring-ring" value={view}>
                  {(rows.all.length > 0 || !partial) && !rows[view].length && (
                    <p className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                      <CheckCheck className="size-4" />
                      {partial ? '已加载的委托中没有' : '暂无'}
                      {views[view]}
                      的委托
                      {preview && '，以下是最近更新的委托'}
                    </p>
                  )}
                  {visible.length > 0 && (
                    <Surface className="mt-2 overflow-hidden rounded-lg!" variant="flat">
                      <ul className="divide-y divide-border">
                        {visible.map(item => (
                          <TaskLink
                            item={item}
                            key={item.task.id}
                            remember={top => cache.setQueryData<ReturnPoint>(returnKey, { view, id: item.task.id, top })}
                            restoreTop={point?.id === item.task.id && point.view === view ? point.top : undefined}
                          />
                        ))}
                      </ul>
                    </Surface>
                  )}
                </TabsContent>
                <div className="flex flex-wrap gap-2">
                  {boxes.map(({ query, name, more }) => more && !query.isError && (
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
