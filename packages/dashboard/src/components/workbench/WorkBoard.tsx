import { groupWork, type WorkChange, type WorkGoal, type WorkReason, type WorkSnapshot } from '@tool-bridge/sdk/client'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Alert, Checkbox } from '@tokenroll/juice/primitives'
import { useQueryClient } from '@tanstack/react-query'
import { Plus, RefreshCw } from 'lucide-react'
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { collaborationError, localTime } from '@/components/collaboration/shared'
import { ConfirmAction } from '@/components/ConfirmAction'
import { ApiError, withClient } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { Surface } from '@/components/ui/card'
import { useKeyBase } from '@/lib/queries'
import { WorkEditor, type WorkPanel } from './WorkEditor'
import { LocalDiscovery } from './LocalDiscovery'

const statuses: Record<WorkGoal['status'], string> = {
  attention: '需要判断', active: '进行中', accepted: '已验收', closed: '已结束',
}
const reasons: Record<WorkReason, string> = {
  verify: '待核实', changes: '待修改', due: '已到跟进时间', review: '待验收',
  active: '等待交付', accepted: '已验收', checked: '已核实', cancelled: '已取消',
}

function Goals({ snapshot, open, onlyAttention, filter, clearUnavailable }: {
  clearUnavailable: () => void
  filter: (value: boolean) => void
  onlyAttention: boolean
  open: (panel: WorkPanel) => void
  snapshot: WorkSnapshot
}) {
  const { counts, goals } = groupWork(snapshot)
  const visible = onlyAttention ? goals.filter(goal => goal.status === 'attention') : goals
  return (
    <section aria-label="我的目标" className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1">
          <h2 className="font-semibold tabular-nums">
            {counts.total ? `${counts.total} 个目标，${counts.attention} 个需要判断` : '从已发出的委托开始跟进'}
          </h2>
          <p className="text-xs text-muted-foreground">当前登录的所有工作空间 · 同一目标只计一次</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm [&_.j-toggle-label]:min-h-10">
          {(counts.total > 0 || onlyAttention) && <Checkbox checked={onlyAttention} label="只看待判断" onChange={filter} />}
          <Button className="min-h-10" onClick={() => open({ mode: 'add' })} size="sm">
            <Plus />
            从已发出添加跟进
          </Button>
        </div>
      </div>
      {snapshot.unavailable > 0 && (
        <Alert role="alert" tone="warn">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{`有 ${snapshot.unavailable} 项委托已不可见。目标状态和统计仅依据可见部分。`}</span>
            <Button className="min-h-9" onClick={clearUnavailable} size="sm" variant="outline">清除不可见跟进</Button>
          </div>
        </Alert>
      )}
      {!counts.total && !snapshot.unavailable && (
        <p className="text-sm leading-6 text-muted-foreground">可把多项委托放在同一目标下，约定下次跟进时间。交付后，在这里核对报告并验收。</p>
      )}
      {onlyAttention && !visible.length && counts.total > 0 && (
        <p className="text-sm text-muted-foreground" role="status">当前可见目标中没有待判断的事项。取消筛选可查看全部目标。</p>
      )}
      {visible.map(({ goal, status, mixed, items }) => (
        <Surface as="section" className="min-w-0 rounded-lg!" key={goal} variant="flat">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-3 pb-2">
            <h3 className="text-base font-semibold [overflow-wrap:anywhere]" dir="auto">{goal}</h3>
            <span className={status === 'attention' ? 'text-xs font-medium text-signal' : 'text-xs text-muted-foreground'}>
              {mixed ? '部分已验收，仍有待修改' : statuses[status]}
            </span>
          </div>
          <ul className="divide-y divide-border/70 px-4">
            {items.map(item => (
              <li className="flex flex-wrap items-center gap-x-3 py-2 text-xs" key={item.id}>
                <div className="min-w-0 flex-1 basis-48 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className={item.reason === 'verify' || item.reason === 'due' ? 'font-medium text-warn' : 'font-medium'}>
                      {item.state === 'pending' && item.reason === 'active' ? '等待领取' : reasons[item.reason]}
                    </span>
                    <code className="truncate" title={item.to}>{item.to}</code>
                  </div>
                  <div className="flex flex-wrap gap-x-2 text-muted-foreground tabular-nums">
                    <span title={item.id}>{item.id.slice(0, 8)}</span>
                    <span>{item.followAt ? `跟进 ${localTime(item.followAt)}` : `更新 ${localTime(item.updatedAt)}`}</span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button className="min-h-9" onClick={() => open({ mode: 'edit', id: item.id })} size="sm" variant="ghost">调整跟进</Button>
                  <Button className="min-h-9" onClick={() => open({ mode: 'view', id: item.id })} size="sm" variant="outline">
                    {item.reason === 'review' || item.reason === 'changes' ? '核对报告' : item.reason === 'verify' ? '核实原委托' : '查看原委托'}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </Surface>
      ))}
    </section>
  )
}

type Props = {
  attach?: { close: () => void, id?: string }
  onRevoke?: () => void
}

// Scoped to the mounted login. Never cache reports, drafts or mutation variables.
export default function WorkBoard({ attach, onRevoke }: Props) {
  const conn = useConn()
  const base = useKeyBase()
  const cache = useQueryClient()
  const [snapshot, setSnapshot] = useState<WorkSnapshot>()
  const [panel, open] = useState<WorkPanel | undefined>(() => attach && (attach.id ? { mode: 'view', id: attach.id } : { mode: 'add' }))
  const [clearing, setClearing] = useState<WorkSnapshot>()
  const [previewLogin, setPreviewLogin] = useState<string>()
  const login = JSON.stringify(base)
  const previewing = previewLogin === login
  const [onlyAttention, filter] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const receivedAt = useRef(0)
  const writing = useRef<AbortController | null>(null)

  function fail(cause: unknown, action: 'load' | 'save' | 'task') {
    const status = cause instanceof ApiError ? cause.status : 0
    const unsupported = (action === 'load' && status === 404) || [405, 501].includes(status)
    if (status === 401 || status === 403 || (status === 404 && !unsupported)) {
      const lists = { queryKey: [...base, 'collaboration-list'] }
      void cache.cancelQueries(lists)
      cache.setQueriesData(lists, () => ({ pages: [], pageParams: [] }))
      cache.removeQueries({ queryKey: [...base, 'workbench-position'] })
      cache.setQueryData([...base, 'workbench-reviews'], [])
      filter(false)
      onRevoke?.()
    }
    setSnapshot(undefined)
    setNotice('')
    if (!attach) open(undefined)
    setError(unsupported
      ? '当前网关不支持按目标跟进。请升级网关，仍可在近期委托中查看任务。'
      : status === 409
        ? '跟进记录或委托状态已变化。请刷新后重新核对。'
        : action === 'save' && (!status || status >= 500)
          ? '未能确认是否保存成功。请先刷新，核对最新结果。'
          : collaborationError(cause))
  }

  function receive(result: WorkSnapshot) {
    receivedAt.current = performance.now()
    setSnapshot(result)
    setNotice('')
  }

  const paused = !!attach || !!panel || !!clearing || previewing || saving
  const loadError = useEffectEvent((cause: unknown) => fail(cause, 'load'))
  useEffect(() => {
    if (error || (snapshot && paused)) return
    const controller = new AbortController()
    const { signal } = controller
    let requested = false
    function read() {
      if (requested || signal.aborted) return
      requested = true
      void withClient(conn, client => client.tasks.work({}, { signal })).then(
        (result) => { if (!signal.aborted) receive(result) },
        (cause) => { if (!signal.aborted) loadError(cause) },
      )
    }
    function resume() {
      if (!document.hidden) read()
    }
    let timer: number | undefined
    if (!snapshot) read()
    else {
      // Compare server timestamps only. Subtract elapsed time when an editor closes.
      const observed = Date.parse(snapshot.observedAt)
      const next = Math.min(...snapshot.items.flatMap((item) => {
        const at = item.followAt ? Date.parse(item.followAt) : 0
        return at > observed ? [at] : []
      }))
      const deadline = receivedAt.current + (next - observed)
      function schedule() {
        const remaining = deadline - performance.now()
        if (remaining <= 0) resume()
        else timer = window.setTimeout(schedule, Math.min(Math.ceil(remaining), 2_147_483_647))
      }
      if (Number.isFinite(next)) schedule()
      document.addEventListener('visibilitychange', resume)
    }
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [conn, error, paused, snapshot])

  useEffect(() => () => writing.current?.abort(), [])

  function reload() {
    setNotice('')
    setError('')
    setSnapshot(undefined)
  }

  async function save(change: WorkChange) {
    if (writing.current) return
    const controller = new AbortController()
    writing.current = controller
    const { signal } = controller
    setSaving(true)
    try {
      const result = await withClient(conn, client => client.tasks.organize(change, { signal }))
      if (signal.aborted) return
      receive(result)
      if (change.action === 'track' && panel?.mode === 'add') filter(false)
      open(undefined)
      setNotice(change.action === 'clearUnavailable'
        ? '已清除不可见跟进，原委托保留。'
        : change.action === 'untrack' ? '已移除跟进，原委托保留。' : '已保存到工作台的「按目标跟进」。')
    } catch (cause) {
      if (!signal.aborted) fail(cause, 'save')
    } finally {
      writing.current = null
      if (!signal.aborted) setSaving(false)
    }
  }

  const problem = error
    ? (
        <Alert role="alert" tone="warn">
          {error}
          <Button className="ml-2 min-h-9" onClick={reload} size="sm" variant="outline">重新读取</Button>
        </Alert>
      )
    : !snapshot && <p className="text-sm text-muted-foreground" role="status">正在读取跟进…</p>
  const close = () => attach ? attach.close() : open(undefined)
  return (
    <>
      {!attach && (
        <div className="min-w-0 space-y-3">
          {problem}
          {error && <LocalDiscovery onOpenChange={next => setPreviewLogin(next ? login : undefined)} open={previewing} />}
          {snapshot && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                <span role="status">{notice || `更新于 ${localTime(snapshot.observedAt)}`}</span>
                <div className="flex flex-wrap items-center gap-1">
                  <LocalDiscovery
                    onOpenChange={(next) => {
                      setPreviewLogin(next ? login : undefined)
                      // Recheck permissions even if visibility changed while all reads were paused.
                      if (!next) reload()
                    }}
                    open={previewing}
                    snapshot={snapshot}
                  />
                  <Button className="min-h-9" onClick={reload} size="sm" variant="ghost">
                    <RefreshCw />
                    刷新跟进
                  </Button>
                </div>
              </div>
              <Goals clearUnavailable={() => setClearing(snapshot)} filter={filter} onlyAttention={onlyAttention} open={open} snapshot={snapshot} />
            </>
          )}
        </div>
      )}
      {clearing && (
        <ConfirmAction
          actionLabel="确认清除"
          description={`将移除 ${clearing.unavailable} 条不可见的个人跟进，包括跟进时间和判断。即使权限恢复，这些跟进也不会恢复。原委托和报告仍保留。`}
          onConfirm={() => save({ action: 'clearUnavailable', revision: clearing.revision, keep: clearing.items.map(item => item.id) })}
          onOpenChange={next => !next && setClearing(undefined)}
          open
          pending={saving}
          title="清除不可见跟进？"
        />
      )}
      {(attach || panel) && (
        <Sheet onOpenChange={next => !next && !saving && close()} open side="right">
          <SheetContent className="bg-panel" showCloseButton={!saving}>
            <SheetHeader>
              <SheetTitle>{panel?.mode === 'add' ? '添加跟进' : panel?.mode === 'edit' ? '调整跟进' : '按目标跟进'}</SheetTitle>
              <SheetDescription>仅供当前登录跨设备查看。不会通知接收方或改变委托状态。</SheetDescription>
            </SheetHeader>
            {snapshot && panel
              ? <WorkEditor failed={cause => fail(cause, 'task')} key={panel.mode} open={open} panel={panel} save={save} saving={saving} snapshot={snapshot} />
              : <SheetBody className="grid-cols-1 content-start">{problem || <p role="status">{notice}</p>}</SheetBody>}
          </SheetContent>
        </Sheet>
      )}
    </>
  )
}
