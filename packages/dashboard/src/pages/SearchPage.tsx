import { Link, useLocation, useSearchParams } from 'react-router'
import { ArrowUpRight, Search, SearchX, X } from 'lucide-react'
import { type FormEvent, useEffect, useState } from 'react'
import { Spinner } from '@tokenroll/juice/primitives'
import type { ToolSearchPage } from '@/lib/types'
import type { ApiError } from '@/lib/api'
import { FavoriteToolButton } from '@/components/FavoriteToolButton'
import { PaginationFooter } from '@/components/PaginationFooter'
import { PageHeader } from '@/components/PageHeader'
import { EmptyState } from '@/components/EmptyState'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { toolHref } from '@/lib/toolNavigation'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { useToolSearch } from '@/lib/queries'
import { cn } from '@/lib/utils'

function errorTitle(error: Error): string {
  const api = error as ApiError
  if (api.status === 404) return '当前网关未启用工具搜索'
  if (api.status === 401 || api.status === 403) return '当前连接无权执行搜索'
  return '工具搜索失败'
}

type SourceStatus = NonNullable<ToolSearchPage['sources']>[number]['status']
type SearchSource = NonNullable<ToolSearchPage['sources']>[number]

const SOURCE_STATUS_LABEL: Record<SourceStatus, string> = {
  index_capacity: '注册节点超过搜索容量，显示上次索引结果',
  budget_exhausted: '超出搜索预算',
  cycle: '检测到循环',
  hop_limit: '超出联邦深度',
  invalid_response: '响应无效',
  ok: '正常',
  timed_out: '超时',
  unavailable: '暂不可用',
  unsupported: '不支持搜索',
}

function sourceName(path: string): string {
  return path || '本实例'
}

function PartialSourceSummary({ sources }: { sources: SearchSource[] }) {
  return (
    <div
      aria-live="polite"
      className="border-b border-warn/25 bg-warn-soft/75 px-4 py-3 text-xs text-warn"
      role="status"
    >
      <p className="font-medium">{sources.some(source => source.status === 'index_capacity') ? '搜索索引已达容量上限，部分工具可能尚未收录。' : '部分联邦来源未完成，结果可能不完整。'}</p>
      {sources.length > 0 && (
        <p className="mt-1 font-mono">
          {sources.map(source => (
            `${sourceName(source.path)}（${SOURCE_STATUS_LABEL[source.status]}）`
          )).join('、')}
        </p>
      )}
    </div>
  )
}

