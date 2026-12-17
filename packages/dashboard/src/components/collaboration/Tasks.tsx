import { type AgentTask, parseAgentTarget, sessionProofOf } from '@tool-bridge/sdk/client'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, Spinner } from '@tokenroll/juice/primitives'
import { useEffect, useState } from 'react'
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import { useKeyBase } from '@/lib/queries'
import { withClient } from '@/lib/api'
import { collaborationError, localTime, useCollaborationAction } from './shared'
import { type MaterialDraft, MaterialField } from './MaterialField'
import { useAgentWindow } from './agent-window-context'
import { TaskMaterials } from './TaskMaterials'
import { ReviewFiles } from './ReviewFiles'
import { Address } from './Address'

const states: Record<AgentTask['state'], string> = {
  pending: '待领取', claimed: '进行中', completed: '已交付', declined: '已拒绝',
  cancelled: '已取消', expired: '已失效', needs_review: '待核查',
}

function taskHint(task: AgentTask | undefined, inbox: boolean) {
  if (task?.project && task.state === 'pending' && inbox) {
    return parseAgentTarget(task.to).sessionId
      ? '请在指定会话中领取并交付，任务无法转交其他窗口。'
      : '在浏览器领取后，只能在此窗口查看和交付。要使用 Codex 或 Pi，请在终端领取。'
  }
  switch (task?.state) {
    case 'pending': return inbox ? '领取前请核实发送方、任务与资源版本。' : '等待接收方领取，领取前可以取消。'
    case 'claimed': return inbox ? '任务需自行完成，报告由领取会话提交。' : '接收方已领取，正在等待报告。'
    case 'completed': return '任务已交付，可对照任务说明核查报告。'
    case 'declined': return '接收方已拒绝任务，可查看原因。'
    case 'cancelled': return '委托已取消，无法再领取。'
    case 'expired': return '委托已失效，无法再领取。'
    case 'needs_review': return '任务尚未交付，系统不会自动重派。'
    default: return '查看任务说明和最新进展。'
  }
}

function TerminalSteps({ id, name }: { id: string, name: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="space-y-2">
      <Button aria-expanded={open} className="min-h-9" onClick={() => setOpen(!open)} size="sm" variant="outline">
        {open ? '收起终端步骤' : '用 Codex 或 Pi 领取'}
      </Button>
      {open && (
        <div className="space-y-1 text-xs leading-5 text-muted-foreground">
          <p>
            在终端用接收方身份登录同一网关。若还没有会话，请将
            {' '}
            <code>TB_AGENT_SESSION_FILE</code>
            {' '}
            设为私有目录中本窗口独用的新文件路径，再运行
            {' '}
            <code>{'tb agent open ' + name}</code>
            。
          </p>
          <p className="pt-2 font-medium text-foreground">先在终端领取</p>
          <Address label="复制领取命令" value={'tb task claim ' + id} />
          <p className="pt-2 font-medium text-foreground">领取成功后，在同一终端选择 Codex 或 Pi</p>
          <Address label="复制 Codex 命令" value={'tb task open ' + id + ' --codex'} />
          <Address label="复制 Pi 命令" value={'tb task open ' + id} />
        </div>
      )}
    </div>
  )
}

function StateBadge({ state }: { state: AgentTask['state'] }) {
  return (
    <Badge variant={state === 'completed' ? 'ok' : state === 'needs_review' ? 'warn' : 'secondary'}>
      {states[state]}
    </Badge>
  )
}

export function TaskRow({ task, view }: { task: AgentTask, view: () => void }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
      <div className="min-w-0 flex-1 basis-60 space-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <StateBadge state={task.state} />
          <code className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">{task.to}</code>
        </div>
        <p className="line-clamp-2 text-sm [overflow-wrap:anywhere]">{task.instruction}</p>
        <p className="text-xs text-muted-foreground">
          {localTime(task.updatedAt)}
          {' '}
          更新
        </p>
      </div>
      <Button className="min-h-9" onClick={view} size="sm" variant="outline">{task.report ? '查看报告' : '查看委托'}</Button>
    </li>
  )
}

