import {
  matchesWorkspaceMaterial, type WorkspaceLink, type WorkspaceLinkChange,
  type WorkspaceLinks, type WorkspaceMaterial,
} from '@tool-bridge/sdk/client'
import { Alert, Spinner } from '@tokenroll/juice/primitives'
import { useEffect, useId, useRef, useState } from 'react'
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { localTime } from '@/components/collaboration/shared'
import { Address } from '@/components/collaboration/Address'
import { ApiError, withClient } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useKeyBase } from '@/lib/queries'
import { lookupError, useMaterialLookup } from './materialLookup'

function Material({ value }: { value: WorkspaceMaterial }) {
  const [expanded, setExpanded] = useState(false)
  const { uri, version } = value
  const short = version.length > 24 ? version.slice(0, 10) + '…' + version.slice(-6) : version
  return (
    <div className="min-w-0 space-y-1 text-xs [overflow-wrap:anywhere]">
      <code className="block truncate text-[13px] leading-5" title={uri}>{uri}</code>
      <div className="flex min-w-0 items-center gap-2">
        <p className="min-w-0 flex-1 text-muted-foreground" title={version}>{'版本 ' + short}</p>
        <Button aria-expanded={expanded} className="min-h-9" onClick={() => setExpanded(!expanded)} size="sm" variant="ghost">
          {expanded ? '收起来源' : '查看来源'}
        </Button>
      </div>
      {expanded && (
        <div className="border-l border-border pl-3 text-muted-foreground">
          <Address label="复制材料地址" value={uri} />
          <p>{'节点路径 · ' + value.path}</p>
          <p>完整版本</p>
          <Address label="复制完整版本" value={version} />
          <p>来源标识</p>
          <Address label="复制来源标识" value={value.sourceId} />
        </div>
      )}
    </div>
  )
}

function MaterialChoice({ label, value, select, disabled }: {
  disabled: boolean
  label: string
  select: (value?: WorkspaceMaterial) => void
  value?: WorkspaceMaterial
}) {
  const id = useId()
  const { checked, loading, read, sensitive } = useMaterialLookup()
  const [uri, setUri] = useState('')
  const [error, setError] = useState('')

  function needsScreening(text: string) {
    const raw = text.trimStart()
    return raw.startsWith('{') || raw.startsWith('[') || sensitive(raw)
  }

  function edit(text: string) {
    setError('')
    const raw = text.trim()
    if (needsScreening(raw)) {
      setUri('')
      try {
        select(checked(JSON.parse(raw)))
      } catch {
        setError('请粘贴一个完整的 Context 引用对象，去掉正文、凭据及额外字段。')
      }
    } else {
      setUri(text)
    }
  }

  function resolve() {
    setError('')
    void read(uri, (result) => {
      setUri('')
      select(result)
    }, () => setError(lookupError))
  }

  return (
    <div className="min-w-0 space-y-1">
      {value
        ? (
            <>
              <div className="flex items-center justify-between">
                <h4 className="font-medium">{label}</h4>
                <Button aria-label={'更换' + label} className="min-h-9" disabled={disabled} onClick={() => select()} size="sm" variant="ghost">更换</Button>
              </div>
              <Material value={value} />
            </>
          )
        : (
            <>
              <Label htmlFor={id}>{label}</Label>
              <div className="flex items-center gap-2">
                <Input
                  autoCapitalize="none"
                  autoComplete="off"
                  className="h-10 flex-1"
                  disabled={disabled || loading}
                  id={id}
                  onChange={event => edit(event.target.value)}
                  onPaste={(event) => {
                    const text = event.clipboardData.getData('text/plain')
                    if (needsScreening(text)) {
                      event.preventDefault()
                      edit(text)
                    }
                  }}
                  placeholder="条目 URI 或引用 JSON"
                  spellCheck={false}
                  value={uri}
                />
                <Button aria-label={'读取' + label + '版本'} className="min-h-10" disabled={!uri.trim() || disabled || loading} loading={loading} onClick={resolve} size="sm" type="button" variant="outline">读取版本</Button>
              </div>
              {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
            </>
          )}
    </div>
  )
}

function Proposal({ busy, snapshot, submit, cancel }: {
  busy: boolean
  cancel: () => void
  snapshot: WorkspaceLinks
  submit: (change: WorkspaceLinkChange) => void
}) {
  const [left, setLeft] = useState<WorkspaceMaterial>()
  const [right, setRight] = useState<WorkspaceMaterial>()
  const existing = left && right && snapshot.items.some(item =>
    (item.left.sourceId === left.sourceId && item.right.sourceId === right.sourceId)
    || (item.left.sourceId === right.sourceId && item.right.sourceId === left.sourceId))
  const duplicate = left && right && (left.sourceId === right.sourceId || (left.uri === right.uri && left.path === right.path))
  return (
    <section className="min-w-0 space-y-3 border-b border-border pb-4">
      <p className="text-xs leading-5 text-muted-foreground">
        输入完整的 Context 条目地址并读取版本，或分别粘贴
        {' '}
        <code>tb workspace material &lt;uri&gt; --json</code>
        {' '}
        的输出。请勿粘贴正文和凭据。
      </p>
      <MaterialChoice disabled={busy} label="材料一" select={setLeft} value={left} />
      <MaterialChoice disabled={busy} label="材料二" select={setRight} value={right} />
      {existing && <p className="text-xs text-destructive" role="alert">这两份材料已有关联。请先核对已有记录。</p>}
      {duplicate && <p className="text-xs text-destructive" role="alert">请选择两份不同的材料。</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button disabled={busy} onClick={cancel} variant="ghost">取消</Button>
        <Button
          disabled={busy || !left || !right || !!duplicate || !!existing}
          onClick={() => left && right && !duplicate && !existing && submit({ action: 'propose', left, right, revision: snapshot.revision })}
        >
          提出关联
        </Button>
      </div>
    </section>
  )
}

function RecordDetails({ link }: { link: WorkspaceLink }) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge variant={link.status === 'confirmed' ? 'ok' : 'secondary'}>{link.status === 'confirmed' ? '已确认' : '待确认'}</Badge>
        <span className="text-xs text-muted-foreground">{'提出于 ' + localTime(link.proposedAt)}</span>
      </div>
      <Material value={link.left} />
      <Material value={link.right} />
      <div className="space-y-1 text-xs leading-5 text-muted-foreground">
        <p>{'提出人 · ' + link.proposedBy}</p>
        {link.confirmedAt && <p>{`确认人 · ${link.confirmedBy} · ${localTime(link.confirmedAt)}`}</p>}
      </div>
    </>
  )
}

