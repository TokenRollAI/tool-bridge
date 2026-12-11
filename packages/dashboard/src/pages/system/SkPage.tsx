import {
  Alert,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  KeyValueList,
  SegmentedControl,
  StatStrip,
} from '@tokenroll/juice/primitives'
import {
  Ban,
  Check,
  Copy,
  KeyRound,
  KeySquare,
  Plus,
  Search,
  ShieldOff,
  Trash2,
} from 'lucide-react'
import { useState } from 'react'
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useInvalidate, useInvoke, useSkList } from '@/lib/queries'
import { PaginationFooter } from '@/components/PaginationFooter'
import { type Scope, type SecretKeyInfo } from '@/lib/types'
import { ConfirmAction } from '@/components/ConfirmAction'
import { CopyButton } from '@/components/CopyButton'
import { EmptyState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { Card, Surface } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'
import { Badge } from '@/components/ui/badge'
import {
  buildSkWriteArgs,
  INITIAL_SK_FORM,
  type SkFormState,
} from './forms/skConfig'
import { SkFormFields } from './forms/SkFormFields'

type SkStatus = 'active' | 'disabled' | 'expired'
type StatusFilter = 'all' | SkStatus

const STATUS_FILTERS: Array<{ label: string, value: StatusFilter }> = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '有效' },
  { value: 'disabled', label: '已禁用' },
  { value: 'expired', label: '已过期' },
]

function getSkStatus(sk: SecretKeyInfo, now: number): SkStatus {
  if (sk.disabled) return 'disabled'
  if (sk.expiresAt && Date.parse(sk.expiresAt) <= now) return 'expired'
  return 'active'
}