export function TaskSheet({ id, inbox, close, follow, refresh, openSession }: {
  close: () => void
  follow: () => void
  id: string
  inbox: boolean
  openSession: (name: string) => void
  refresh: () => void
}) {
  const conn = useConn()
  const { session } = useAgentWindow()
  const { busy, run, error, clearError } = useCollaborationAction()
  const [report, setReport] = useState('')
  const [materials, setMaterials] = useState<MaterialDraft>({})
  const [confirm, setConfirm] = useState<'cancel' | 'decline'>()
  const cache = useQueryClient()
  const queryKey = [...useKeyBase(), 'collaboration-task', id, session?.sessionId]
  const detail = useQuery({
    queryKey,
    queryFn: ({ signal }) => withClient(conn, client => client.tasks.get({ id }, { signal })),
    gcTime: 0, retry: false, staleTime: 0, refetchOnWindowFocus: false,
  })
  const task = detail.isError ? undefined : detail.data
  const target = task && parseAgentTarget(task.to)
  const matching = session && target && session.name === target.name && (!target.sessionId || session.sessionId === target.sessionId)
  const canReport = inbox && matching && task?.state === 'claimed' && task.claimantId === session.sessionId
  const disabled = busy || detail.isFetching
  const { refetch } = detail
  const deadline = canReport && task.project ? task.expiresAt : undefined
  useEffect(() => {
    if (!deadline) return
    const timer = window.setTimeout(() => void refetch(), Math.max(0, Date.parse(deadline) - Date.now()))
    return () => window.clearTimeout(timer)
  }, [deadline, refetch])
  const update = (result: AgentTask) => {
    cache.setQueryData(queryKey, result)
    refresh()
  }

  function finish(action: 'complete' | 'decline') {
    if (!session || !canReport || !report.trim() || materials.error || (action === 'decline' && materials.refs)) return
    const input = { id, session: sessionProofOf(session), report: report.trim() }
    void run(
      (client, options) => action === 'complete'
        ? client.tasks.complete({ ...input, artifacts: materials.refs }, options)
        : client.tasks.decline(input, options),
      update,
      materials.refs ? 'materials' : task?.project && action === 'complete' ? 'complete' : undefined,
    )
  }

  function confirmEnd() {
    setConfirm(undefined)
    if (confirm === 'decline') finish('decline')
    if (confirm === 'cancel' && task?.state === 'pending' && !inbox) {
      void run((client, options) => client.tasks.cancel({ id }, options), update)
    }
  }

  return (
    <Sheet onOpenChange={next => !next && !busy && close()} open side="right">
      <SheetContent className="bg-panel" showCloseButton={!busy}>
        <SheetHeader>
          <SheetTitle>委托详情</SheetTitle>
          <SheetDescription>{taskHint(task, inbox)}</SheetDescription>
        </SheetHeader>
        <SheetBody className="space-y-5 text-sm [overflow-wrap:anywhere]">
          {detail.isPending && <Spinner size="xs" />}
          {detail.isError && <Alert role="alert" tone="danger">{collaborationError(detail.error)}</Alert>}
          {task && (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <StateBadge state={task.state} />
                {!inbox && <Button className="min-h-9" disabled={disabled} onClick={follow} size="sm" variant="outline">按目标跟进</Button>}
                <span className="text-xs text-muted-foreground">
                  {task.state === 'pending' || task.state === 'claimed'
                    ? localTime(task.expiresAt) + ' 到期'
                    : localTime(task.updatedAt) + ' 更新'}
                </span>
              </div>
              <div className="space-y-1">
                <h3 className="font-medium">接收方</h3>
                <Address value={task.to} />
                <p className="text-xs text-muted-foreground">{'发送方密钥 ID · ' + task.senderId}</p>
              </div>
              <div className="space-y-2">
                <h3 className="font-medium">任务说明</h3>
                <p className="whitespace-pre-wrap leading-relaxed">{task.instruction}</p>
              </div>
              {task.reference && (
                <div className="space-y-1">
                  <h3 className="font-medium">资源引用</h3>
                  <Address value={task.reference} />
                  <p className="text-xs text-muted-foreground">{'版本 · ' + task.version}</p>
                </div>
              )}
              {!disabled && <TaskMaterials key={id + '-inputs'} refs={task.inputs} title="输入材料" />}
              {task.project && (
                <div className="space-y-1">
                  <h3 className="font-medium">设备可见文本版本</h3>
                  <Address label="复制项目地址" value={task.project.uri} />
                  <Address label="复制版本摘要" value={task.project.revision} />
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {`${task.project.files.toLocaleString('zh-CN')} 个文本文件 · ${task.project.bytes.toLocaleString('zh-CN')} 字节`}
                  </p>
                  <p className="text-xs leading-5 text-muted-foreground">
                    此摘要仅覆盖设备可见的文本，非 Git 提交。网关不保存文件副本，访问仍需设备单独授权。领取和提交报告时会重新核验。
                  </p>
                </div>
              )}
              {inbox && task.project && task.state === 'pending' && target && !target.sessionId && (
                <TerminalSteps id={id} name={target.name} />
              )}
              {canReport && session && task.project && !disabled && !confirm && !error && Date.parse(task.expiresAt) > Date.now() && (
                <ReviewFiles
                  id={id}
                  key={JSON.stringify([id, session.sessionId, task.project.revision, detail.dataUpdatedAt])}
                  revision={task.project.revision}
                  session={session}
                />
              )}
              {task.report && (
                <div className="space-y-2 border-t border-border/60 pt-4">
                  <h3 className="font-medium">{task.state === 'declined' ? '拒绝原因' : '交付报告'}</h3>
                  <p className="whitespace-pre-wrap leading-relaxed">{task.report}</p>
                </div>
              )}
              {!disabled && <TaskMaterials key={id + '-artifacts'} refs={task.artifacts} title="交付成果" />}
              {task.state === 'needs_review' && <Alert tone="warn">任务未交付，请先与领取方核实执行情况，再决定是否发起新委托。</Alert>}
              {inbox && task.state === 'pending' && !matching && (
                <p className="text-muted-foreground">
                  {target?.sessionId ? '仅指定的会话可以领取。' : '在浏览器领取需先打开 ' + target?.name + ' 的会话。'}
                </p>
              )}
              {inbox && task.state === 'claimed' && !canReport && <p className="text-muted-foreground">只有领取任务的会话可以提交报告。</p>}
              {canReport && (
                <div className="space-y-2">
                  <Label htmlFor="task-report">报告或拒绝原因</Label>
                  <Textarea autoComplete="off" disabled={busy || !!confirm} id="task-report" maxLength={8000} onChange={e => setReport(e.target.value)} rows={6} value={report} />
                  <MaterialField change={setMaterials} disabled={busy || !!confirm} draft={materials} label="交付成果" />
                  {materials.refs && <p className="text-xs text-muted-foreground">拒绝任务前请先移除交付成果。</p>}
                </div>
              )}
              <div className="text-xs text-muted-foreground">
                委托 ID
                <Address label="复制委托 ID" value={task.id} />
              </div>
            </>
          )}
        </SheetBody>
        {error && !confirm && <div className="px-6 pb-3"><Alert role="alert" tone="danger">{error}</Alert></div>}
        {confirm
          ? (
              <SheetFooter className="sm:flex-col">
                <Alert role="alert" tone="warn">
                  {confirm === 'cancel' ? '取消后接收方将无法领取这项委托。' : '将把填写的原因发给委托方，并结束这项任务。'}
                </Alert>
                <div className="flex justify-end gap-2">
                  <Button onClick={() => setConfirm(undefined)} variant="ghost">返回</Button>
                  <Button disabled={disabled} onClick={confirmEnd} variant="destructive">{confirm === 'cancel' ? '确认取消' : '确认拒绝'}</Button>
                </div>
              </SheetFooter>
            )
          : (
              <SheetFooter>
                <Button
                  disabled={disabled}
                  onClick={() => {
                    clearError()
                    void refetch()
                  }}
                  variant="ghost"
                >
                  刷新状态
                </Button>
                {task?.state === 'pending' && !inbox && (
                  <Button disabled={disabled} onClick={() => setConfirm('cancel')} variant="outline">取消委托</Button>
                )}
                {inbox && task?.state === 'pending' && !session && target && !target.sessionId && (
                  <Button disabled={disabled} onClick={() => openSession(target.name)}>打开会话</Button>
                )}
                {inbox && task?.state === 'pending' && matching && session && (
                  <Button
                    disabled={disabled}
                    onClick={() => void run(
                      (client, options) => client.tasks.claim({ id, session: sessionProofOf(session) }, options),
                      update,
                      task.project ? 'claim' : undefined,
                    )}
                  >
                    领取任务
                  </Button>
                )}
                {canReport && (
                  <>
                    <Button disabled={disabled || !report.trim() || !!materials.refs || !!materials.error} onClick={() => setConfirm('decline')} variant="outline">拒绝任务</Button>
                    <Button disabled={disabled || !report.trim() || !!materials.error} onClick={() => finish('complete')}>提交报告</Button>
                  </>
                )}
              </SheetFooter>
            )}
      </SheetContent>
    </Sheet>
  )
}
