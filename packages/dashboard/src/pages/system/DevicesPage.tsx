import {
  ArrowRight,
  Clock3,
  Cpu,
  Plus,
  RefreshCw,
  WifiOff,
} from 'lucide-react'
import { Link, useSearchParams } from 'react-router'
import { useCallback, useState } from 'react'
import type { RegistryNode } from '@/lib/types'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { DevicePairingDialog } from '@/components/device/DevicePairingDialog'
import { DeviceInviteDialog } from '@/components/device/DeviceInviteDialog'
import { DeviceMailboxPanel } from '@/components/device/DeviceMailboxPanel'
import { mailboxTargetForRegistryNode } from '@/lib/deviceMailbox'
import { PaginationFooter } from '@/components/PaginationFooter'
import { PresenceBadge } from '@/components/PresenceBadge'
import { EmptyState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { Skeleton } from '@/components/ui/skeleton'
import { derivePresence } from '@/lib/presence'
import { Button } from '@/components/ui/button'
import { useRegistryList } from '@/lib/queries'
import { Card } from '@/components/ui/card'
import { encodeTreePath } from '@/lib/path'
import { cn } from '@/lib/utils'

function formatActivity(value?: string): string {
  if (!value) return '暂无记录'
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return value
  const elapsed = Math.max(0, Date.now() - timestamp)
  if (elapsed < 60_000) return '刚刚'
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)} 分钟前`
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)} 小时前`
  return new Date(timestamp).toLocaleString()
}

function devicePresence(node: RegistryNode) {
  return derivePresence({
    now: new Date().toISOString(),
    online: node.online === true,
    ...(node.lastSeenAt !== undefined ? { lastSeenAt: node.lastSeenAt } : {}),
  })
}

/**
 * 设备列表(对等 `tb device ls`)。`tb connect` / `tb mount fs` 是设备侧长驻 WS 进程,
 * 在设备端运行。Dashboard 审批配对，实际在线状态仍以列表为准。
 * registry delete 只允许叶节点,不能把带 shell/fs 后代的设备根伪装成可一键删除。
 */
