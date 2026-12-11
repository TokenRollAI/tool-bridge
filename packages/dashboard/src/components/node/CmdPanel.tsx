import type { RJSFSchema } from '@rjsf/utils'
import { Braces, ChevronRight, ClipboardList, Play, SquareTerminal, TerminalSquare, TriangleAlert } from 'lucide-react'
import { Alert, Kbd, RadioGroup, Spinner } from '@tokenroll/juice/primitives'
import { lazy, Suspense, useEffect, useId, useState } from 'react'
import type { HelpCmd } from '@/lib/types'
import type { ApiError } from '@/lib/api'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { isFormFriendly, skeletonFromSchema } from '@/lib/schemaForm'
import { useInvalidate, useInvoke, useToolHelp } from '@/lib/queries'
import { ResultView } from '@/components/node/ResultView'
import { EmptyState } from '@/components/EmptyState'
import { Card, Surface } from '@/components/ui/card'
import { CliHint } from '@/components/node/CliHint'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { isPathSegmentSafe } from '@/lib/path'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

const SchemaFormRenderer = lazy(() => import('@/components/SchemaFormRenderer'))

const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

/** 变更型 tool 名 → 调用成功后失效该 profile 的全部查询(树/列表可能已变)。 */
const MUTATING = /^(write|update|delete|set|rm|remove|unmount|mount)$/i

/**
 * device shell 的 allow 白名单只编码在 h 文案里(core describeAllow 的三种形态),
 * 解析出来以标签呈现;不匹配则原样当普通说明文字。
 */
function parseShellAllow(h: string): { allow: string[] | 'all' | 'none', lead: string } | null {
  const m = /^(.*?)允许命令:\s*(.+?)(?:;其余拒绝)?$/.exec(h)
  if (!m) return null
  const lead = (m[1] ?? '').replace(/[;;]\s*$/, '').trim()
  const body = (m[2] ?? '').trim()
  if (body === '*') return { lead, allow: 'all' }
  if (body.startsWith('无')) return { lead, allow: 'none' }
  return { lead, allow: body.split(/[,,]\s*/).filter(Boolean) }
}

function CmdDoc({ h, standalone = false }: { h: string, standalone?: boolean }) {
  const parsed = parseShellAllow(h)
  if (!parsed) {
    return <p className={cn('w-full text-sm leading-6 text-muted-foreground', !standalone && 'sm:ml-auto sm:w-auto')}>{h}</p>
  }
  return (
    <div className={cn('flex w-full flex-wrap items-center gap-1.5 text-sm text-muted-foreground', !standalone && 'sm:ml-auto sm:w-auto')}>
      {parsed.lead && (
        <span>
          {parsed.lead}
          {' ·'}
        </span>
      )}
      <span className="text-[11px]">允许命令</span>
      {parsed.allow === 'all' && (
        <Badge className="font-mono text-[10px]" variant="warn">
          *(全部放行)
        </Badge>
      )}
      {parsed.allow === 'none' && (
        <Badge className="font-mono text-[10px]" variant="outline">
          无(默认拒绝)
        </Badge>
      )}
      {Array.isArray(parsed.allow)
        && parsed.allow.map(cmd => (
          <code
            className="inline-flex items-center rounded-[6px] bg-ok-soft px-1.5 py-0.5 font-mono text-[10px] leading-none text-ok"
            key={cmd}
          >
            {cmd}
          </code>
        ))}
      {Array.isArray(parsed.allow) && <span className="text-[11px]">其余拒绝</span>}
    </div>
  )
}

/**
 * 单条 cmd 的调用面板(CmdSpec 的通用渲染器):
 * inputSchema → rjsf 表单(可切 JSON 原文编辑);confirm=true 弹二次确认(语义在客户端);
 * Accept 可选 markdown(默认表现)/JSON;返回经 ResultView 展示。
 * `lazySchema`(mcp/http 节点):节点级 ~help 是索引形态(无 inputSchema),
 * 面板展开时经工具级 ~help 按需补水(两级披露)。
 */
