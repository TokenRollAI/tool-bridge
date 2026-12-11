import { ArrowLeft, ArrowUpRight, TerminalSquare, TriangleAlert } from 'lucide-react'
import { Link, useLocation, useParams, useSearchParams } from 'react-router'
import { useProcessSessionCommands } from '@/lib/useProcessSessionCommands'
import { DeviceSessionPanel } from '@/components/node/DeviceSessionPanel'
import { CommandWorkspace } from '@/components/node/CommandWorkspace'
import { FavoriteToolButton } from '@/components/FavoriteToolButton'
import { decodeTreePath, encodeTreePath } from '@/lib/path'
import { safeToolReturnPath } from '@/lib/toolNavigation'
import { CmdPanel } from '@/components/node/CmdPanel'
import { sessionCommands } from '@/lib/deviceSession'
import { CopyButton } from '@/components/CopyButton'
import { EmptyState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { Skeleton } from '@/components/ui/skeleton'
import { useSession } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { useHelp } from '@/lib/queries'

const SCOPE_LABEL = {
  admin: '管理',
  call: '执行',
  read: '读取',
  register: '注册',
  write: '写入',
} as const

/** 独立调用页只持有定位信息；表单、确认与执行继续由 CmdPanel 单点负责。 */
export function ToolPage() {
  const { '*': splat = '' } = useParams()
  const [params] = useSearchParams()
  const location = useLocation()
  const { active, revision } = useSession()
  const path = decodeTreePath(splat).replace(/\/+$/, '')
  const tool = params.get('tool')
  const help = useHelp(path)
  const sessionCmds = useProcessSessionCommands(path, help.data?.cmds ?? [])
  const command = help.data?.cmds.find(cmd => cmd.name === tool)
  const from = safeToolReturnPath((location.state as { from?: unknown } | null)?.from)
  const returnLabel = from.startsWith('/search')
    ? '返回搜索结果'
    : from === '/' ? '返回工作台' : from.startsWith('/nodes/') || from === '/canvas' ? '返回能力树' : from.startsWith('/manage/devices') ? '返回设备' : '返回工具列表'
  const copyablePath = command
    ? `/${command.path.replace(/^\/+/, '')}`
    : `/${path}`

  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-7 lg:px-10">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Button asChild size="sm" variant="ghost">
          <Link to={from}>
            <ArrowLeft />
            {returnLabel}
          </Link>
        </Button>
        <Button asChild size="sm" variant="outline">
          <Link to={`/nodes/${encodeTreePath(path)}`}>
            <ArrowUpRight />
            查看所属节点
          </Link>
        </Button>
      </div>

      <PageHeader
        bordered
        className="mb-6"
        description={command?.h}
        subtitle={(
          <span className="inline-flex max-w-full items-center gap-1 rounded-[7px] bg-[var(--juice-w6)] py-0.5 pr-1 pl-2 font-mono text-xs text-muted-foreground">
            <span className="truncate">{copyablePath}</span>
            <CopyButton className="size-5 shrink-0" label="复制命令路径" value={copyablePath} />
          </span>
        )}
        title={<span className="font-mono">{tool || '选择一个命令'}</span>}
        titleMeta={command && (
          <>
            <FavoriteToolButton path={path} tool={command.name} />
            <Badge variant="outline">{SCOPE_LABEL[command.scope]}</Badge>
            {command.effect && command.effect !== command.scope && (
              <Badge variant={command.effect === 'destructive' ? 'warn' : 'secondary'}>
                {command.effect === 'destructive' && <TriangleAlert className="size-2.5" />}
                {{ destructive: '破坏性操作', read: '读取操作', write: '写入操作' }[command.effect] ?? command.effect}
              </Badge>
            )}
            {command.confirm && <Badge variant="destructive">需确认</Badge>}
          </>
        )}
      />

      {help.isPending
        ? (
            <div aria-label="正在加载工具" className="grid gap-5 lg:grid-cols-2">
              <Skeleton className="h-96 rounded-[16px]" />
              <Skeleton className="h-96 rounded-[16px]" />
            </div>
          )
        : help.isError
          ? (
              <EmptyState
                action={<Button onClick={() => void help.refetch()} variant="outline">重新加载</Button>}
                icon={TerminalSquare}
                title="暂时无法打开工具"
                tone="danger"
              >
                工具可能已移除、当前连接没有访问权限，或网关暂时不可用。请检查当前连接后重试。
              </EmptyState>
            )
          : tool && !command
            ? <EmptyState icon={TerminalSquare} title="此命令已不可用">该工具的命令或访问权限已改变，请返回工具列表重新选择。</EmptyState>
            : sessionCommands(sessionCmds)
              ? <DeviceSessionPanel cmds={sessionCmds} />
              : command
                ? (
                    <CmdPanel
                      cmd={command}
                      hideHeader
                      key={`${active?.id}:${active?.baseUrl}:${revision}:${path}:${command.name}`}
                      lazySchema={help.data?.node.kind === 'mcp' || help.data?.node.kind === 'http'}
                      path={path}
                      variant="page"
                    />
                  )
                : <CommandWorkspace cmds={help.data?.cmds ?? []} lazySchema={false} path={path} />}
    </div>
  )
}
