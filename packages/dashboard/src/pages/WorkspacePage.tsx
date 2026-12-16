import { Blocks, Clock3, Cpu, FolderOpen, Plus, Star } from 'lucide-react'
import { Link } from 'react-router'
import { useState } from 'react'
import { useHistory, useKeyBase, useRegistryList } from '@/lib/queries'
import { FavoriteToolButton } from '@/components/FavoriteToolButton'
import { AddToolWizard } from '@/components/add-tool/AddToolWizard'
import { TaskInbox } from '@/components/workbench/TaskInbox'
import { PresenceBadge } from '@/components/PresenceBadge'
import { useFavorites } from '@/lib/useFavorites'
import { Button } from '@/components/ui/button'
import { derivePresence } from '@/lib/presence'
import { toolHref } from '@/lib/toolNavigation'
import { cn } from '@/lib/utils'

function recordTime(at: string): string {
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

const rowLink = 'flex min-w-0 items-center gap-2 rounded-md px-2 py-2 transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'

const shortcutStyle = 'min-h-10 gap-1! px-1.5! text-xs! sm:gap-1.5! sm:px-2! sm:text-[13px]!'

function Shortcuts() {
  const devices = useRegistryList('device')
  const items = (devices.data?.items ?? []).filter(node => node.kind === 'directory' && node.online !== undefined)
  return (
    <section aria-label="常用入口" className="min-w-0 border-t border-border pt-3">
      <div className="-mx-1 flex flex-wrap items-center gap-x-1 gap-y-1 text-muted-foreground sm:gap-x-3">
        <Button asChild className={shortcutStyle} size="sm" variant="ghost">
          <Link to="/workspace">
            <FolderOpen />
            工作空间
          </Link>
        </Button>
        <Button asChild className={shortcutStyle} size="sm" variant="ghost">
          <Link to="/tools">
            <Blocks />
            浏览工具
          </Link>
        </Button>
        <AddToolWizard
          trigger={(
            <Button className={shortcutStyle} size="sm" variant="ghost">
              <Plus />
              添加工具
            </Button>
          )}
        />
        <Button asChild className={shortcutStyle} size="sm" variant="ghost">
          <Link to="/manage/devices">
            <Cpu />
            设备
          </Link>
        </Button>
      </div>
      {devices.isError && <Button disabled={devices.isFetching} onClick={() => void devices.refetch()} size="sm" variant="ghost">设备读取失败，重试</Button>}
      {items.length > 0 && (
        <section aria-label="设备" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {items.slice(0, 3).map(node => (
            <Link className={cn(rowLink, 'max-w-full hover:text-foreground')} key={node.path} to={`/tools?path=${encodeURIComponent(node.path)}`}>
              <span className="max-w-48 truncate">{node.description || node.path}</span>
              <PresenceBadge state={derivePresence({ now: new Date().toISOString(), online: node.online, ...(node.lastSeenAt ? { lastSeenAt: node.lastSeenAt } : {}) }).state} />
            </Link>
          ))}
          {(devices.hasNextPage || items.length > 3) && <Button asChild size="sm" variant="ghost"><Link to="/manage/devices">全部设备</Link></Button>}
        </section>
      )}
    </section>
  )
}

function Tools() {
  const { favorites } = useFavorites()
  const history = useHistory()
  const [showAll, setShowAll] = useState(false)
  const seen = new Set<string>()
  const recent = history.filter((record) => {
    const key = JSON.stringify([record.path, record.tool])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 8)

  if (!favorites.length && !recent.length) return null
  return (
    <section aria-label="工具" className="min-w-0 space-y-3">
      <p className="text-xs text-muted-foreground">收藏和最近调用仅保存在本机，按当前连接档案显示。</p>
      <div className="flex min-w-0 flex-col gap-5 lg:flex-row lg:gap-10">
        {([
          { label: '常用工具', icon: Star, items: showAll ? favorites : favorites.slice(0, 6) },
          { label: '最近使用', icon: Clock3, items: recent },
        ] as const).map(({ label, icon: Icon, items }) => items.length > 0 && (
          <section aria-label={label} className="min-w-0 flex-1" key={label}>
            <h2 className="mb-1 flex items-center gap-2 text-[13px] font-semibold">
              <Icon className="size-3.5 text-muted-foreground" />
              {label}
            </h2>
            <ul className="-mx-2 divide-y divide-border/70">
              {items.map(item => (
                <li className="flex min-w-0 items-center gap-1" key={JSON.stringify([item.path, item.tool])}>
                  <Link className={cn(rowLink, 'flex-1')} state={{ from: '/' }} to={toolHref(item.path, item.tool)}>
                    <span className="min-w-0 flex-1 font-mono">
                      <span className="block truncate text-[13px] font-medium">{item.tool}</span>
                      <span className="block truncate text-xs text-muted-foreground">{item.path || '/'}</span>
                    </span>
                    {'ok' in item && (
                      <span className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                        <span className={cn('block', !item.ok && 'text-destructive')}>
                          {item.ok ? '已收到响应' : '调用失败'}
                          {' '}
                          ·
                          {' '}
                          {item.ms}
                          {' '}
                          ms
                        </span>
                        {recordTime(item.at)}
                      </span>
                    )}
                  </Link>
                  <FavoriteToolButton path={item.path} tool={item.tool} />
                </li>
              ))}
            </ul>
            {label === '常用工具' && favorites.length > 6 && (
              <Button aria-expanded={showAll} className="mt-1 min-h-9" onClick={() => setShowAll(value => !value)} size="sm" variant="ghost">
                {showAll ? '收起收藏' : `查看全部 ${favorites.length} 个收藏`}
              </Button>
            )}
          </section>
        ))}
      </div>
    </section>
  )
}

export function WorkspacePage() {
  const identity = useKeyBase()
  return (
    <div className="workspace-page max-w-6xl space-y-6" key={JSON.stringify(identity)}>
      <TaskInbox />
      <Shortcuts />
      <Tools />
    </div>
  )
}