function formatDate(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

function ScopeGroup({
  label,
  scopes,
  danger = false,
}: {
  danger?: boolean
  label: string
  scopes: Scope[]
}) {
  const occurrences = new Map<string, number>()
  return (
    <div className="flex items-start gap-2">
      <span
        className={`mt-0.5 w-12 shrink-0 font-mono text-[9px] tracking-[0.12em] ${danger ? 'text-destructive' : 'text-muted-foreground'}`}
      >
        {label}
      </span>
      {scopes.length === 0
        ? (
            <span className="text-[11px] text-muted-foreground">无规则</span>
          )
        : (
            <div className="flex flex-wrap gap-1.5">
              {scopes.map((scope) => {
                const baseKey = `${scope.pattern}:${scope.actions.join(',')}`
                const occurrence = (occurrences.get(baseKey) ?? 0) + 1
                occurrences.set(baseKey, occurrence)
                return (
                  <span
                    className={`inline-flex max-w-full flex-wrap items-center break-all rounded-[8px] border text-[10px] ${
                      danger
                        ? 'border-destructive/25 bg-destructive-soft/60'
                        : 'border-border/80 bg-[var(--juice-w4)]'
                    }`}
                    key={`${baseKey}:${occurrence}`}
                  >
                    <code className="border-r border-border/70 px-1.5 py-1 font-mono font-medium">{scope.pattern}</code>
                    <span className="px-1.5 py-1 font-mono text-muted-foreground">
                      {scope.actions.join(' · ')}
                    </span>
                  </span>
                )
              })}
            </div>
          )}
    </div>
  )
}

function ScopeSummary({ scopes, registerPaths }: { registerPaths?: string[], scopes: Scope[] }) {
  const allow = scopes.filter(scope => scope.effect !== 'deny')
  const deny = scopes.filter(scope => scope.effect === 'deny')
  return (
    <div className="grid min-w-0 gap-2.5">
      <ScopeGroup label="ALLOW" scopes={allow} />
      {deny.length > 0 && <ScopeGroup danger label="DENY" scopes={deny} />}
      {registerPaths && registerPaths.length > 0 && (
        <div className="flex items-start gap-2">
          <span className="mt-0.5 w-12 shrink-0 font-mono text-[9px] tracking-[0.12em] text-foreground">
            REGISTER
          </span>
          <div className="flex flex-wrap gap-1">
            {registerPaths.map(path => (
              <code
                className="rounded-[6px] border border-border bg-[var(--juice-w6)] px-1.5 py-0.5 font-mono text-[10px] text-foreground"
                key={path}
              >
                {path}
              </code>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function Lifecycle({ sk, status }: { sk: SecretKeyInfo, status: SkStatus }) {
  return (
    <div className="grid gap-1.5 text-[11px] tabular-nums">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">签发</span>
        <time className="font-mono" dateTime={sk.createdAt}>
          {sk.createdAt ? formatDate(sk.createdAt) : '未知'}
        </time>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">到期</span>
        {sk.expiresAt
          ? (
              <time
                className={`font-mono ${status === 'expired' ? 'text-warn' : ''}`}
                dateTime={sk.expiresAt}
                title={new Date(sk.expiresAt).toLocaleString()}
              >
                {formatDate(sk.expiresAt)}
              </time>
            )
          : (
              <span className="text-muted-foreground">永久</span>
            )}
      </div>
    </div>
  )
}

function StatusBadge({ status }: { status: SkStatus }) {
  if (status === 'disabled') {
    return (
      <Badge variant="destructive">
        <span className="size-1.5 rounded-full bg-current" />
        disabled
      </Badge>
    )
  }
  if (status === 'expired') {
    return (
      <Badge variant="warn">
        <span className="size-1.5 rounded-full bg-current" />
        expired
      </Badge>
    )
  }
  return (
    <Badge variant="ok">
      <span className="size-1.5 rounded-full bg-current" />
      active
    </Badge>
  )
}

function CreateSkDialog({
  onIssued,
}: {
  onIssued: (value: { id: string, secret: string }) => void
}) {
  const invoke = useInvoke()
  const invalidate = useInvalidate()
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState<SkFormState>(INITIAL_SK_FORM)
  const [err, setErr] = useState<string | null>(null)

  const resetDraft = () => {
    setForm(INITIAL_SK_FORM)
    setErr(null)
  }

  const submit = () => {
    let args: ReturnType<typeof buildSkWriteArgs>
    try {
      args = buildSkWriteArgs(form)
    } catch (buildError) {
      setErr((buildError as Error).message)
      return
    }

    invoke.mutate(
      {
        commandPath: 'system/sk/write',
        args,
      },
      {
        onSuccess: (response) => {
          const data = response.json as { key: { id: string }, secret: string }
          setOpen(false)
          onIssued({ id: data.key.id, secret: data.secret })
          resetDraft()
          invalidate('sk-list')
          setTimeout(() => invoke.reset(), 0)
        },
        onError: error => setErr(error.message),
      },
    )
  }

  return (
    <Dialog
      onOpenChange={(next) => {
        if (invoke.isPending) return
        setOpen(next)
        if (!next) {
          resetDraft()
          invoke.reset()
        }
      }}
      open={open}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus />
          签发 SK
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[92vh] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-3xl"
        onEscapeKeyDown={event => invoke.isPending && event.preventDefault()}
        onPointerDownOutside={event => invoke.isPending && event.preventDefault()}
        showCloseButton={!invoke.isPending}
      >
        <DialogHeader className="border-b border-border/80 px-5 py-5 sm:px-6">
          <DialogTitle>签发 Secret Key</DialogTitle>
          <DialogDescription>
            从身份开始，再定义权限与生命周期。deny 始终优先，无匹配默认拒绝。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-5 overflow-y-auto px-5 py-5 sm:px-6">
          <SkFormFields disabled={invoke.isPending} onChange={setForm} state={form} />
          {err && (
            <Alert role="alert" tone="danger">
              {err}
            </Alert>
          )}
        </div>

        <DialogFooter className="border-t border-border/80 bg-card px-5 py-4 sm:px-6">
          <Button
            disabled={invoke.isPending}
            onClick={() => setOpen(false)}
            type="button"
            variant="outline"
          >
            取消
          </Button>
          <Button disabled={invoke.isPending} loading={invoke.isPending} onClick={submit}>
            {invoke.isPending ? '正在签发…' : '签发并显示一次明文'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Secret Key 管理：签发、scope 约束、禁用与吊销。 */
export function SkPage() {
  const list = useSkList()
  const invoke = useInvoke()
  const invalidate = useInvalidate()
  const [issued, setIssued] = useState<{ id: string, secret: string } | null>(null)
  const [filter, setFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')

  const refresh = () => invalidate('sk-list')

  const setDisabled = (sk: SecretKeyInfo, disabled: boolean) =>
    invoke.mutateAsync(
      { commandPath: 'system/sk/update', args: { id: sk.id, patch: { disabled } } },
      {
        onSuccess: () => {
          toast.success(`${sk.owner} 的 SK 已${disabled ? '禁用' : '启用'}`)
          refresh()
        },
        onError: error => toast.error(error.message),
      },
    )

  const remove = async (sk: SecretKeyInfo) => {
    try {
      await invoke.mutateAsync({ commandPath: 'system/sk/delete', args: { id: sk.id } })
      toast.success(`${sk.id} 已吊销并删除`)
      await refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '吊销 Secret Key 失败')
      throw error
    }
  }

  const all = list.data?.items ?? []
  const now = Date.now()
  const statusCounts = all.reduce<Record<SkStatus, number>>(
    (counts, sk) => {
      counts[getSkStatus(sk, now)] += 1
      return counts
    },
    { active: 0, disabled: 0, expired: 0 },
  )
  const needle = filter.trim().toLowerCase()
  const items = all.filter((sk) => {
    const matchesText
      = needle === ''
        || [sk.id, sk.owner, sk.description ?? ''].some(value => value.toLowerCase().includes(needle))
    const matchesStatus = statusFilter === 'all' || getSkStatus(sk, now) === statusFilter
    return matchesText && matchesStatus
  })
  const hasFilters = needle !== '' || statusFilter !== 'all'

  return (
    <div className="workspace-page">
      <PageHeader
        actions={<CreateSkDialog onIssued={setIssued} />}
        description={(
          <>
            以身份、路径与动作组合最小权限；签发和吊销能力对等
            {' '}
            <code className="font-mono text-xs">tb sk</code>
            。
          </>
        )}
        title="访问密钥"
      />

      {!list.isPending && !list.isError && (
        <StatStrip.Root aria-label="Secret Key 状态概览" className="mt-6" columns={4}>
          <StatStrip.Item label="已加载密钥" value={all.length} />
          <StatStrip.Item label="有效" tone="ok" value={statusCounts.active} />
          <StatStrip.Item label="已禁用" tone={statusCounts.disabled > 0 ? 'danger' : 'neutral'} value={statusCounts.disabled} />
          <StatStrip.Item label="已过期" tone={statusCounts.expired > 0 ? 'warn' : 'neutral'} value={statusCounts.expired} />
        </StatStrip.Root>
      )}

      <Card aria-label="SK 列表" as="section" className="mt-5 min-w-0 overflow-hidden rounded-[16px]" variant="slab">
        <div className="flex flex-col gap-3 border-b border-border/70 bg-[var(--juice-w4)] px-4 py-3.5 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <div className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-card text-foreground shadow-[var(--juice-shadow-pill)]">
              <KeySquare aria-hidden="true" className="size-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold tracking-tight">访问身份</h2>
              <p className="text-xs tabular-nums text-muted-foreground">
                已加载
                {' '}
                {all.length}
                {' 把，当前显示 '}
                {items.length}
                {' 把'}
              </p>
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
            <InputGroup className="min-w-0 sm:w-64">
              <InputGroupAddon>
                <Search className="size-3.5 text-muted-foreground" />
              </InputGroupAddon>
              <InputGroupInput
                aria-label="搜索 Secret Key"
                onChange={event => setFilter(event.target.value)}
                placeholder="搜索 owner、用途或 id"
                value={filter}
              />
            </InputGroup>
            <div className="overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <SegmentedControl
                aria-label="按状态过滤"
                className="w-max rounded-[10px] bg-[var(--juice-w6)] p-1 shadow-[var(--juice-well-inset)] [&_.j-morph-pill]:bg-card [&_.j-morph-pill]:shadow-[var(--juice-shadow-pill)] [&_.j-seg-btn]:min-h-7 [&_.j-seg-btn]:rounded-[7px] [&_.j-seg-btn]:px-2.5 [&_.j-seg-btn]:text-xs"
                onChange={setStatusFilter}
                options={STATUS_FILTERS.map(option => ({
                  label: (
                    <>
                      {option.label}
                      <span className="ml-1.5 font-mono text-[10px] tabular-nums opacity-65">
                        {option.value === 'all' ? all.length : statusCounts[option.value]}
                      </span>
                    </>
                  ),
                  value: option.value,
                }))}
                value={statusFilter}
              />
            </div>
          </div>
        </div>

        {list.isPending
          ? (
              <div className="grid gap-3 p-5">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-4/5" />
              </div>
            )
          : list.isError
            ? (
                <EmptyState
                  action={(
                    <Button onClick={() => void list.refetch()} size="sm" variant="outline">
                      重新加载
                    </Button>
                  )}
                  icon={ShieldOff}
                  title="无法加载 Secret Key"
                  tone="danger"
                  variant="inline"
                >
                  <p>{list.error.message}</p>
                </EmptyState>
              )
            : items.length === 0
              ? (
                  <EmptyState
                    action={
                      hasFilters
                        ? (
                            <Button
                              onClick={() => {
                                setFilter('')
                                setStatusFilter('all')
                              }}
                              size="sm"
                              variant="outline"
                            >
                              清除筛选
                            </Button>
                          )
                        : undefined
                    }
                    icon={KeySquare}
                    title={hasFilters ? '没有符合当前条件的 SK' : '还没有签发任何 SK'}
                    variant="inline"
                  >
                    <p>{hasFilters ? '调整搜索词或状态过滤。' : '从右上角签发一把最小权限 SK。'}</p>
                  </EmptyState>
                )
              : (
                  <div className="overflow-x-auto">
                    <Table className="w-full">
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-[300px]">身份与标识</TableHead>
                          <TableHead className="hidden md:table-cell">权限边界</TableHead>
                          <TableHead className="hidden w-[170px] lg:table-cell">生命周期</TableHead>
                          <TableHead className="w-[100px]">状态</TableHead>
                          <TableHead className="w-[92px]">
                            <span className="sr-only">操作</span>
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {items.map((sk) => {
                          const status = getSkStatus(sk, now)
                          const description = sk.description?.trim()
                          return (
                            <TableRow className="group align-top" key={sk.id}>
                              <TableCell className="py-4">
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <p className="truncate font-mono text-sm font-semibold text-foreground">
                                      {sk.owner}
                                    </p>
                                  </div>
                                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                    <code className="max-w-48 truncate font-mono text-xs text-muted-foreground">{sk.id}</code>
                                    <CopyButton label="复制 id" value={sk.id} />
                                  </div>
                                  {description && (
                                    <p className="mt-1.5 line-clamp-2 text-xs leading-5 text-muted-foreground">
                                      {description}
                                    </p>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className="hidden py-4 tabular-nums md:table-cell">
                                {sk.scopes.length}
                                {' 条规则'}
                              </TableCell>
                              <TableCell className="hidden py-4 lg:table-cell">
                                <Lifecycle sk={sk} status={status} />
                              </TableCell>
                              <TableCell className="py-4">
                                <StatusBadge status={status} />
                              </TableCell>
                              <TableCell className="py-4">
                                <Sheet side="right">
                                  <SheetTrigger asChild>
                                    <Button aria-label={`查看 ${sk.owner} 的密钥详情`} size="sm" variant="ghost">详情</Button>
                                  </SheetTrigger>
                                  <SheetContent className="w-full max-w-full bg-panel sm:max-w-[440px]" side="right">
                                    <SheetHeader className="bg-card">
                                      <div className="flex items-center gap-2 pr-8">
                                        <SheetTitle className="font-mono">{sk.owner}</SheetTitle>
                                        <StatusBadge status={status} />
                                      </div>
                                      <SheetDescription>{description || '访问密钥详情'}</SheetDescription>
                                    </SheetHeader>
                                    <SheetBody className="space-y-5">
                                      <KeyValueList.Root>
                                        <KeyValueList.Item
                                          action={<CopyButton label="复制 id" value={sk.id} />}
                                          label="Key ID"
                                          value={sk.id}
                                        />
                                        <KeyValueList.Item label="Owner" value={sk.owner} />
                                        <KeyValueList.Item label="签发时间" value={sk.createdAt ? formatDate(sk.createdAt) : '未知'} />
                                        <KeyValueList.Item label="到期时间" value={sk.expiresAt ? formatDate(sk.expiresAt) : '永久'} />
                                      </KeyValueList.Root>
                                      <div>
                                        <h3 className="mb-2.5 text-sm font-semibold">权限边界</h3>
                                        <ScopeSummary registerPaths={sk.registerPaths} scopes={sk.scopes} />
                                      </div>
                                    </SheetBody>
                                    <SheetFooter className="bg-card">
                                      {sk.disabled
                                        ? (
                                            <Button
                                              aria-label="启用"
                                              disabled={invoke.isPending}
                                              onClick={() => { void setDisabled(sk, false).catch(() => {}) }}
                                              size="sm"
                                              title="启用"
                                              variant="outline"
                                            >
                                              <Check />
                                              启用
                                            </Button>
                                          )
                                        : (
                                            <ConfirmAction
                                              actionLabel="禁用"
                                              description={<p>禁用后该 SK 的所有请求会立即被拒绝（引用它的 Agent/设备随即断开）。可随时重新启用。</p>}
                                              onConfirm={async () => { await setDisabled(sk, true) }}
                                              title={`禁用 ${sk.id}?`}
                                              trigger={(
                                                <Button
                                                  aria-label="禁用"
                                                  disabled={invoke.isPending}
                                                  size="sm"
                                                  title="禁用"
                                                  variant="outline"
                                                >
                                                  <Ban />
                                                  禁用
                                                </Button>
                                              )}
                                            />
                                          )}
                                      <ConfirmAction
                                        actionLabel="吊销并删除"
                                        description={
                                          <p>删除后当前区域通常很快拒绝该 SK；CF KV 向其它边缘传播常需约 60 秒，且可能更久。此操作不可撤销。</p>
                                        }
                                        onConfirm={() => remove(sk)}
                                        title={`吊销并删除 ${sk.id}?`}
                                        trigger={(
                                          <Button
                                            aria-label="吊销并删除"
                                            size="sm"
                                            title="吊销并删除"
                                            variant="ghost"
                                          >
                                            <Trash2 className="text-destructive" />
                                            吊销
                                          </Button>
                                        )}
                                      />
                                    </SheetFooter>
                                  </SheetContent>
                                </Sheet>
                              </TableCell>
                            </TableRow>
                          )
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
        {!list.isPending && !list.isError && (
          <PaginationFooter
            count={all.length}
            hasNextPage={Boolean(list.hasNextPage)}
            isFetchingNextPage={list.isFetchingNextPage}
            onLoadMore={() => void list.fetchNextPage()}
            unit="把 SK"
          />
        )}
      </Card>

      <Dialog open={issued !== null}>
        <DialogContent className="p-5 sm:p-6" showCloseButton={false}>
          <DialogHeader>
            <div className="mb-1 grid size-10 place-items-center rounded-[10px] bg-signal-soft text-signal">
              <KeyRound aria-hidden="true" className="size-5" />
            </div>
            <DialogTitle className="text-base">SK 已签发，明文仅显示这一次</DialogTitle>
            <DialogDescription>
              服务端只存 sha256 哈希。关闭后无法找回，请立即复制到安全的凭证管理器。
            </DialogDescription>
          </DialogHeader>
          <Surface className="grid gap-2 rounded-[10px] p-3" variant="recessed">
            <p className="font-mono text-[11px] text-muted-foreground">{issued?.id}</p>
            <div className="flex items-start gap-2">
              <code className="min-w-0 flex-1 rounded-[8px] border border-border/80 bg-card px-3 py-2.5 font-mono text-xs leading-5 break-all">
                {issued?.secret}
              </code>
              <Button
                aria-label="复制 SK 明文"
                onClick={async () => {
                  if (!issued) return
                  try {
                    await navigator.clipboard.writeText(issued.secret)
                    toast.success('已复制到剪贴板')
                  } catch {
                    toast.error('复制失败，请手动选择明文')
                  }
                }}
                size="icon-sm"
                variant="outline"
              >
                <Copy />
              </Button>
            </div>
          </Surface>
          <DialogFooter>
            <Button onClick={() => setIssued(null)}>我已安全保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
