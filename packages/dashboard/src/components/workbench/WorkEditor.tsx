import { type AgentTask, isValidWorkGoal, type WorkChange, type WorkDecision, type WorkItem, type WorkSnapshot } from '@tool-bridge/sdk/client'
import { Alert, Checkbox, Spinner } from '@tokenroll/juice/primitives'
import { useEffect, useEffectEvent, useId, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { TaskMaterials } from '@/components/collaboration/TaskMaterials'
import { SheetBody, SheetFooter } from '@/components/ui/sheet'
import { localTime } from '@/components/collaboration/shared'
import { ApiError, withClient } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { useKeyBase } from '@/lib/queries'
import type { Summary } from './tasks'

export type WorkPanel = { mode: 'add' } | { id: string, mode: 'edit' | 'view' }
type Editor = {
  failed: (cause: unknown) => void
  open: (panel: WorkPanel) => void
  panel: WorkPanel
  save: (change: WorkChange) => void
  saving: boolean
  snapshot: WorkSnapshot
}

const states: Record<AgentTask['state'], string> = {
  pending: '待领取', claimed: '进行中', completed: '已交付', declined: '已拒绝',
  cancelled: '已取消', expired: '已失效', needs_review: '待核查',
}

function localInput(iso: string) {
  const date = new Date(iso)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function TrackForm({ snapshot, save, saving, selected, item }: Pick<Editor, 'snapshot' | 'save' | 'saving'> & {
  item?: WorkItem
  selected: Pick<Summary, 'id' | 'state'>[]
}) {
  const { sk } = useConn()
  const id = useId()
  const [value, setValue] = useState(item?.goal ?? '')
  const [remove, confirm] = useState(false)
  const [time, setTime] = useState<string>()
  const goal = value.trim().normalize('NFC')
  const invalid = !!goal && !isValidWorkGoal(goal, sk)
  const suggestions = [...new Set(snapshot.items.map(row => row.goal))].filter(name => name !== goal && name.includes(goal))
  const active = selected.length > 0 && selected.every(row => row.state === 'pending' || row.state === 'claimed')
  const ids = selected.map(row => row.id)
  const previous = snapshot.items.filter(row => ids.includes(row.id))
  const full = snapshot.items.length + snapshot.unavailable + ids.length - previous.length > 100
  const followAt = time ? new Date(time) : null
  const timeConflict = !active && ids.length > 0 && time !== undefined
  const invalidTime = active && followAt && (!Number.isFinite(followAt.getTime()) || localInput(followAt.toISOString()) !== time)
  const disabled = saving || !ids.length || !goal || invalid || timeConflict || !!invalidTime || full
  if (item && remove) {
    return (
      <div className="space-y-3">
        <Alert tone="warn">移除后会清除这项委托的跟进时间和个人判断，原委托和报告仍保留。</Alert>
        <div className="flex flex-wrap justify-end gap-2">
          <Button disabled={saving} onClick={() => confirm(false)} variant="ghost">返回</Button>
          <Button disabled={saving} onClick={() => save({ action: 'untrack', revision: snapshot.revision, ids })} variant="destructive">确认移除</Button>
        </div>
      </div>
    )
  }
  return (
    <form
      autoComplete="off"
      className="min-w-0 space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (disabled) return
        save({
          action: 'track', revision: snapshot.revision, ids, goal,
          ...(active && time !== undefined && { followAt: followAt?.toISOString() ?? null }),
        })
      }}
    >
      <div className="space-y-2">
        <Label htmlFor={id}>目标名称</Label>
        <Input aria-invalid={invalid} disabled={saving} id={id} onChange={event => setValue(event.target.value)} placeholder="输入或选择已有目标" required spellCheck={false} value={value} />
        {invalid && <p className="text-xs text-destructive" role="alert">请用 1–80 个字概括目标，去掉链接、凭据和特殊控制字符。</p>}
        {suggestions.length > 0 && (
          <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto">
            {suggestions.map(name => (
              <Button className="min-h-9 max-w-full" disabled={saving} key={name} onClick={() => setValue(name)} size="sm" type="button" variant="outline">
                <span className="truncate" title={name}>{name}</span>
              </Button>
            ))}
          </div>
        )}
      </div>
      {(active || timeConflict) && (
        <div className="space-y-2">
          <Label htmlFor={id + '-time'}>下次跟进（本地时间，可选）</Label>
          <div className="flex min-w-0 items-center gap-2">
            <Input
              className="min-w-0 flex-1"
              disabled={saving || timeConflict}
              id={id + '-time'}
              onChange={event => setTime(event.target.value)}
              type="datetime-local"
              value={time ?? (item?.followAt ? localInput(item.followAt) : '')}
            />
            {!timeConflict && <Button disabled={saving} onClick={() => setTime('')} size="sm" type="button" variant="ghost">清除时间</Button>}
          </div>
          {invalidTime && <p className="text-xs text-destructive" role="alert">本地时间无效，请重新选择。</p>}
          {timeConflict && (
            <Alert role="alert" tone="warn">
              {time === '' ? '你已选择清除跟进时间。' : '已保留你填写的跟进时间。'}
              请只选待领取或进行中的委托，或取消时间设置后再保存。
              <Button className="ml-1 min-h-9" disabled={saving} onClick={() => setTime(undefined)} size="sm" type="button" variant="outline">取消时间设置</Button>
            </Alert>
          )}
          {active && !item && previous.some(row => row.followAt) && <p className="text-xs text-muted-foreground">{time === '' ? '将清除所选委托的跟进时间。' : '不修改时间时保留原安排。'}</p>}
        </div>
      )}
      {!active && !timeConflict && !!ids.length && <p className="text-xs text-muted-foreground">仅当所选委托均为待领取或进行中时，可设置跟进时间。</p>}
      {!item && !!previous.length && <p className="text-xs text-muted-foreground">{`其中 ${previous.length} 项已在跟进，保存会调整归属并保留个人判断。`}</p>}
      {full && (
        <Alert role="alert" tone="warn">
          最多跟进 100 项，请先移除部分跟进。
          {snapshot.unavailable > 0 && `其中有 ${snapshot.unavailable} 项不可见，可在工作台「按目标跟进」中清除。`}
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {item && <Button className="mr-auto" disabled={saving} onClick={() => confirm(true)} type="button" variant="ghost">移除跟进</Button>}
        <Button className="min-h-10" disabled={disabled} loading={saving} type="submit">
          {item ? '保存调整' : `保存跟进（${ids.length}）`}
        </Button>
      </div>
    </form>
  )
}

function ChooseSent(props: Editor) {
  const conn = useConn()
  const [ids, setIds] = useState<string[]>([])
  const { snapshot, saving, failed } = props
  const listing = useInfiniteQuery({
    queryKey: [...useKeyBase(), 'work-picker'],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ signal, pageParam }) => {
      const page = await withClient(conn, client => client.tasks.list({
        box: 'sent', limit: 25, ...(pageParam && { cursor: pageParam }),
      }, { signal }))
      return { cursor: page.cursor, items: page.items.map(({ id, to, state, instruction }) => ({ id, to, state, instruction })) }
    },
    getNextPageParam: (page, _pages, _param, params) => page.cursor && !params.includes(page.cursor) ? page.cursor : undefined,
    refetchOnWindowFocus: false, refetchOnReconnect: false, gcTime: 0, retry: false,
  })
  useEffect(() => {
    if (listing.error) failed(listing.error)
  }, [listing.error, failed])
  const tasks = [...new Map(listing.data?.pages.flatMap(page => page.items.map(task => [task.id, task] as const))).values()]
  if (listing.error || !listing.data) return <SheetBody className="grid-cols-1 content-start"><Spinner size="xs" /></SheetBody>
  return (
    <SheetBody className="grid-cols-1 content-start gap-4 text-sm">
      <h3 className="font-medium tabular-nums">{`已发出 · 已选 ${ids.length} / 24 项归入同一目标`}</h3>
      {!tasks.length && !listing.hasNextPage && <p>暂无已发出的委托。</p>}
      <div className="max-h-[36dvh] overflow-y-auto overscroll-contain">
        <ul className="divide-y divide-border/70">
          {tasks.map((task) => {
            const previous = snapshot.items.find(item => item.id === task.id)
            const checked = ids.includes(task.id)
            return (
              <li className="[&_.j-toggle-label]:flex! [&_.j-toggle-label]:w-full [&_.j-toggle-label]:py-3" key={task.id}>
                <Checkbox
                  checked={checked}
                  disabled={saving || (!checked && ids.length >= 24)}
                  label={(
                    <span className="min-w-0 space-y-1 text-left">
                      <span className="line-clamp-2 whitespace-normal [overflow-wrap:anywhere]">{task.instruction}</span>
                      <span className="block truncate text-xs text-muted-foreground">{`${states[task.state]} · ${task.to} · ${task.id.slice(0, 8)}`}</span>
                      {previous && <span className="block truncate text-xs text-signal">{`已归入「${previous.goal}」`}</span>}
                    </span>
                  )}
                  onChange={next => setIds(next ? [...ids, task.id] : ids.filter(id => id !== task.id))}
                />
              </li>
            )
          })}
        </ul>
        {listing.hasNextPage && <Button disabled={listing.isFetching || saving} onClick={() => void listing.fetchNextPage()} size="sm" variant="outline">加载更早的委托</Button>}
        {!listing.hasNextPage && listing.data.pages.at(-1)?.cursor && <Alert tone="warn">分页游标重复，请重新打开列表。</Alert>}
      </div>
      {!!tasks.length && <TrackForm {...props} saving={saving || listing.isFetching} selected={tasks.filter(task => ids.includes(task.id))} />}
    </SheetBody>
  )
}

