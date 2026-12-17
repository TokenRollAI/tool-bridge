import type { DiscoverResult } from '@tool-bridge/sdk/client'
import { BookOpen, Bot, Check, ChevronDown, Files, FolderGit2, PencilLine, Plus, Search, Wrench, X } from 'lucide-react'
import { Alert, InputGroup, InputGroupAddon, InputGroupInput, Spinner } from '@tokenroll/juice/primitives'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { withClient } from '@/lib/api'
import { cn } from '@/lib/utils'
import { type Candidate, candidates, checkMatch, exactInput, type Filter, filters, limit, searchInput } from './resources'
import { ContextEntries } from './ContextEntries'
import { ToolCommands } from './ToolCommands'

const icons = { tool: Wrench, context: Files, device: FolderGit2, agent: Bot, skill: BookOpen }

export function ResourcePicker({ reset, selected, toggle }: { reset: number, selected: string[], toggle: (uri: string) => void }) {
  const conn = useConn()
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [request, setRequest] = useState({ delay: 0 })
  const [result, setResult] = useState<DiscoverResult>()
  const [failed, setFailed] = useState(false)
  const [expanded, setExpanded] = useState<Candidate>()
  const [checking, setChecking] = useState('')
  const [warning, setWarning] = useState('')
  const pending = useRef<AbortController | null>(null)
  const term = query.trim()
  const params = searchInput(term, filter, conn.sk)
  const specifying = /^(context|skill|tool):\/\/[^/]+\/$/.test(term)
  const hint = term.startsWith('tool://') ? '在地址末尾补充一个命令名，例如 get。' : '在地址末尾补充条目路径，例如 Spec/Plan.md，保留大小写。'

  function refresh(value: string, scope: Filter, delay = 0) {
    setExpanded(undefined)
    setQuery(value)
    setFilter(scope)
    setResult(undefined)
    setFailed(false)
    setWarning('')
    setRequest({ delay })
  }

  useEffect(() => {
    const args = searchInput(term, filter, conn.sk)
    if (!args) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(() => {
      void withClient(conn, client => client.discover(args, { signal }))
        .then((data) => { if (!signal.aborted) setResult(data) })
        .catch(() => { if (!signal.aborted) setFailed(true) })
    }, request.delay)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [term, filter, conn, request])

  useEffect(() => () => {
    pending.current?.abort()
    pending.current = null
  }, [reset])

  async function choose(row: Candidate) {
    setWarning('')
    if (selected.includes(row.uri)) {
      toggle(row.uri)
      return
    }
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    controller.signal.addEventListener('abort', () => setChecking(''), { once: true })
    setChecking(row.uri)
    try {
      const page = await withClient(conn, client => client.discover(exactInput(row.uri), { signal: controller.signal }))
      if (controller.signal.aborted) return
      const issue = checkMatch(row, page, conn.sk)
      if (issue) setWarning(issue)
      else toggle(row.uri)
    } catch {
      if (!controller.signal.aborted) setWarning('暂时无法核对来源，请重新选择。')
    } finally {
      if (pending.current === controller) {
        pending.current = null
        setChecking('')
      }
    }
  }

  const rows = useMemo(() => result ? candidates(result, conn.sk) : [], [result, conn.sk])
  const empty = filter === 'all' && !term
  return (
    <section aria-label="可见资源" className="min-w-0">
      <form
        className="flex items-center gap-2 p-3 sm:p-4"
        onSubmit={(event) => {
          event.preventDefault()
          refresh(query, filter)
        }}
      >
        <InputGroup className="h-10 min-w-0 flex-1 rounded-lg">
          <InputGroupAddon><Search className="size-4 text-muted-foreground" /></InputGroupAddon>
          <InputGroupInput
            aria-label="搜索资源名称或 URI"
            autoComplete="off"
            className="min-w-0"
            maxLength={512}
            onChange={event => refresh(event.target.value, filter, 250)}
            placeholder="搜索名称或 URI"
            ref={input}
            spellCheck={false}
            value={query}
          />
          {query && (
            <InputGroupAddon>
              <Button
                aria-label="清空搜索"
                className="size-9"
                onClick={() => {
                  refresh('', filter)
                  input.current?.focus()
                }}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <X />
              </Button>
            </InputGroupAddon>
          )}
        </InputGroup>
        <Select
          onValueChange={(value) => { if (Object.hasOwn(filters, value)) refresh(query, value as Filter) }}
          value={filter}
        >
          <SelectTrigger aria-label="资源类型" className="h-10 w-28 rounded-lg"><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(filters).map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
      </form>
      <div className="flex items-center justify-between gap-2 border-y border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
        <h2 className="font-medium">当前账号可见</h2>
        <span aria-live="polite" className="tabular-nums">{result && `${rows.length} 项${result.partial ? ' · 部分结果' : ''}`}</span>
      </div>
      {warning && <Alert role="alert" tone="warn">{warning}</Alert>}
      {!params
        ? expanded?.hit.kind === 'tool'
          ? <ToolCommands checking={checking} choose={choose} parent={expanded} selected={selected} />
          : <p className="p-4 text-sm text-muted-foreground" role={specifying ? 'status' : 'alert'}>{specifying ? hint : '请填写公开名称或完整资源地址，例如 context://notes/Plan.md'}</p>
        : failed
          ? (
              <div className="flex items-center justify-between gap-2 p-4 text-sm" role="alert">
                暂时无法查找资源，请检查网关连接。
                <Button onClick={() => refresh(query, filter)} size="sm" variant="outline">重试</Button>
              </div>
            )
          : !result
              ? (
                  <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground" role="status">
                    <Spinner size="xs" />
                    正在查找资源…
                  </p>
                )
              : (
                  <>
                    {result.partial && <Alert role="status" tone="warn">结果不完整，请缩小范围。加入前会单独核对来源。</Alert>}
                    {result.state === 'ambiguous' && <Alert role="status" tone="warn">存在同名资源。设备项目请按设备地址选择，其他重名地址无法加入。</Alert>}
                    {!rows.length && (
                      <p className="p-4 text-sm leading-6 text-muted-foreground" role="status">
                        {empty ? '暂无可用地址。请先接入工具、创建 Context 或共享设备项目。' : '没有匹配的可见资源，请核对名称、地址或类型。'}
                      </p>
                    )}
                    <ul aria-label="资源搜索结果" className="max-h-[35dvh] divide-y divide-border/70 overflow-y-auto lg:max-h-[min(55dvh,34rem)]">
                      {rows.map((row, index) => {
                        const { uri, hit, reason } = row
                        const Icon = icons[hit.project ? 'device' : hit.kind]
                        const active = selected.includes(uri)
                        const canSpecify = !hit.project && !hit.selector && (hit.kind === 'context' || hit.kind === 'skill' || hit.kind === 'tool')
                        const target = hit.kind === 'tool' ? '命令' : '条目'
                        const browsing = expanded?.uri === uri
                        return (
                          <li key={uri + index}>
                            <div className={cn('flex items-center gap-1 px-2', active && 'bg-signal-soft/40')}>
                              <Button
                                aria-label={(active ? '取消选择 ' : '加入 ') + uri}
                                aria-pressed={active}
                                className="h-auto min-h-13 min-w-0 flex-1 justify-start gap-3 rounded-md px-2 py-2 text-left whitespace-normal [&_.j-btn-content]:w-full [&_.j-btn-content]:min-w-0"
                                disabled={!!reason || !!checking || (!active && selected.length >= limit)}
                                onClick={() => void choose(row)}
                                variant="ghost"
                              >
                                <Icon className={active ? 'text-signal' : 'text-muted-foreground'} />
                                <span className="min-w-0 flex-1">
                                  <code className="block text-[13px] font-medium [overflow-wrap:anywhere]">{uri}</code>
                                  {reason && <span className="text-xs">{reason}</span>}
                                  {!reason && hit.selector && <span className="text-xs text-muted-foreground">仅核对所属节点，内容待确认</span>}
                                </span>
                                {checking === uri ? <Spinner size="xs" /> : active ? <Check className="text-signal" /> : !reason && <Plus className="text-muted-foreground" />}
                              </Button>
                              {canSpecify && !reason && hit.kind === 'context' && (
                                <Button
                                  aria-expanded={browsing}
                                  aria-label={`${browsing ? '收起' : '浏览'} ${uri} 条目`}
                                  className="h-10 shrink-0 gap-1 rounded-md px-2 text-xs"
                                  onClick={() => setExpanded(browsing ? undefined : row)}
                                  size="sm"
                                  variant="ghost"
                                >
                                  {browsing ? '收起' : '浏览条目'}
                                  <ChevronDown className={browsing ? 'rotate-180' : ''} />
                                </Button>
                              )}
                              {canSpecify && !reason && (
                                <Button
                                  aria-label={`指定 ${uri} ${target}`}
                                  className="h-10 shrink-0 rounded-md px-2 text-xs text-muted-foreground"
                                  onClick={() => {
                                    refresh(uri + '/', filter)
                                    if (hit.kind === 'tool') setExpanded(row)
                                    else input.current?.focus()
                                  }}
                                  size="sm"
                                  title={'输入' + target}
                                  variant="ghost"
                                >
                                  {hit.kind === 'context' ? <PencilLine /> : '指定' + target}
                                </Button>
                              )}
                            </div>
                            {browsing && expanded && <ContextEntries checking={checking} choose={choose} parent={expanded} selected={selected} />}
                          </li>
                        )
                      })}
                    </ul>
                  </>
                )}
    </section>
  )
}