export function DevicesPage() {
  const list = useRegistryList('device')
  const [searchParams, setSearchParams] = useSearchParams()
  const connectOpen = searchParams.get('connect') === '1'
  const [inviteOpen, setInviteOpen] = useState(false)
  const changeConnectOpen = (open: boolean) => {
    if (open) setInviteOpen(false)
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      if (open) next.set('connect', '1')
      else next.delete('connect')
      return next
    }, { replace: true })
  }
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null)

  // 数据源是 system/registry(存储态 TreeNode):只有裸 online + lastSeenAt,没有投影好的
  // presence。三态要在客户端派生 —— 这正是本页要解决的问题:online 位可能因拆除事件丢失
  // 而永久停在 true,只看布尔会把已失联的设备报成在线。
  const devices = (list.data?.items ?? [])
    .filter(n => n.kind === 'directory' && n.online !== undefined)
    .map(node => ({ node, presence: devicePresence(node) }))
  const counts = {
    offline: devices.filter(d => d.presence.state === 'offline').length,
    online: devices.filter(d => d.presence.state === 'online').length,
    stale: devices.filter(d => d.presence.state === 'stale').length,
  }

  const { refetch } = list
  const refresh = useCallback(async (deviceId?: string) => {
    const result = await refetch()
    if (result.isError) return false
    setRefreshedAt(Date.now())
    // Only a fresh registry result may confirm an invitation as online.
    return !!deviceId && !!result.data && result.data.pages.some(page => page.items.some(node =>
      node.kind === 'directory' && node.path === `device/${deviceId}` && devicePresence(node).state === 'online',
    ))
  }, [refetch])

  return (
    <div className="workspace-page">
      <PageHeader
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center text-xs text-muted-foreground">
              已有设备码？
              <Button className="min-h-10 px-1" onClick={() => changeConnectOpen(true)} size="sm" variant="link">
                连接设备
              </Button>
            </div>
            <Button className="min-h-10" onClick={() => setInviteOpen(true)} size="sm">
              <Plus />
              添加 Linux 设备
            </Button>
          </div>
        )}
        description="查看设备状态、打开已注册工具，管理离线任务。"
        title="设备"
      />

      <DevicePairingDialog
        onOpenChange={changeConnectOpen}
        onRefresh={() => void refresh()}
        open={connectOpen}
      />
      <DeviceInviteDialog
        checkOnline={refresh}
        onOpenChange={setInviteOpen}
        onPair={() => changeConnectOpen(true)}
        open={inviteOpen && !connectOpen}
      />

      {!list.isPending && !list.isError && devices.length > 0 && (
        <p aria-label="已加载设备摘要" className="mt-5 text-sm text-muted-foreground tabular-nums">
          {`已加载 ${devices.length} 台 · 在线 ${counts.online} · 疑似失联 ${counts.stale} · 离线 ${counts.offline}`}
        </p>
      )}

      <Card as="section" className="mt-4 min-w-0 overflow-hidden rounded-[16px]" variant="slab">
        <div className="flex min-h-12 flex-wrap items-center justify-between gap-3 border-b border-border/70 bg-[var(--juice-w4)] px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold tracking-tight">设备会话</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              离线设备保留注册路径，重新连接后自动复用。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <p aria-live="polite" className="flex items-center gap-1.5 text-[11px] tabular-nums text-muted-foreground">
              <Clock3 className="size-3.5" />
              {list.isRefetching
                ? '正在同步会话状态…'
                : refreshedAt
                  ? `刚刚更新 · ${new Date(refreshedAt).toLocaleTimeString()}`
                  : '状态来自最近一次列表读取'}
            </p>
            <Button disabled={list.isRefetching} onClick={() => void refresh()} size="sm" type="button" variant="outline">
              <RefreshCw className={cn(list.isRefetching && 'animate-spin')} />
              {list.isRefetching ? '正在刷新' : '刷新状态'}
            </Button>
          </div>
        </div>

        {list.isPending
          ? (
              <div className="grid gap-2.5 p-4">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-4/6" />
              </div>
            )
          : list.isError
            ? (
                <EmptyState
                  action={(
                    <Button onClick={() => void refresh()} size="sm" variant="outline">
                      <RefreshCw />
                      重试
                    </Button>
                  )}
                  icon={WifiOff}
                  title="设备状态读取失败"
                  tone="danger"
                  variant="inline"
                >
                  <p>{list.error.message}</p>
                </EmptyState>
              )
            : devices.length === 0
              ? (
                  <EmptyState
                    action={(
                      <Button onClick={() => setInviteOpen(true)} size="sm" variant="secondary">
                        <Plus />
                        连接第一台设备
                      </Button>
                    )}
                    icon={Cpu}
                    title="还没有设备接入"
                    variant="inline"
                  >
                    <p>Linux 可直接运行一次性命令，无需 Node.js。其他系统可用设备码配对。</p>
                  </EmptyState>
                )
              : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>设备路径</TableHead>
                        <TableHead className="hidden w-28 sm:table-cell">会话状态</TableHead>
                        <TableHead className="hidden md:table-cell">能力说明</TableHead>
                        <TableHead className="hidden w-44 lg:table-cell">最近活动</TableHead>
                        <TableHead className="w-28">
                          <span className="sr-only">操作</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {devices.map(({ node: device, presence }) => (
                        <TableRow key={device.path}>
                          <TableCell>
                            <div className="flex items-center gap-2 sm:gap-3">
                              <div className="min-w-0">
                                <Link className="block max-w-32 truncate font-mono text-xs font-medium text-foreground hover:underline sm:max-w-64 sm:text-[13px]" to={`/nodes/${encodeTreePath(device.path)}?tab=invoke`}>{device.path}</Link>
                                <p className="mt-0.5 hidden text-xs text-muted-foreground sm:block">设备</p>
                                <div className="mt-1.5 sm:hidden"><PresenceBadge state={presence.state} /></div>
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="hidden sm:table-cell">
                            <PresenceBadge state={presence.state} />
                          </TableCell>
                          <TableCell className="hidden max-w-80 whitespace-normal md:table-cell">
                            <p className="line-clamp-2 text-xs leading-5 text-muted-foreground">
                              {device.description || '设备通过反向通道注册的能力集合'}
                            </p>
                          </TableCell>
                          <TableCell className="hidden lg:table-cell" title={presence.lastSeenAt ?? device.updatedAt}>
                            <p className="font-mono text-xs text-foreground">
                              {formatActivity(presence.lastSeenAt ?? device.updatedAt)}
                            </p>
                            {(presence.lastSeenAt ?? device.updatedAt) && (
                              <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                                {new Date(
                                  (presence.lastSeenAt ?? device.updatedAt) as string,
                                ).toLocaleString()}
                              </p>
                            )}
                          </TableCell>
                          <TableCell>
                            <Button
                              aria-label={`打开 ${device.path}`}
                              asChild
                              size="sm"
                              variant="ghost"
                            >
                              <Link to={`/nodes/${encodeTreePath(device.path)}?tab=invoke`}>
                                查看工具
                                <ArrowRight className="hidden sm:block" />
                              </Link>
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
        {!list.isPending && !list.isError && (devices.length > 0 || Boolean(list.hasNextPage)) && (
          <PaginationFooter
            count={devices.length}
            hasNextPage={Boolean(list.hasNextPage)}
            isFetchingNextPage={list.isFetchingNextPage}
            onLoadMore={() => void list.fetchNextPage()}
            unit="台设备"
          />
        )}
      </Card>

      <DeviceMailboxPanel
        targets={devices.flatMap(({ node }) => {
          const target = mailboxTargetForRegistryNode(node)
          return target === null ? [] : [target]
        })}
      />

      <p className="mt-4 text-xs leading-5 text-muted-foreground">
        离线设备的工具仍可查看。支持离线投递的命令可排队等待设备上线；实时调用需要在线会话。
        疑似失联表示近期未收到存活信号，设备重连后将自动恢复状态。
      </p>
    </div>
  )
}