export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const query = (params.get('q') ?? '').trim()
  const federationParam = params.get('federation')
  const federation = federationParam === 'local' || federationParam === 'recursive'
    ? federationParam
    : 'auto'
  const [draft, setDraft] = useState(query)
  const search = useToolSearch(query, federation === 'auto' ? {} : { federation })
  const pages = search.data?.pages ?? []
  const items = pages.flatMap(page => page.items)
  const partial = pages.some(page => page.partial === true)
  const degradedSources = [...new Map(
    pages
      .flatMap(page => page.sources ?? [])
      .filter(source => source.status !== 'ok')
      .map(source => [source.path, source] as const),
  ).values()]

  useEffect(() => setDraft(query), [query])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const next = draft.trim()
    const nextParams = new URLSearchParams()
    if (next) nextParams.set('q', next)
    if (federation !== 'auto') nextParams.set('federation', federation)
    setParams(nextParams, { replace: true })
  }

  const setFederation = (next: 'auto' | 'local' | 'recursive') => {
    const nextParams = new URLSearchParams(params)
    if (next === 'auto') nextParams.delete('federation')
    else nextParams.set('federation', next)
    setParams(nextParams, { replace: true })
  }

  return (
    <div className="workspace-page">
      <PageHeader actions={<Button asChild variant="outline"><Link to="/tools">浏览工具连接</Link></Button>} description="搜索可见命令，直接打开表单开始使用。" title="工具搜索" />

      <form className="mt-6 flex min-w-0 flex-col gap-2 sm:flex-row" onSubmit={submit}>
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label="工具搜索关键词"
            autoComplete="off"
            className="h-10 pr-10 pl-9.5 text-sm"
            maxLength={1024}
            onChange={event => setDraft(event.target.value)}
            placeholder="工具名称、说明或反馈关键词"
            value={draft}
          />
          {draft && (
            <Button
              aria-label="清空搜索关键词"
              className="absolute top-1/2 right-1.5 -translate-y-1/2"
              onClick={() => setDraft('')}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <X />
            </Button>
          )}
        </div>
        <select
          aria-label="搜索范围"
          className="h-10 rounded-[10px] border border-border/80 bg-[var(--juice-w4)] px-3 text-sm text-foreground shadow-[var(--juice-well-inset)] transition-[background-color,border-color,box-shadow] outline-none hover:border-edge-strong focus-visible:border-ring focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-ring/25"
          onChange={(event) => {
            const value = event.target.value
            setFederation(value === 'local' || value === 'recursive' ? value : 'auto')
          }}
          value={federation}
        >
          <option value="auto">自动（网关默认）</option>
          <option value="recursive">递归联邦</option>
          <option value="local">仅本实例</option>
        </select>
        <Button className="h-10 sm:w-28" disabled={!draft.trim()} type="submit">
          <Search />
          搜索
        </Button>
      </form>

      <div className="tb-slab mt-5 min-h-[24rem] overflow-hidden rounded-[16px]">
        {!query
          ? (
              <EmptyState className="m-5" icon={Search} title="输入关键词开始搜索" />
            )
          : search.isPending
            ? (
                <div aria-label="正在搜索工具" className="grid gap-3 p-5">
                  <Skeleton className="h-20 w-full rounded-[12px]" />
                  <Skeleton className="h-20 w-5/6 rounded-[12px]" />
                  <Skeleton className="h-20 w-3/4 rounded-[12px]" />
                </div>
              )
            : search.isError
              ? (
                  <EmptyState
                    action={(
                      <Button onClick={() => void search.refetch()} size="sm" variant="outline">
                        重试
                      </Button>
                    )}
                    className="m-5"
                    icon={SearchX}
                    title={errorTitle(search.error)}
                    tone="danger"
                  >
                    <p>{search.error.message}</p>
                  </EmptyState>
                )
              : items.length === 0
                ? (
                    <>
                      {partial && <PartialSourceSummary sources={degradedSources} />}
                      <EmptyState className="m-5" icon={SearchX} title="没有可见的匹配工具" />
                    </>
                  )
                : (
                    <>
                      {partial && <PartialSourceSummary sources={degradedSources} />}
                      <div className="border-b border-border/70 bg-[var(--juice-w4)] px-4 py-2.5">
                        <p aria-live="polite" className="text-xs text-muted-foreground">
                          已加载
                          {' '}
                          <span className="font-mono font-medium text-foreground tabular-nums">
                            {items.length}
                          </span>
                          {' '}
                          个工具
                        </p>
                      </div>
                      <ul aria-label="工具搜索结果" className="divide-y divide-border/60">
                        {items.map(({ path, relevance, source, tool }) => (
                          <li className="flex min-w-0 items-center" key={`${source?.path ?? ''}\u0000${path}\u0000${tool.name}`}>
                            <Link
                              className={cn(
                                'group grid min-w-0 flex-1 gap-3 px-4 py-3.5 transition-colors sm:grid-cols-[minmax(12rem,0.7fr)_minmax(0,1fr)_auto] sm:items-center',
                                'hover:bg-[var(--juice-w4)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none',
                              )}
                              state={{ from: `${location.pathname}${location.search}` }}
                              to={toolHref(path, tool.name)}
                            >
                              <div className="min-w-0">
                                <p className="truncate font-mono text-[13px] font-medium text-foreground">
                                  {tool.name}
                                </p>
                                <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                                  {path}
                                </p>
                                <p
                                  aria-label={`来源 ${sourceName(source?.path ?? '')}`}
                                  className="mt-0.5 truncate text-[11px] text-ink-3"
                                >
                                  来源 ·
                                  {' '}
                                  {sourceName(source?.path ?? '')}
                                </p>
                              </div>
                              <p className="min-w-0 text-sm leading-5 break-words text-muted-foreground">
                                {tool.description || '无说明'}
                              </p>
                              <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
                                <Badge
                                  aria-label={`关键词覆盖 ${relevance.matchedTermCount}/${relevance.totalTermCount}`}
                                  title={`覆盖率 ${Math.round(relevance.coverage * 100)}%`}
                                  variant="outline"
                                >
                                  覆盖
                                  {' '}
                                  {relevance.matchedTermCount}
                                  /
                                  {relevance.totalTermCount}
                                </Badge>
                                {tool.effect && (
                                  <Badge variant="secondary">
                                    {tool.effect === 'read' ? '读取' : tool.effect === 'write' ? '写入' : tool.effect}
                                  </Badge>
                                )}
                                {tool.confirm === true && (
                                  <Badge variant="warn">
                                    需要确认
                                  </Badge>
                                )}
                                <ArrowUpRight
                                  aria-hidden="true"
                                  className="size-4 text-muted-foreground transition-colors group-hover:text-foreground"
                                />
                              </div>
                            </Link>
                            <div className="pr-3"><FavoriteToolButton path={path} tool={tool.name} /></div>
                          </li>
                        ))}
                      </ul>
                      <PaginationFooter
                        count={items.length}
                        hasNextPage={search.hasNextPage}
                        isFetchingNextPage={search.isFetchingNextPage}
                        onLoadMore={() => void search.fetchNextPage()}
                        unit="个工具"
                      />
                    </>
                  )}
      </div>

      {search.isFetching && !search.isFetchingNextPage && !search.isPending && (
        <p
          aria-live="polite"
          className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"
        >
          <Spinner size="xs" />
          正在刷新结果
        </p>
      )}
    </div>
  )
}
