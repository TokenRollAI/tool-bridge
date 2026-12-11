import { ArrowRight, Blocks, Clock3, Cpu, Plus, Search, Star } from 'lucide-react'
import { StatStrip } from '@tokenroll/juice/primitives'
import { Link } from 'react-router'
import { useState } from 'react'
import { useHistory, useRegistryList, useTree } from '@/lib/queries'
import { FavoriteToolButton } from '@/components/FavoriteToolButton'
import { KIND_ICON, KIND_WELL_CLASS } from '@/components/kind-icon'
import { AddToolWizard } from '@/components/add-tool/AddToolWizard'
import { PresenceBadge } from '@/components/PresenceBadge'
import { EmptyState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { Skeleton } from '@/components/ui/skeleton'
import { KindBadge } from '@/components/KindBadge'
import { useFavorites } from '@/lib/useFavorites'
import { Button } from '@/components/ui/button'
import { derivePresence } from '@/lib/presence'
import { toolHref } from '@/lib/toolNavigation'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { cn } from '@/lib/utils'

function recordTime(at: string): string {
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function WorkspacePage() {
  const { favorites } = useFavorites()
  const history = useHistory()
  const devices = useRegistryList('device')
  const rootTree = useTree('', 1)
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
  const onlineDevices = allDevices.filter(node => node.online === true)
  const deviceItems = allDevices.slice(0, 4)
  const rootChildren = rootTree.data?.children ?? []
  const quickLaunchItems = rootChildren.slice(0, 6)

  return (
    <div className="workspace-page">
      <PageHeader
        actions={(
          <>
            <AddToolWizard
              trigger={(
                <Button size="sm" variant="secondary">
                  <Plus />
                  添加工具
                </Button>
              )}
            />
            <Button asChild size="sm">
              <Link to="/tools">
                <Search />
                浏览工具
              </Link>
            </Button>
          </>
        )}
        description="收藏和最近调用仅保存在本机，按当前连接档案显示。"
        title="工作台"
      />

      <StatStrip.Root className="mt-6" columns={4}>
        <StatStrip.Item
          asChild
          icon={<Blocks className="size-3.5" />}
          label="可见能力连接"
          meta="浏览全部命名空间"
          tone="signal"
          value={rootTree.isPending ? '—' : rootChildren.length}
        >
          <Link to="/tools" />
        </StatStrip.Item>
        <StatStrip.Item
          asChild
          icon={<Star className="size-3.5" />}
          label="常用收藏"
          meta="查找并收藏工具"
          value={favorites.length}
        >
          <Link to="/tools" />
        </StatStrip.Item>
        <StatStrip.Item
          icon={<Clock3 className="size-3.5" />}
          label="最近调用"
          meta="仅存本机 · 不存参数"
          value={recent.length}
        />
        <StatStrip.Item
          asChild
          icon={<Cpu className="size-3.5" />}
          label="在线设备"
          meta={devices.isPending ? '正在加载' : `共 ${allDevices.length}${devices.hasNextPage ? '+' : ''} 台设备`}
          tone={onlineDevices.length > 0 ? 'ok' : 'neutral'}
          value={devices.isPending ? '—' : onlineDevices.length}
        >
          <Link to="/manage/devices" />
        </StatStrip.Item>
      </StatStrip.Root>

      <Card aria-labelledby="quick-launch-title" as="section" className="mt-6 min-w-0 rounded-[16px] p-5" variant="slab">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold tracking-tight" id="quick-launch-title">快速启动 · 能力入口</h2>
            {rootChildren.length > 0 && <Badge className="tabular-nums" variant="secondary">{rootChildren.length}</Badge>}
          </div>
          <Link className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground" to="/tools">
            查看全部 →
          </Link>
        </div>
        {rootTree.isPending
          ? (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <Skeleton className="h-20 rounded-[12px]" />
                <Skeleton className="h-20 rounded-[12px]" />
                <Skeleton className="h-20 rounded-[12px]" />
              </div>
            )
          : rootTree.isError
            ? (
                <EmptyState
                  action={<Button onClick={() => void rootTree.refetch()} size="sm" variant="outline">重试</Button>}
                  icon={Blocks}
                  title="暂时无法读取能力入口"
                  tone="danger"
                  variant="inline"
                >
                  请检查网关连接或根路径权限。
                </EmptyState>
              )
            : quickLaunchItems.length === 0
              ? (
                  <EmptyState
                    action={<AddToolWizard />}
                    icon={Blocks}
                    title="还没有已挂载的能力连接"
                    variant="inline"
                  >
                    添加一个 MCP、HTTP、内置集成或设备连接，让团队立即在这里调用。
                  </EmptyState>
                )
              : (
                  <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {quickLaunchItems.map((node) => {
                      const Icon = KIND_ICON[node.kind] ?? KIND_ICON.directory
                      const wellClass = KIND_WELL_CLASS[node.kind] ?? KIND_WELL_CLASS.directory
                      return (
                        <Card
                          className="group rounded-[12px] p-3 transition-[border-color,background-color]"
                          interactive
                          key={node.path}
                          variant="recessed"
                        >
                          <Link
                            className="flex min-w-0 items-center gap-3 rounded-[8px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                            to={`/tools?path=${encodeURIComponent(node.path)}`}
                          >
                            <span className={cn('grid size-9 shrink-0 place-items-center rounded-[10px]', wellClass)}>
                              <Icon className="size-4" strokeWidth={1.75} />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <p className="truncate font-mono text-[13px] font-medium text-foreground">
                                  {node.path.split('/').at(-1) || '/'}
                                </p>
                                <KindBadge kind={node.kind} />
                              </div>
                              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                {node.description || '打开查看可用命令'}
                              </p>
                            </div>
                            {node.presence && <PresenceBadge state={node.presence.state} />}
                            <ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                          </Link>
                        </Card>
                      )
                    })}
                  </div>
                )}
      </Card>

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Card aria-labelledby="favorite-title" as="section" className="min-w-0 rounded-[16px] p-5" variant="slab">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold tracking-tight" id="favorite-title">常用工具</h2>
              {favorites.length > 0 && <Badge className="tabular-nums" variant="secondary">{favorites.length}</Badge>}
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
                  variant="inline"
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
        </Card>

        <Card aria-labelledby="devices-title" as="section" className="min-w-0 rounded-[16px] p-5" variant="slab">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold tracking-tight" id="devices-title">设备</h2>
            <Link className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground" to="/manage/devices">查看全部 →</Link>
          </div>
          {devices.isPending
            ? <Skeleton aria-label="正在加载设备" className="h-32" />
            : devices.isError
              ? (
                  <EmptyState
                    action={<Button onClick={() => void devices.refetch()} size="sm" variant="outline">重试</Button>}
                    icon={Cpu}
                    title="暂时无法读取设备"
                    tone="danger"
                    variant="inline"
                  >
                    请检查网关连接或设备管理权限，其他工具仍可正常打开。
                  </EmptyState>
                )
              : deviceItems.length === 0
                ? (
                    <EmptyState
                      action={<Button asChild size="sm" variant="outline"><Link to="/manage/devices?connect=1">连接设备</Link></Button>}
                      icon={Cpu}
                      title={devices.hasNextPage ? '当前页没有设备' : '连接你的第一台设备'}
                      variant="inline"
                    >
                      {devices.hasNextPage ? '进入设备页继续加载，或连接新设备。' : '让电脑上的工具出现在同一个工作区。'}
                    </EmptyState>
                  )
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
        </Card>
      </div>

      <Card aria-labelledby="recent-title" as="section" className="mt-6 min-w-0 rounded-[16px] p-5" variant="slab">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold tracking-tight" id="recent-title">最近使用</h2>
            {recent.length > 0 && <Badge className="tabular-nums" variant="secondary">{recent.length}</Badge>}
          </div>
        </div>
        {recent.length === 0
          ? (
              <EmptyState icon={Clock3} title="还没有调用记录" variant="inline">
                使用工具后会在这里显示入口，不记录参数或结果。
              </EmptyState>
            )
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
      </Card>
    </div>
  )
}