function failure(error: unknown, writing: boolean) {
  if (error instanceof ApiError) {
    if (error.code === 'conflict') return '关联记录、来源或版本已变化。请重新读取并核对两份材料。'
    if ([401, 403, 404].includes(error.status)) return '无法访问关联或材料。请重新读取，核对登录身份及权限。'
    if (error.code === 'invalid_argument') return '请检查两份材料是否有效、是否已有关联。'
  }
  return writing ? '未能确认是否保存。请重新读取记录，核实结果后再操作。' : '读取失败。请检查网关连接和版本后重新读取。'
}

function LinkSheet() {
  const conn = useConn()
  const [open, setOpen] = useState(false)
  const [snapshot, setSnapshot] = useState<WorkspaceLinks>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<string>()
  const [checked, setChecked] = useState<string>()
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  function reset() {
    setAdding(false)
    setRemoving(undefined)
    setChecked(undefined)
    setError('')
  }

  // No automatic retries. After an uncertain write, only a fresh list may enable editing.
  async function run(operation: { check: WorkspaceLink } | { change: WorkspaceLinkChange } | { list: true }) {
    if (pending.current) return
    const controller = new AbortController()
    const { signal } = controller
    pending.current = controller
    setBusy(true)
    setChecked(undefined)
    setError('')
    if ('list' in operation) setSnapshot(undefined)
    try {
      if ('check' in operation) {
        const { left, right, id } = operation.check
        for (const ref of [left, right]) {
          const { uri, path } = ref
          const actual = await withClient(conn, client => client.workspace.material({ uri, path }, { signal }))
          if (signal.aborted) return
          if (!matchesWorkspaceMaterial(ref, actual)) throw new ApiError('conflict', 409, '版本变化')
        }
        setChecked(id)
        return
      }
      const result = await withClient(conn, client => 'change' in operation
        ? client.workspace.changeLink(operation.change, { signal })
        : client.workspace.links({}, { signal }))
      if (signal.aborted) return
      reset()
      setSnapshot(result)
    } catch (cause) {
      if (signal.aborted) return
      reset()
      setSnapshot(undefined)
      setError(failure(cause, 'change' in operation))
    } finally {
      if (!signal.aborted) {
        pending.current = null
        setBusy(false)
      }
    }
  }

  function changeOpen(next: boolean) {
    setOpen(next)
    if (next) void run({ list: true })
    else {
      pending.current?.abort()
      pending.current = null
      reset()
      setSnapshot(undefined)
      setBusy(false)
    }
  }

  const count = snapshot ? snapshot.items.length + snapshot.unavailable.length : 0
  return (
    <Sheet onOpenChange={changeOpen} open={open} side="right">
      <SheetTrigger asChild>
        <Button className="min-h-9 shrink-0" size="sm" variant="outline">材料关联</Button>
      </SheetTrigger>
      {open && (
        <SheetContent className="bg-panel">
          <SheetHeader>
            <SheetTitle>材料关联</SheetTitle>
            <SheetDescription>仅当前账号可见。双向关联记录当时的两个版本，确认前请逐一核对。材料更新后不会自动跟随。</SheetDescription>
          </SheetHeader>
          <SheetBody className="min-w-0 grid-cols-1 content-start gap-4 text-sm [overflow-wrap:anywhere]">
            {error && <Alert role="alert" tone="warn">{error}</Alert>}
            <div className="flex flex-wrap items-center justify-between gap-2">
              {snapshot && <h3 className="font-medium">{`我的关联 · ${count}`}</h3>}
              {busy && <Spinner size="xs" />}
              {!adding && !removing && (
                <div className="flex flex-wrap gap-2">
                  <Button className="min-h-10" disabled={busy} onClick={() => void run({ list: true })} size="sm" variant="ghost">
                    {error ? '重新读取' : '刷新'}
                  </Button>
                  {snapshot && (
                    <Button
                      className="min-h-10"
                      disabled={busy || count >= 24}
                      onClick={() => {
                        reset()
                        setAdding(true)
                      }}
                      size="sm"
                    >
                      新建关联
                    </Button>
                  )}
                </div>
              )}
            </div>
            {snapshot && (
              <>
                {adding && <Proposal busy={busy} cancel={reset} snapshot={snapshot} submit={change => void run({ change })} />}
                {!count && !adding && <p className="text-muted-foreground">还没有关联。选择两份 Context 材料即可提出关联。</p>}
                {count >= 24 && <p className="text-xs text-muted-foreground">已达 24 条上限，解除旧关联后可继续添加。</p>}
                {!!snapshot.unavailable.length && <p className="text-xs text-muted-foreground">部分材料不可见，相关记录仅显示关联 ID，仍可解除。</p>}
                <ul className="min-w-0 divide-y divide-border">
                  {[...snapshot.items, ...snapshot.unavailable].map((row) => {
                    const link = typeof row === 'string' ? undefined : row
                    const id = typeof row === 'string' ? row : row.id
                    const disabled = busy || adding || !!removing
                    return (
                      <li className="min-w-0 space-y-2 py-4 first:pt-0" key={id}>
                        {link ? <RecordDetails link={link} /> : <code className="text-xs">{id}</code>}
                        {removing === id
                          ? (
                              <div className="space-y-2">
                                <Alert tone="warn">解除后将移除这条个人关联及确认记录，两份材料保持不变。</Alert>
                                <div className="flex flex-wrap justify-end gap-2">
                                  <Button disabled={busy} onClick={reset} variant="ghost">取消</Button>
                                  <Button disabled={busy} onClick={() => void run({ change: { action: 'remove', id, revision: snapshot.revision } })} variant="destructive">确认解除</Button>
                                </div>
                              </div>
                            )
                          : (
                              <div className="flex flex-wrap items-center gap-2">
                                <Button
                                  className="mr-auto min-h-10"
                                  disabled={disabled}
                                  onClick={() => {
                                    reset()
                                    setRemoving(id)
                                  }}
                                  size="sm"
                                  variant="ghost"
                                >
                                  解除关联
                                </Button>
                                {checked === id && <span className="text-xs text-muted-foreground" role="status">两份版本均一致</span>}
                                {link && (checked === id && link.status === 'proposed'
                                  ? <Button className="min-h-10" disabled={disabled} onClick={() => void run({ change: { action: 'confirm', id, revision: snapshot.revision } })} size="sm">确认关联</Button>
                                  : <Button className="min-h-10" disabled={disabled} onClick={() => void run({ check: link })} size="sm" variant="outline">核对两个版本</Button>)}
                              </div>
                            )}
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
          </SheetBody>
        </SheetContent>
      )}
    </Sheet>
  )
}

export function MaterialLinks() {
  return <LinkSheet key={JSON.stringify(useKeyBase())} />
}
