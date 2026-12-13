import { Breadcrumbs, InputGroup, InputGroupAddon, InputGroupInput } from '@tokenroll/juice/primitives'
import { ArrowRight, Blocks, Folder, GitBranch, Plus, Search, X } from 'lucide-react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { type FormEvent, useMemo, useState } from 'react'
import { CommandWorkspace } from '@/components/node/CommandWorkspace'
import { KIND_ICON, KIND_WELL_CLASS } from '@/components/kind-icon'
import { AddToolWizard } from '@/components/add-tool/AddToolWizard'
import { PresenceBadge } from '@/components/PresenceBadge'
import { EmptyState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { Skeleton } from '@/components/ui/skeleton'
import { KindBadge } from '@/components/KindBadge'
import { useHelp, useTree } from '@/lib/queries'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { encodeTreePath } from '@/lib/path'
import { cn } from '@/lib/utils'

/** 列表浏览与画布消费同一可见树，按当前目录加载一层，不预拉远端全部命令。 */
export function ToolsPage() {
  const [params] = useSearchParams()
  const path = (params.get('path') ?? '').replace(/^\/+|\/+$/g, '')
  const tree = useTree(path, 1)
  const help = useHelp(path)
  const navigate = useNavigate()
  const [draft, setDraft] = useState('')
  const parts = path.split('/').filter(Boolean)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (draft.trim()) navigate(`/search?q=${encodeURIComponent(draft.trim())}`)
  }

  const allChildren = useMemo(() => tree.data?.children ?? [], [tree.data?.children])
  const query = draft.trim().toLowerCase()
  const filteredChildren = useMemo(() => {
    if (!query) return allChildren
    return allChildren.filter((node) => {
      const name = (node.path.split('/').at(-1) || '/').toLowerCase()
      const desc = (node.description ?? '').toLowerCase()
      return name.includes(query) || node.path.toLowerCase().includes(query) || desc.includes(query) || node.kind.toLowerCase().includes(query)
    })
  }, [allChildren, query])

  const breadcrumbItems = useMemo(() => [
    { href: '/tools', label: '全部连接' },
    ...parts.map((part, index) => ({
      href: `/tools?path=${encodeURIComponent(parts.slice(0, index + 1).join('/'))}`,
      label: part,
    })),
  ], [parts])

  return (
    <div className="workspace-page">
      <PageHeader
        actions={(
          <>
            <AddToolWizard
              trigger={(
                <Button size="sm">
                  <Plus />
                  添加工具
                </Button>
              )}
            />
            <Button asChild size="sm" variant="outline">
              <Link to={path ? `/nodes/${encodeTreePath(path)}` : '/canvas'}>
                <GitBranch />
                在能力树中查看
              </Link>
            </Button>
          </>
        )}
        breadcrumbs={(
          <Breadcrumbs
            ariaLabel="工具目录路径"
            items={breadcrumbItems}
            renderItem={(item, index, { isCurrent }) => (
              isCurrent
                ? <span className={cn('font-medium text-foreground', index > 0 && 'font-mono text-xs')}>{item.label}</span>
                : (
                    <Link
                      className={cn(
                        'rounded-[6px] px-1 py-0.5 text-muted-foreground transition-colors hover:bg-[var(--juice-w6)] hover:text-foreground',
                        index > 0 && 'font-mono text-xs',
                      )}
                      to={item.href ?? '/tools'}
                    >
                      {item.label}
                    </Link>
                  )
            )}
          />
        )}
        description="按连接浏览可见能力，输入即筛选当前目录，回车或点击全局搜索直达命令。"
        title="工具"
      />

      <form className="mt-6 flex flex-col gap-2 sm:flex-row" onSubmit={submit}>
        <InputGroup className="min-w-0 flex-1">
          <InputGroupAddon>
            <Search className="size-4 text-muted-foreground" />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="搜索工具命令"
            maxLength={1024}
            onChange={event => setDraft(event.target.value)}
            placeholder="筛选当前连接，或回车全局搜索命令…"
            value={draft}
          />
          {draft && (
            <InputGroupAddon className="gap-1.5 pr-1.5">
              {allChildren.length > 0 && (
                <Badge className="tabular-nums" variant="secondary">
                  {filteredChildren.length}
                  /
                  {allChildren.length}
                </Badge>
              )}
              <Button
                aria-label="清空筛选"
                onClick={() => setDraft('')}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <X />
              </Button>
            </InputGroupAddon>
          )}
        </InputGroup>
        <div className="grid shrink-0 grid-cols-2 gap-2">
          <Button className="h-10" disabled={!draft.trim()} type="submit">
            <Search />
            全局搜索
          </Button>
          <Button asChild className="h-10" variant="outline">
            <Link to="/search?scope=resources">查找资源</Link>
          </Button>
        </div>
      </form>

      <div className="mt-6">
        {tree.isPending
          ? (
              <div aria-label="正在加载工具连接" className="grid gap-3 sm:grid-cols-2">
                <Skeleton className="h-24 rounded-[16px]" />
                <Skeleton className="h-24 rounded-[16px]" />
              </div>
            )
          : tree.isError
            ? (
                <EmptyState
                  action={<Button onClick={() => void tree.refetch()} size="sm" variant="outline">重新加载</Button>}
                  icon={Blocks}
                  title="暂时无法读取连接"
                  tone="danger"
                >
                  连接可能已移除、当前档案没有访问权限，或网关暂时不可用。
                </EmptyState>
              )
            : (
                <>
                  {tree.data?.description && (
                    <p className="mb-5 text-sm leading-6 text-muted-foreground">{tree.data.description}</p>
                  )}
                  {allChildren.length > 0 && (
                    <section aria-label="工具连接" className="mb-6">
                      {filteredChildren.length === 0
                        ? (
                            <Card className="rounded-[16px] p-2" variant="slab">
                              <EmptyState
                                action={(
                                  <Button onClick={() => navigate(`/search?q=${encodeURIComponent(draft.trim())}`)} size="sm" variant="outline">
                                    去全局搜索「
                                    {draft.trim()}
                                    」
                                  </Button>
                                )}
                                icon={Search}
                                title="当前目录无匹配连接"
                                variant="inline"
                              >
                                可以直接按回车在全部命名空间中搜索命令。
                              </EmptyState>
                            </Card>
                          )
                        : (
                            <div className="grid gap-3 sm:grid-cols-2">
                              {filteredChildren.map((node) => {
                                const Icon = KIND_ICON[node.kind] ?? KIND_ICON.directory
                                const wellClass = KIND_WELL_CLASS[node.kind] ?? KIND_WELL_CLASS.directory
                                return (
                                  <Card
                                    className="group rounded-[16px] transition-[border-color,box-shadow]"
                                    interactive
                                    key={node.path}
                                    variant="slab"
                                  >
                                    <Link
                                      className="flex min-w-0 items-center gap-3.5 rounded-[16px] p-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                                      to={`/tools?path=${encodeURIComponent(node.path)}`}
                                    >
                                      <span className={cn('grid size-10 shrink-0 place-items-center rounded-[11px]', wellClass)}>
                                        <Icon className="size-4" strokeWidth={1.75} />
                                      </span>
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-2">
                                          <p className="truncate font-mono text-[13px] font-semibold text-foreground">
                                            {node.path.split('/').at(-1) || '/'}
                                          </p>
                                          <KindBadge kind={node.kind} />
                                        </div>
                                        <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">
                                          {node.description || '打开查看可用工具'}
                                        </p>
                                      </div>
                                      {node.presence && <PresenceBadge state={node.presence.state} />}
                                      <ArrowRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                                    </Link>
                                  </Card>
                                )
                              })}
                            </div>
                          )}
                    </section>
                  )}
                </>
              )}
      </div>

      {help.isPending
        ? <Skeleton aria-label="正在读取命令目录" className="mt-5 h-32 rounded-[16px]" />
        : help.isError
          ? (
              <EmptyState
                action={<Button onClick={() => void help.refetch()} size="sm" variant="outline">重新读取命令</Button>}
                icon={Blocks}
                title="命令目录暂不可用"
                tone="danger"
              >
                请检查连接或访问权限后重试。
              </EmptyState>
            )
          : (help.data?.cmds.length ?? 0) > 0
              ? (
                  <CommandWorkspace
                    cmds={help.data?.cmds ?? []}
                    key={path}
                    lazySchema={help.data?.node.kind === 'mcp' || help.data?.node.kind === 'http'}
                    path={path}
                  />
                )
              : !tree.isPending && !tree.isError && allChildren.length === 0
                  ? (
                      <EmptyState action={<AddToolWizard />} icon={Folder} title="这里还没有可见工具">
                        添加一个工具连接，或切换到有访问权限的连接档案。
                      </EmptyState>
                    )
                  : null}
    </div>
  )
}
