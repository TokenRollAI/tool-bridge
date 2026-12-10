import { ArrowRight, Clock3, Cpu, Search, Star } from 'lucide-react'
import { Link } from 'react-router'
import { useState } from 'react'
import { FavoriteToolButton } from '@/components/FavoriteToolButton'
import { useHistory, useRegistryList } from '@/lib/queries'
import { PresenceBadge } from '@/components/PresenceBadge'
import { EmptyState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { Skeleton } from '@/components/ui/skeleton'
import { useFavorites } from '@/lib/useFavorites'
import { Button } from '@/components/ui/button'
import { derivePresence } from '@/lib/presence'
import { toolHref } from '@/lib/toolNavigation'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

function recordTime(at: string): string {
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function WorkspacePage() {
  const { favorites } = useFavorites()
  const history = useHistory()
  const devices = useRegistryList('device')
  const [showAll, setShowAll] = useState(false)
  const visibleFavorites = showAll ? favorites : favorites.slice(0, 6)
  const seen = new Set<string>()
  const recent = history.filter((record) => {
    const key = JSON.stringify([record.path, record.tool])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 8)
  const allDevices = (devices.data?.items ?? []).filter(node => node.kind === 'directory' && node.online !== undefined)
  const deviceItems = allDevices.slice(0, 3)

  return (
    <div className="workspace-page">
      <PageHeader
        actions={(
          <Button asChild>
            <Link to="/tools">
              <Search />
              浏览工具
            </Link>
          </Button>
        )}
        description="收藏和最近调用仅保存在本机，按当前连接档案显示。"
        title="工作台"
      />

      <div className="mt-6 grid gap-3 sm:grid-cols-3">
        <Link className="tb-slab group flex flex-col justify-between rounded-[16px] p-4 transition-[box-shadow,transform] hover:-translate-y-[1px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" to="/tools">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>常用收藏</span>
            <Star className="size-3.5 text-signal" />
          </div>
          <p className="mt-3 font-mono text-2xl font-semibold tracking-tight tabular-nums text-foreground">{favorites.length}</p>
          <span className="mt-2 inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors group-hover:text-foreground">
            查找并收藏工具
            <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5" />
          </span>
        </Link>

        <div className="tb-slab flex flex-col justify-between rounded-[16px] p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>最近调用</span>
            <Clock3 className="size-3.5 text-muted-foreground" />
          </div>
          <p className="mt-3 font-mono text-2xl font-semibold tracking-tight tabular-nums text-foreground">{recent.length}</p>
          <span className="mt-2 text-xs text-muted-foreground">仅存本机 · 不保留参数或结果</span>
        </div>

        <Link className="tb-slab group flex flex-col justify-between rounded-[16px] p-4 transition-[box-shadow,transform] hover:-translate-y-[1px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" to="/manage/devices">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>已加载设备</span>
            <Cpu className="size-3.5 text-muted-foreground" />
          </div>
          <p className="mt-3 font-mono text-2xl font-semibold tracking-tight tabular-nums text-foreground">
            {devices.isPending ? '—' : `${allDevices.length}${devices.hasNextPage ? '+' : ''}`}
          </p>
          <span className="mt-2 inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors group-hover:text-foreground">
            查看全部设备
            <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5" />
          </span>
        </Link>
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <section aria-labelledby="favorite-title" className="tb-slab min-w-0 rounded-[16px] p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold tracking-tight" id="favorite-title">常用工具</h2>
              {favorites.length > 0 && <Badge variant="secondary">{favorites.length}</Badge>}
            </div>
          </div>
          {favorites.length === 0
            ? (
                <EmptyState
                  action={(
                    <Button asChild size="sm" variant="outline">
                      <Link to="/tools">
                        查找工具
                        <ArrowRight />
                      </Link>
                    </Button>
                  )}
                  icon={Star}
                  title="把常用工具放在手边"
                >
                  打开一个工具，点击收藏，下次从这里直接使用。
                </EmptyState>
              )
            : (
                <>
                  <div className="grid gap-1">
                    {visibleFavorites.map(item => (
                      <div className="group flex min-w-0 items-center gap-2 rounded-[10px] px-2.5 py-2 transition-colors hover:bg-[var(--juice-w4)]" key={`${item.path}:${item.tool}`}>
                        <Link className="flex min-w-0 flex-1 items-start gap-3 rounded-[8px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" state={{ from: '/' }} to={toolHref(item.path, item.tool)}>
                          <span className="min-w-0">
                            <span className="block truncate font-mono text-[13px] font-medium text-foreground">{item.tool}</span>
                            <span className="mt-0.5 block truncate font-mono text-xs text-muted-foreground">{item.path || '/'}</span>
                          </span>
                        </Link>
                        <FavoriteToolButton path={item.path} tool={item.tool} />
                      </div>
                    ))}
                  </div>
                  {favorites.length > 6 && <Button className="mt-3" onClick={() => setShowAll(value => !value)} size="sm" variant="ghost">{showAll ? '收起收藏' : `查看全部 ${favorites.length} 个收藏`}</Button>}
                </>
              )}
        </section>
        <section aria-labelledby="devices-title" className="tb-slab min-w-0 rounded-[16px] p-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold tracking-tight" id="devices-title">设备</h2>
            <Link className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground" to="/manage/devices">查看全部 →</Link>
          </div>
          {devices.isPending
            ? <Skeleton aria-label="正在加载设备" className="h-32" />
            : devices.isError
              ? <EmptyState action={<Button onClick={() => void devices.refetch()} size="sm" variant="outline">重试</Button>} icon={Cpu} title="暂时无法读取设备" tone="danger">请检查网关连接或设备管理权限，其他工具仍可正常打开。</EmptyState>
              : deviceItems.length === 0
                ? <EmptyState action={<Button asChild size="sm" variant="outline"><Link to="/manage/devices?connect=1">连接设备</Link></Button>} icon={Cpu} title={devices.hasNextPage ? '当前页没有设备' : '连接你的第一台设备'}>{devices.hasNextPage ? '进入设备页继续加载，或连接新设备。' : '让电脑上的工具出现在同一个工作区。'}</EmptyState>
                : (
                    <div className="grid gap-1">
                      {deviceItems.map(node => (
                        <Link className="flex min-w-0 items-center gap-3 rounded-[10px] px-2.5 py-2.5 transition-colors hover:bg-[var(--juice-w4)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" key={node.path} to={`/tools?path=${encodeURIComponent(node.path)}`}>
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-mono text-[13px] font-medium">{node.path.split('/').at(-1)}</p>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">{node.description || node.path}</p>
                          </div>
                          <PresenceBadge state={derivePresence({ now: new Date().toISOString(), online: node.online, ...(node.lastSeenAt ? { lastSeenAt: node.lastSeenAt } : {}) }).state} />
                        </Link>
                      ))}
                      {devices.hasNextPage && <p className="px-2.5 pt-2 text-xs text-muted-foreground">仅展示已加载设备，可在设备页继续加载。</p>}
                    </div>
                  )}
        </section>
      </div>
      <section aria-labelledby="recent-title" className="tb-slab mt-6 min-w-0 rounded-[16px] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold tracking-tight" id="recent-title">最近使用</h2>
            {recent.length > 0 && <Badge variant="secondary">{recent.length}</Badge>}
          </div>
        </div>
        {recent.length === 0
          ? <EmptyState icon={Clock3} title="还没有调用记录">使用工具后会在这里显示入口，不记录参数或结果。</EmptyState>
          : (
              <div className="divide-y divide-border/60">
                {recent.map(record => (
                  <Link className="group flex min-w-0 items-center gap-3 rounded-[10px] px-2.5 py-2.5 transition-colors hover:bg-[var(--juice-w4)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" key={`${record.path}:${record.tool}`} state={{ from: '/' }} to={toolHref(record.path, record.tool)}>
                    <span className={cn('size-2 shrink-0 rounded-full', record.ok ? 'bg-ok' : 'bg-destructive')} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-[13px] font-medium">{record.tool}</p>
                      <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{record.path || '/'}</p>
                    </div>
                    <div className="shrink-0 text-right text-xs tabular-nums">
                      <p className={cn('font-medium', record.ok ? 'text-muted-foreground' : 'text-destructive')}>{record.ok ? '已收到响应' : '调用失败'}</p>
                      <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                        {record.ms}
                        {' ms · '}
                        {recordTime(record.at)}
                      </p>
                    </div>
                    <ArrowRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                  </Link>
                ))}
              </div>
            )}
      </section>
    </div>
  )
}