export function CmdPanel({
  path,
  cmd,
  defaultOpen = false,
  hideHeader = false,
  lazySchema = false,
  variant = 'accordion',
}: {
  cmd: HelpCmd
  defaultOpen?: boolean
  hideHeader?: boolean
  lazySchema?: boolean
  path: string
  variant?: 'accordion' | 'dialog' | 'page'
}) {
  const [open, setOpen] = useState(defaultOpen)
  const page = variant === 'page'
  const dialog = variant !== 'accordion'
  const effectiveOpen = dialog || open
  const commandPath = cmd.path.replace(/^\/+/, '')
  const segmentSafe = isPathSegmentSafe(cmd.name)
  const lazyNeeded = segmentSafe && lazySchema && cmd.inputSchema === undefined
  const toolHelp = useToolHelp(path, cmd.name, lazyNeeded && effectiveOpen)
  const deliveryCapability = cmd.delivery ?? toolHelp.data?.cmds[0]?.delivery ?? 'realtime'
  const inputSchema = cmd.inputSchema ?? toolHelp.data?.cmds[0]?.inputSchema
  const hasSchema = inputSchema !== undefined && typeof inputSchema === 'object'
  const formFriendly = hasSchema && isFormFriendly(inputSchema)
  const [mode, setMode] = useState<'form' | 'json'>(formFriendly ? 'form' : 'json')
  const [formData, setFormData] = useState<unknown>(undefined)
  const [rawArgs, setRawArgs] = useState(() =>
    hasSchema && !formFriendly ? JSON.stringify(skeletonFromSchema(inputSchema), null, 2) : '{}',
  )
  const [rawErr, setRawErr] = useState<string | null>(null)
  const [accept, setAccept] = useState<'markdown' | 'json'>('markdown')
  const [delivery, setDelivery] = useState<'fallback' | 'mailbox' | 'realtime'>(
    deliveryCapability === 'mailbox' ? 'mailbox' : 'realtime',
  )
  const [deliveryError, setDeliveryError] = useState<string | null>(null)
  const [idempotencyKey, setIdempotencyKey] = useState('')
  const [ttl, setTtl] = useState('')
  const [pendingArgs, setPendingArgs] = useState<unknown | null>(null)
  const [workbenchTab, setWorkbenchTab] = useState<'cli' | 'result'>('result')
  const invoke = useInvoke()
  const invalidate = useInvalidate()
  const acceptId = useId()

  /** 当前编辑中的参数(CliHint 展示用;JSON 模式解析失败时回落 {})。 */
  const currentArgs = (() => {
    if (mode === 'form') return formData ?? {}
    try {
      return rawArgs.trim() === '' ? {} : JSON.parse(rawArgs)
    } catch {
      return {}
    }
  })()

  useEffect(() => {
    if (!lazyNeeded || inputSchema === undefined) return
    const pristine = rawArgs === '{}' && formData === undefined
    if (!pristine) return
    if (isFormFriendly(inputSchema)) setMode('form')
    else setRawArgs(JSON.stringify(skeletonFromSchema(inputSchema), null, 2))
  }, [lazyNeeded, inputSchema, rawArgs, formData])

  useEffect(() => {
    if (deliveryCapability === 'mailbox') setDelivery('mailbox')
    if (deliveryCapability === 'realtime') setDelivery('realtime')
  }, [deliveryCapability])

  const doInvoke = async (args: unknown) => {
    const ttlSeconds = delivery === 'realtime' || ttl.trim() === '' ? undefined : Number(ttl)
    if (ttlSeconds !== undefined && (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1)) {
      setDeliveryError('TTL 必须是正整数秒数')
      return
    }
    setDeliveryError(null)
    if (page) setWorkbenchTab('result')
    try {
      await invoke.mutateAsync({
        commandPath,
        historyIdentity: { path, tool: cmd.name },
        args,
        accept,
        ...(deliveryCapability === 'realtime' ? {} : { delivery }),
        ...(delivery === 'realtime' || idempotencyKey.trim() === ''
          ? {}
          : { idempotencyKey: idempotencyKey.trim() }),
        ...(delivery === 'realtime' || ttlSeconds === undefined ? {} : { ttlSeconds }),
      })
      if (MUTATING.test(cmd.name)) await invalidate()
    } catch {
      // Mutation 错误由 useInvoke 保留给 ResultView
    }
  }

  const submit = (args: unknown) => {
    if (cmd.confirm) setPendingArgs(args ?? {})
    else void doInvoke(args ?? {})
  }

  const submitRaw = () => {
    try {
      const parsed = rawArgs.trim() === '' ? {} : JSON.parse(rawArgs)
      setRawErr(null)
      submit(parsed)
    } catch {
      setRawErr('arguments 不是合法 JSON')
    }
  }

  const handleShortcut = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return
    if (invoke.isPending) return
    event.preventDefault()
    if (mode === 'json') {
      submitRaw()
    } else {
      submit(formData ?? {})
    }
  }

  const footer = (
    <div
      className={cn(
        'mt-4 flex flex-wrap items-center gap-2 border-t border-border/70 pt-3',
        dialog && 'mt-5 pt-4',
        page && 'pb-1',
      )}
    >
      <Label className="text-xs font-normal text-muted-foreground" htmlFor={acceptId}>
        结果格式
      </Label>
      <Select onValueChange={v => setAccept(v as 'markdown' | 'json')} value={accept}>
        <SelectTrigger className="h-8 w-32 font-mono text-xs" id={acceptId} size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem className="font-mono text-xs" value="markdown">
            markdown
          </SelectItem>
          <SelectItem className="font-mono text-xs" value="json">
            json
          </SelectItem>
        </SelectContent>
      </Select>
      {deliveryCapability !== 'realtime' && (
        <>
          {deliveryCapability === 'both'
            ? (
                <RadioGroup
                  aria-label="执行方式"
                  className="flex flex-wrap gap-1 rounded-[10px] bg-[var(--juice-w6)] p-1 shadow-[var(--juice-well-inset)]"
                  onValueChange={(next) => {
                    setDelivery(next as 'fallback' | 'mailbox' | 'realtime')
                    setDeliveryError(null)
                  }}
                  orientation="horizontal"
                  value={delivery}
                  variant="chip"
                >
                  {(['realtime', 'mailbox', 'fallback'] as const).map(policy => (
                    <RadioGroup.Item
                      className="min-h-7 rounded-[7px] bg-transparent px-2.5 font-mono text-xs text-muted-foreground data-[checked=true]:bg-card data-[checked=true]:font-semibold data-[checked=true]:text-foreground data-[checked=true]:shadow-[var(--juice-shadow-pill)] pointer-coarse:min-h-11"
                      key={policy}
                      value={policy}
                    >
                      {policy}
                    </RadioGroup.Item>
                  ))}
                </RadioGroup>
              )
            : <Badge variant="outline">执行方式 · mailbox</Badge>}
          {delivery !== 'realtime' && (
            <>
              <Input
                aria-describedby={deliveryError ? `${acceptId}-ttl-error` : undefined}
                aria-invalid={Boolean(deliveryError)}
                aria-label="Mailbox TTL seconds"
                className="h-8 w-24 font-mono text-xs tabular-nums"
                min="1"
                onChange={(event) => {
                  setTtl(event.target.value)
                  setDeliveryError(null)
                }}
                placeholder="TTL"
                type="number"
                value={ttl}
              />
              <Input
                aria-label="Mailbox idempotency key"
                className="h-8 min-w-36 flex-1 font-mono text-xs sm:max-w-56"
                onChange={event => setIdempotencyKey(event.target.value)}
                placeholder="idempotency key"
                value={idempotencyKey}
              />
            </>
          )}
        </>
      )}
      {formFriendly && (
        <Button
          className="text-xs text-muted-foreground sm:ml-auto"
          onClick={() => {
            if (mode === 'form') {
              setRawArgs(JSON.stringify(formData ?? {}, null, 2))
              setMode('json')
            } else {
              try {
                setFormData(rawArgs.trim() === '' ? {} : JSON.parse(rawArgs))
                setRawErr(null)
                setMode('form')
              } catch {
                setRawErr('arguments 不是合法 JSON,无法切回表单')
              }
            }
          }}
          size="sm"
          type="button"
          variant="ghost"
        >
          {mode === 'form' ? <Braces /> : <ClipboardList />}
          {mode === 'form' ? 'JSON 编辑' : '表单编辑'}
        </Button>
      )}
      {deliveryError && <p className="basis-full text-xs text-destructive" id={`${acceptId}-ttl-error`} role="alert">{deliveryError}</p>}
      <Button
        aria-label="调用"
        disabled={invoke.isPending}
        loading={invoke.isPending}
        onClick={mode === 'json' ? submitRaw : undefined}
        size="sm"
        type={mode === 'form' ? 'submit' : 'button'}
      >
        {!invoke.isPending && <Play />}
        <span>调用</span>
        {page && !invoke.isPending && (
          <Kbd aria-hidden="true" className="ml-1 hidden bg-primary-foreground/15 text-primary-foreground/80 sm:inline-flex">
            {isMac ? '⌘↵' : 'Ctrl↵'}
          </Kbd>
        )}
      </Button>
    </div>
  )

  const inputBody = (
    <>
      {lazyNeeded && toolHelp.isPending
        ? (
            <div className="grid gap-2.5">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-2/3" />
            </div>
          )
        : lazyNeeded && toolHelp.isError
          ? (
              <Alert role="alert" tone="danger">
                <p className="text-sm text-foreground">无法加载此命令的参数说明，请重试后再调用。</p>
                <Button className="mt-3" onClick={() => void toolHelp.refetch()} size="sm" variant="outline">重新加载参数</Button>
              </Alert>
            )
          : mode === 'form' && hasSchema
            ? (
                <Suspense
                  fallback={(
                    <div aria-label="正在加载表单引擎" className="grid gap-2.5" role="status">
                      <Skeleton className="h-9 w-full" />
                      <Skeleton className="h-9 w-5/6" />
                      <Skeleton className="h-8 w-32" />
                    </div>
                  )}
                >
                  <SchemaFormRenderer
                    formData={formData}
                    onChange={({ formData: next }) => setFormData(next)}
                    onSubmit={({ formData: next }) => submit(next)}
                    schema={inputSchema as RJSFSchema}
                  >
                    {footer}
                  </SchemaFormRenderer>
                </Suspense>
              )
            : (
                <div>
                  <Textarea
                    aria-label="arguments JSON"
                    className={cn(
                      'font-mono text-xs',
                      dialog && 'min-h-56',
                    )}
                    onChange={e => setRawArgs(e.target.value)}
                    rows={dialog ? 10 : 5}
                    spellCheck={false}
                    value={rawArgs}
                  />
                  {rawErr && <p className="mt-1.5 text-xs text-destructive">{rawErr}</p>}
                  {footer}
                </div>
              )}
    </>
  )

  const cliHintElement = (
    <CliHint
      args={currentArgs}
      commandPath={commandPath}
      delivery={deliveryCapability === 'realtime' ? undefined : delivery}
      idempotencyKey={delivery === 'realtime' || idempotencyKey.trim() === ''
        ? undefined
        : idempotencyKey.trim()}
      mode={page ? 'inline' : 'collapsible'}
      ttlSeconds={delivery === 'realtime' || ttl.trim() === '' ? undefined : Number(ttl)}
    />
  )

  const content = (
    <Collapsible className={cn(dialog && 'flex min-h-0 flex-1 flex-col')} onOpenChange={dialog ? undefined : setOpen} open={effectiveOpen}>
      {!hideHeader && (
        <div className={cn(dialog && 'shrink-0')}>
          {dialog
            ? (
                <div className={cn('flex min-w-0 flex-col gap-2', page && 'mb-5')}>
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {!page && <span className="font-mono text-lg font-semibold text-foreground sm:text-xl">{cmd.name}</span>}
                    <Badge variant="outline">
                      {{ read: '读取', write: '写入', call: '执行', register: '注册', admin: '管理' }[cmd.scope]}
                    </Badge>
                    {cmd.effect && cmd.effect !== cmd.scope && (
                      <Badge variant={cmd.effect === 'destructive' ? 'warn' : 'secondary'}>
                        {cmd.effect === 'destructive' && <TriangleAlert className="size-2.5" />}
                        {{ read: '读取操作', write: '写入操作', destructive: '破坏性操作' }[cmd.effect] ?? cmd.effect}
                      </Badge>
                    )}
                    {cmd.confirm && (
                      <Badge variant="destructive">
                        需要确认
                      </Badge>
                    )}
                  </div>
                  {cmd.h && <CmdDoc h={cmd.h} standalone={dialog} />}
                </div>
              )
            : (
                <CollapsibleTrigger
                  className={cn(
                    'flex w-full cursor-pointer flex-wrap items-center gap-2 px-3.5 py-2.5 text-left transition-colors sm:px-4',
                    'hover:bg-[var(--juice-w4)] focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset focus-visible:outline-none',
                    effectiveOpen && 'border-b border-border/70',
                  )}
                >
                  <ChevronRight
                    aria-hidden="true"
                    className={cn(
                      'size-3.5 shrink-0 text-muted-foreground transition-transform',
                      effectiveOpen && 'rotate-90',
                    )}
                  />
                  <span className="font-mono text-sm font-medium text-foreground">{cmd.name}</span>
                  <Badge variant="outline">
                    {{ read: '读取', write: '写入', call: '执行', register: '注册', admin: '管理' }[cmd.scope]}
                  </Badge>
                  {cmd.effect && cmd.effect !== cmd.scope && (
                    <Badge variant={cmd.effect === 'destructive' ? 'warn' : 'secondary'}>
                      {cmd.effect === 'destructive' && <TriangleAlert className="size-2.5" />}
                      {{ read: '读取操作', write: '写入操作', destructive: '破坏性操作' }[cmd.effect] ?? cmd.effect}
                    </Badge>
                  )}
                  {cmd.confirm && (
                    <Badge variant="destructive">
                      需要确认
                    </Badge>
                  )}
                  {cmd.h && <CmdDoc h={cmd.h} standalone={dialog} />}
                </CollapsibleTrigger>
              )}
        </div>
      )}

      <CollapsibleContent className={cn(dialog && !page && 'min-h-0 flex-1 overflow-y-auto')}>
        {page
          ? (
              <div className="grid min-w-0 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" onKeyDown={handleShortcut}>
                <Card className="min-w-0 rounded-[16px] p-5 sm:p-6" variant="slab">
                  <div className="mb-4 flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold tracking-tight">输入参数</h2>
                    {hasSchema && !formFriendly && (
                      <Badge variant="secondary">JSON 模式</Badge>
                    )}
                  </div>
                  {inputBody}
                </Card>

                <Card aria-label="调用结果" className="min-w-0 overflow-hidden rounded-[16px]" variant="slab">
                  <Tabs className="gap-0" onValueChange={v => setWorkbenchTab(v as 'cli' | 'result')} value={workbenchTab} variant="line">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-5 pt-2">
                      <TabsList className="h-10 gap-4 p-0" variant="line">
                        <TabsTrigger className="px-0 text-xs" value="result">
                          执行结果
                        </TabsTrigger>
                        <TabsTrigger className="px-0 text-xs" value="cli">
                          CLI / cURL
                        </TabsTrigger>
                      </TabsList>
                      {invoke.data && (
                        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                          {invoke.data.ms}
                          {' ms'}
                        </span>
                      )}
                    </div>

                    <TabsContent className="p-5 sm:p-6" value="result">
                      <h2 className="sr-only">执行结果</h2>
                      {invoke.isPending && (
                        <p className="mb-4 flex items-center gap-2 text-sm text-muted-foreground" role="status">
                          <Spinner size="xs" />
                          正在执行，请稍候…
                        </p>
                      )}
                      <ResultView
                        error={(invoke.error as ApiError | null) ?? null}
                        result={invoke.data}
                      />
                      {!invoke.data && !invoke.error && !invoke.isPending && (
                        <EmptyState
                          action={(
                            <Button onClick={() => setWorkbenchTab('cli')} size="sm" variant="outline">
                              <SquareTerminal />
                              查看等价 CLI / cURL
                            </Button>
                          )}
                          icon={TerminalSquare}
                          title="等待调用结果"
                          variant="inline"
                        >
                          填写参数后点击调用（或按
                          {' '}
                          {isMac ? '⌘ + Enter' : 'Ctrl + Enter'}
                          ），响应内容、耗时与下载操作会显示在这里。
                        </EmptyState>
                      )}
                    </TabsContent>

                    <TabsContent className="p-5 sm:p-6" value="cli">
                      <h2 className="mb-3 text-sm font-semibold tracking-tight">等价 CLI / cURL</h2>
                      <p className="mb-3 text-xs leading-5 text-muted-foreground">
                        实时同步当前表单参数与投递策略；访问密钥始终以
                        {' '}
                        <code className="font-mono text-foreground">$TB_SK</code>
                        {' '}
                        占位。
                      </p>
                      {cliHintElement}
                    </TabsContent>
                  </Tabs>
                </Card>
              </div>
            )
          : (
              <div className="min-w-0">
                <div className={cn('min-w-0 px-3.5 py-3.5 sm:px-4', dialog && 'px-1 py-4')}>
                  {inputBody}
                </div>
                <div aria-label="调用结果" className="min-w-0">
                  {invoke.isPending && (
                    <p className="mb-4 flex items-center gap-2 px-3.5 text-sm text-muted-foreground sm:px-4" role="status">
                      <Spinner size="xs" />
                      正在执行，请稍候…
                    </p>
                  )}
                  <ResultView
                    className="mt-4 px-3.5 pb-3.5 sm:px-4"
                    error={(invoke.error as ApiError | null) ?? null}
                    result={invoke.data}
                  />
                  {!invoke.data && !invoke.error && !invoke.isPending && dialog && (
                    <EmptyState icon={TerminalSquare} title="等待调用结果" variant="inline">
                      填写参数并执行后，响应、耗时以及复制和下载操作会显示在这里。
                    </EmptyState>
                  )}
                </div>
                <div className="min-w-0 px-3.5 pb-3.5 sm:px-4">
                  {cliHintElement}
                </div>
              </div>
            )}
      </CollapsibleContent>

      <AlertDialog onOpenChange={o => !o && setPendingArgs(null)} open={pendingArgs !== null}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="font-mono text-base">
              确认执行
              {' '}
              {cmd.name}
              ?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>
                <p className="text-sm">
                  该命令声明了
                  {' '}
                  <code className="font-mono">confirm</code>
                  {cmd.effect ? `(effect: ${cmd.effect})` : ''}
                  ，执行前需二次确认。
                </p>
                <Surface className="mt-2.5 max-h-40 max-w-full overflow-auto rounded-[10px] px-3 py-2" variant="recessed">
                  <pre className="text-left font-mono text-xs whitespace-pre-wrap break-words">
                    {JSON.stringify(pendingArgs, null, 2)}
                  </pre>
                </Surface>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const args = pendingArgs
                setPendingArgs(null)
                void doInvoke(args ?? {})
              }}
            >
              确认执行
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Collapsible>
  )

  if (dialog) {
    return (
      <section className="flex min-h-0 flex-1 flex-col" id={`cmd-${cmd.name}`}>
        {content}
      </section>
    )
  }

  return (
    <Card as="section" className="overflow-hidden rounded-[14px]" id={`cmd-${cmd.name}`} variant="slab">
      {content}
    </Card>
  )
}
