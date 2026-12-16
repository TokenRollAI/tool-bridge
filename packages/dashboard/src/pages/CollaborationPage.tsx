import { type AgentProfile, type AgentTask, pairingOrigin } from '@tool-bridge/sdk/client'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { Inbox, RefreshCw, Send, UsersRound } from 'lucide-react'
import { Alert, Spinner } from '@tokenroll/juice/primitives'
import { lazy, Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { AgentForm, type AgentPanel, AgentRow, SessionBar } from '@/components/collaboration/Agents'
import { useAgentWindow } from '@/components/collaboration/agent-window-context'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DelegateForm } from '@/components/collaboration/DelegateForm'
import { collaborationError } from '@/components/collaboration/shared'
import { TaskRow, TaskSheet } from '@/components/collaboration/Tasks'
import { EmptyState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { Card } from '@/components/ui/card'
import { useKeyBase } from '@/lib/queries'
import { withClient } from '@/lib/api'

const WorkBoard = lazy(() => import('@/components/workbench/WorkBoard'))

const tabs = {
  inbox: { label: '收件箱', empty: '暂无收到的委托', icon: Inbox, hint: '其他人可以通过已登记的 Agent 名称或本窗口会话地址发送任务。' },
  sent: { label: '已发出', empty: '尚未发出委托', icon: Send, hint: '在 Agent 目录中选择接收方，或直接填写名称发起委托。' },
  agents: { label: 'Agent 目录', empty: '暂无可见的 Agent', icon: UsersRound, hint: '登记后即可接收委托。可见范围由当前连接的读取权限决定。' },
}
type Tab = keyof typeof tabs
type Panel = (AgentPanel & { taskId?: string }) | { mode: 'send', to?: string } | { id: string, mode: 'task' } | { id?: string, mode: 'work' }
type Listing = { cursor?: string, items: (AgentProfile | AgentTask)[] }

export function CollaborationPage() {
  const conn = useConn()
  const { session, expired } = useAgentWindow()
  const [params, setParams] = useSearchParams()
  const box = params.get('box')
  const tab = box === 'sent' || box === 'agents' ? box : 'inbox'
  const [panel, show] = useState<Panel>()
  const unavailable = !conn.sk.trim()
    ? '协作需要访问密钥，请切换到已认证的连接。'
    : !pairingOrigin(conn.baseUrl) ? '协作需要 HTTPS 网关根地址，仅本机回环地址支持 HTTP。' : undefined

  const cache = useQueryClient()
  const prefix = [...useKeyBase(), 'collaboration-list']
  const refresh = () => void cache.invalidateQueries({ queryKey: prefix })
  const listing = useInfiniteQuery<Listing>({
    queryKey: [...prefix, tab, expired],
    queryFn: ({ pageParam, signal }) => {
      const page = { limit: 25, ...(typeof pageParam === 'string' ? { cursor: pageParam } : {}) }
      return withClient<Listing>(conn, client => tab === 'agents'
        ? client.agents.list(page, { signal })
        : client.tasks.list({ ...page, box: tab }, { signal }))
    },
    enabled: !unavailable,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.cursor,
    gcTime: 0, retry: false, staleTime: 0,
  })

  const rows = listing.data?.pages.flatMap(page => page.items) ?? []
  const current = tabs[tab]
  // Consume the workbench handoff once. A credential switch remounts the
  // panel and must not replay a previous account's task or open a form.
  useEffect(() => {
    if (!params.has('task') && !params.has('new')) return
    const id = params.get('task')
    if (!unavailable) {
      if (id && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) && tab !== 'agents') {
        show({ mode: 'task', id })
      } else if (params.get('new') === '1') show({ mode: 'send' })
    }
    setParams({ box: tab }, { replace: true, preventScrollReset: true })
  }, [params, setParams, tab, unavailable])
  function setTab(next: Tab) {
    show(undefined)
    setParams({ box: next }, { replace: true, preventScrollReset: true })
  }
  const close = () => show(undefined)
  const open = (name: string) => show({ mode: 'open', name })
  const send = (to?: string) => show({ mode: 'send', to })
  return (
    <main className="workspace-page max-w-6xl space-y-5">
      <PageHeader
        actions={!unavailable && (
          <>
            <Button disabled={listing.isFetching} onClick={refresh} size="sm" variant="outline">
              <RefreshCw />
              刷新
            </Button>
            <Button onClick={() => send()} size="sm">
              <Send />
              发起委托
            </Button>
          </>
        )}
        description="把任务交给已登记的 Agent，或指定一个在线会话。"
        title="协作"
      />
      {unavailable
        ? <Alert role="alert" tone="warn">{unavailable}</Alert>
        : (
            <>
              <SessionBar key={session?.sessionId} refresh={refresh} show={show} />
              <Tabs onValueChange={value => setTab(value as Tab)} value={tab} variant="line">
                <TabsList aria-label="协作视图" variant="line">
                  {Object.entries(tabs).map(([key, item]) => (
                    <TabsTrigger className="h-10 px-1" key={key} value={key}>{item.label}</TabsTrigger>
                  ))}
                </TabsList>
                <TabsContent value={tab}>
                  {tab === 'sent' && (
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-muted-foreground">把多项委托归入同一目标，在工作台集中验收。</span>
                      <Button className="min-h-9" onClick={() => show({ mode: 'work' })} size="sm" variant="outline">添加跟进</Button>
                    </div>
                  )}
                  <Card className="overflow-hidden rounded-lg shadow-none" variant="slab">
                    {listing.isPending && (
                      <p className="flex items-center gap-2 p-5 text-sm text-muted-foreground" role="status">
                        <Spinner size="xs" />
                        正在读取
                        {current.label}
                        …
                      </p>
                    )}
                    {listing.isError && (
                      <EmptyState
                        action={<Button onClick={refresh} variant="outline">重试</Button>}
                        icon={current.icon}
                        title={collaborationError(listing.error)}
                        tone="danger"
                        variant="inline"
                      />
                    )}
                    {listing.isSuccess && rows.length === 0 && !listing.hasNextPage && (
                      <EmptyState icon={current.icon} title={current.empty} variant="inline">{current.hint}</EmptyState>
                    )}
                    {listing.isSuccess && (
                      <ul className="divide-y divide-border/70">
                        {rows.map(row => 'sessions' in row
                          ? <AgentRow key={row.id} open={open} profile={row} send={send} />
                          : <TaskRow key={row.id} task={row} view={() => show({ mode: 'task', id: row.id })} />)}
                      </ul>
                    )}
                    {listing.hasNextPage && (
                      <div className="border-t border-border/70 p-3 text-center">
                        <Button disabled={listing.isFetching} loading={listing.isFetchingNextPage} onClick={() => void listing.fetchNextPage()} variant="ghost">加载更多</Button>
                      </div>
                    )}
                  </Card>
                </TabsContent>
              </Tabs>
            </>
          )}
      {(panel?.mode === 'open' || panel?.mode === 'register') && (
        <AgentForm
          close={close}
          key={panel.mode}
          opened={() => {
            refresh()
            show(panel.taskId ? { mode: 'task', id: panel.taskId } : undefined)
          }}
          panel={panel}
          registered={(name) => {
            setTab('agents')
            refresh()
            if (!session) open(name)
          }}
        />
      )}
      {panel?.mode === 'send' && (
        <DelegateForm
          close={close}
          sent={() => {
            // A recipient can also be the sender. Never refresh the previous
            // inbox during navigation and briefly offer the wrong actions.
            setTab('sent')
            void cache.invalidateQueries({ queryKey: prefix, refetchType: tab === 'sent' ? 'active' : 'none' })
          }}
          to={panel.to}
        />
      )}
      {panel?.mode === 'work' && tab === 'sent' && (
        <Suspense fallback={<Spinner size="xs" />}>
          <WorkBoard attach={{ id: panel.id, close }} />
        </Suspense>
      )}
      {panel?.mode === 'task' && (
        <TaskSheet
          close={close}
          follow={() => show({ mode: 'work', id: panel.id })}
          id={panel.id}
          inbox={tab === 'inbox'}
          openSession={name => show({ mode: 'open', name, taskId: panel.id })}
          refresh={refresh}
        />
      )}
    </main>
  )
}