function Evidence({ id, item, ...props }: Editor & { id: string, item?: WorkItem }) {
  const { snapshot, saving, save, open, failed } = props
  const conn = useConn()
  const [task, setTask] = useState<AgentTask>()
  const reject = useEffectEvent(failed)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void withClient(conn, client => client.tasks.get({ id }, { signal })).then((result) => {
      if (signal.aborted) return
      if (item && (result.state !== item.state || result.updatedAt !== item.updatedAt || result.to !== item.to)) {
        reject(new ApiError('conflict', 409, '委托已更新'))
        return
      }
      setTask(result)
    }, (error) => { if (!signal.aborted) reject(error) })
    return () => controller.abort()
  }, [conn, id, item])
  if (!task) return <SheetBody className="grid-cols-1 content-start"><Spinner size="xs" /></SheetBody>
  const review = (decision: WorkDecision) => save({
    action: 'review', id, revision: snapshot.revision, state: task.state, updatedAt: task.updatedAt, decision,
  })
  const completed = task.state === 'completed'
  return (
    <>
      <SheetBody className="grid-cols-1 content-start gap-4 text-sm [overflow-wrap:anywhere]">
        <div className="space-y-1">
          {item && <h3 className="text-base font-semibold">{item.goal}</h3>}
          <p className="text-xs text-muted-foreground tabular-nums">{`${states[task.state]} · ${task.to} · ${localTime(task.updatedAt)}`}</p>
        </div>
        <div className="space-y-1.5">
          <h4 className="font-medium">原委托</h4>
          <p className="whitespace-pre-wrap leading-relaxed">{task.instruction}</p>
        </div>
        {(task.reference || task.project) && (
          <p className="font-mono text-xs">
            {task.reference ?? task.project?.uri}
            {' '}
            ·
            {' '}
            {task.version ?? task.project?.revision}
          </p>
        )}
        {!saving && <TaskMaterials refs={task.inputs} title="输入材料" />}
        {task.report && (
          <div className="space-y-1.5 border-t border-border pt-4">
            <h4 className="font-medium">{completed ? '交付报告' : '拒绝原因'}</h4>
            <p className="whitespace-pre-wrap leading-relaxed">{task.report}</p>
          </div>
        )}
        {!saving && <TaskMaterials refs={task.artifacts} title="交付成果" />}
        {task.state === 'needs_review' && <Alert tone="warn">请先与领取方核实执行情况，避免重复委托。</Alert>}
        <p className="font-mono text-xs text-muted-foreground">{task.id}</p>
        {!item && <TrackForm {...props} selected={[task]} />}
        {item?.decidedAt && <p>{`${item.decision === 'accepted' ? '已验收' : item.decision === 'changes' ? '待修改' : '已核实'} · ${localTime(item.decidedAt)}`}</p>}
      </SheetBody>
      {item && (
        <SheetFooter className="flex-row! flex-wrap">
          <Button className="mr-auto" disabled={saving} onClick={() => open({ mode: 'edit', id })} variant="ghost">调整跟进</Button>
          {item.decision !== 'open' && <Button disabled={saving} onClick={() => review('open')} variant="outline">撤销判断</Button>}
          {completed && task.report && item.decision !== 'changes' && <Button disabled={saving} onClick={() => review('changes')} variant="outline">待修改</Button>}
          {completed && task.report && item.decision !== 'accepted' && <Button disabled={saving} onClick={() => review('accepted')}>验收通过</Button>}
          {!completed && task.state !== 'pending' && task.state !== 'claimed' && item.decision === 'open' && (
            <Button disabled={saving} onClick={() => review('checked')}>标为已核实</Button>
          )}
        </SheetFooter>
      )}
    </>
  )
}

export function WorkEditor(props: Editor) {
  const { panel, snapshot } = props
  if (panel.mode === 'add') return <ChooseSent {...props} />
  const item = snapshot.items.find(row => row.id === panel.id)
  if (panel.mode === 'edit' && item) {
    return (
      <SheetBody className="grid-cols-1 content-start gap-4 text-sm [overflow-wrap:anywhere]">
        <p>{`${states[item.state]} · ${item.to} · ${item.id.slice(0, 8)}`}</p>
        <TrackForm {...props} item={item} selected={[item]} />
      </SheetBody>
    )
  }
  return <Evidence {...props} id={panel.id} item={item} key={panel.id} />
}
