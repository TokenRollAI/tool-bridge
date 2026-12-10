import type { RJSFSchema } from '@rjsf/utils'
import { Braces, ChevronRight, ClipboardList, Play, TriangleAlert } from 'lucide-react'
import { lazy, Suspense, useEffect, useId, useState } from 'react'
import { Spinner } from '@tokenroll/juice/primitives'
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
import { isFormFriendly, skeletonFromSchema } from '@/lib/schemaForm'
import { useInvalidate, useInvoke, useToolHelp } from '@/lib/queries'
import { ResultView } from '@/components/node/ResultView'
import { CliHint } from '@/components/node/CliHint'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { isPathSegmentSafe } from '@/lib/path'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

const SchemaFormRenderer = lazy(() => import('@/components/SchemaFormRenderer'))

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
  lazySchema = false,
  variant = 'accordion',
}: {
  cmd: HelpCmd
  defaultOpen?: boolean
  lazySchema?: boolean
  path: string
  variant?: 'accordion' | 'dialog' | 'page'
}) {
  const [open, setOpen] = useState(defaultOpen)
  // dialog(弹窗)用"常开大编辑器"形态,DialogContent 已提供外框;accordion 仍是可折叠行。
  const page = variant === 'page'
  const dialog = variant !== 'accordion'
  const effectiveOpen = dialog || open
  // 唯一调用形态:~help 宣告的 cmd.path 是完整命令路径(含命令/工具叶子段),
  // 直接 POST 到它,body 即 arguments。
  const commandPath = cmd.path.replace(/^\/+/, '')
  const segmentSafe = isPathSegmentSafe(cmd.name)
  const lazyNeeded = segmentSafe && lazySchema && cmd.inputSchema === undefined
  const toolHelp = useToolHelp(path, cmd.name, lazyNeeded && effectiveOpen)
  const deliveryCapability = cmd.delivery ?? toolHelp.data?.cmds[0]?.delivery ?? 'realtime'
  const inputSchema = cmd.inputSchema ?? toolHelp.data?.cmds[0]?.inputSchema
  const hasSchema = inputSchema !== undefined && typeof inputSchema === 'object'
  // rjsf 渲染不了的形状(如缺 items 的 array)直接落 JSON 编辑,避免表单区出现错误文本。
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

  // 懒补水到位后一次性初始化编辑器形态(仅当用户尚未输入;guard 保证幂等)。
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
      // Mutation 错误由 useInvoke 保留给 ResultView；这里吞掉 Promise rejection，
      // 让卸载后的调用也能安全结算，不产生未处理拒绝。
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

  const footer = (
    <div
      className={cn(
        'mt-4 flex flex-wrap items-center gap-2 border-t border-border/70 pt-3',
        dialog && 'mt-5 pt-4',
        page && 'pb-1',
      )}
    >
      <label className="text-xs text-muted-foreground" htmlFor={acceptId}>
        结果格式
      </label>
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
                <fieldset className="flex flex-wrap gap-1 rounded-[10px] bg-[var(--juice-w6)] p-1 shadow-[var(--juice-well-inset)]">
                  <legend className="sr-only">执行方式</legend>
                  {(['realtime', 'mailbox', 'fallback'] as const).map(policy => (
                    <label className="relative cursor-pointer" key={policy}>
                      <input
                        checked={delivery === policy}
                        className="peer sr-only"
                        name={`${acceptId}-delivery`}
                        onChange={() => {
                          setDelivery(policy)
                          setDeliveryError(null)
                        }}
                        type="radio"
                        value={policy}
                      />
                      <span className="inline-flex min-h-7 items-center rounded-[7px] px-2.5 font-mono text-xs text-muted-foreground transition-[background-color,color,box-shadow] peer-checked:bg-card peer-checked:font-semibold peer-checked:text-foreground peer-checked:shadow-[var(--juice-shadow-pill)] peer-focus-visible:ring-2 peer-focus-visible:ring-ring pointer-coarse:min-h-11">{policy}</span>
                    </label>
                  ))}
                </fieldset>
              )
            : <Badge variant="outline">执行方式 · mailbox</Badge>}
          {delivery !== 'realtime' && (
            <>
              <Input
                aria-describedby={deliveryError ? `${acceptId}-ttl-error` : undefined}
                aria-invalid={Boolean(deliveryError)}
                aria-label="Mailbox TTL seconds"
                className="h-8 w-24 font-mono text-xs"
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
        disabled={invoke.isPending}
        loading={invoke.isPending}
        onClick={mode === 'json' ? submitRaw : undefined}
        size="sm"
        type={mode === 'form' ? 'submit' : 'button'}
      >
        {!invoke.isPending && <Play />}
        调用
      </Button>
    </div>
  )

  return (
    <Collapsible asChild onOpenChange={dialog ? undefined : setOpen} open={effectiveOpen}>
      <section
        className={cn(
          dialog
            ? 'flex min-h-0 flex-1 flex-col'
            : 'tb-slab overflow-hidden rounded-[14px]',
        )}
        id={`cmd-${cmd.name}`}
      >
        {/* 与 ~help 的层级观感对齐:默认只露 cmd 一行,schema 表单点开才展开 */}
        <header className={cn(dialog && 'shrink-0')}>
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
                <CollapsibleTrigger asChild>
                  <button
                    className={cn(
                      'flex w-full cursor-pointer flex-wrap items-center gap-2 px-3.5 py-2.5 text-left transition-colors sm:px-4',
                      'hover:bg-[var(--juice-w4)] focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset focus-visible:outline-none',
                      effectiveOpen && 'border-b border-border/70',
                    )}
                    type="button"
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
                  </button>
                </CollapsibleTrigger>
              )}
        </header>

        <CollapsibleContent className={cn(dialog && !page && 'min-h-0 flex-1 overflow-y-auto')}>
          <div className={cn('min-w-0', page && 'grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]')}>
            <div className={cn('min-w-0 px-3.5 py-3.5 sm:px-4', dialog && 'px-1 py-4', page && 'tb-slab rounded-[16px] p-5 sm:p-6')}>
              {page && <h2 className="mb-4 text-sm font-semibold tracking-tight">输入参数</h2>}
              {lazyNeeded && toolHelp.isPending
                ? (
                    <div className="grid gap-2.5">
                      <Skeleton className="h-9 w-full" />
                      <Skeleton className="h-9 w-2/3" />
                    </div>
                  )
                : lazyNeeded && toolHelp.isError
                  ? (
                      <div className="rounded-[12px] border border-destructive/30 bg-destructive-soft p-4 text-sm" role="alert">
                        <p className="text-foreground">无法加载此命令的参数说明，请重试后再调用。</p>
                        <Button className="mt-3" onClick={() => void toolHelp.refetch()} size="sm" variant="outline">重新加载参数</Button>
                      </div>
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
            </div>
            <div aria-label="调用结果" className={cn('min-w-0', page && 'tb-slab rounded-[16px] p-5 sm:p-6')}>
              {page && <h2 className="mb-4 text-sm font-semibold tracking-tight">执行结果</h2>}
              {invoke.isPending && (
                <p className="mb-4 flex items-center gap-2 text-sm text-muted-foreground" role="status">
                  <Spinner size="xs" />
                  正在执行，请稍候…
                </p>
              )}
              <ResultView
                className={page ? '' : 'mt-4 px-3.5 pb-3.5 sm:px-4'}
                error={(invoke.error as ApiError | null) ?? null}
                result={invoke.data}
              />
              {!invoke.data && !invoke.error && !invoke.isPending && dialog && (
                <div className="tb-well grid min-h-36 place-items-center px-5 py-8 text-center">
                  <div>
                    <p className="text-sm font-medium text-foreground">等待调用结果</p>
                    <p className="mt-1.5 max-w-sm text-xs leading-5 text-muted-foreground">
                      填写参数并执行后，响应、耗时以及复制和下载操作会显示在这里。
                    </p>
                  </div>
                </div>
              )}
            </div>
            <div className={cn('min-w-0', page && 'lg:col-span-2')}>
              <CliHint
                args={currentArgs}
                commandPath={commandPath}
                delivery={deliveryCapability === 'realtime' ? undefined : delivery}
                idempotencyKey={delivery === 'realtime' || idempotencyKey.trim() === ''
                  ? undefined
                  : idempotencyKey.trim()}
                ttlSeconds={delivery === 'realtime' || ttl.trim() === '' ? undefined : Number(ttl)}
              />
            </div>
          </div>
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
                  <pre className="tb-well mt-2.5 max-h-40 max-w-full overflow-auto px-3 py-2 text-left font-mono text-xs whitespace-pre-wrap break-words">
                    {JSON.stringify(pendingArgs, null, 2)}
                  </pre>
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
      </section>
    </Collapsible>
  )
}
