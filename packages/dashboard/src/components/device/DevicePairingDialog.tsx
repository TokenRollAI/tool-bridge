import { type PairingAccess, pairingOrigin, type PairingReview } from '@tool-bridge/sdk/client'
import { Alert, Checkbox, CopySnippet, KeyValueList } from '@tokenroll/juice/primitives'
import { useEffect, useId, useRef, useState } from 'react'
import { ArrowRight, ChevronRight } from 'lucide-react'
import { Link } from 'react-router'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ApiError, type Connection, withClient } from '@/lib/api'
import { useSession } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

type Action = 'inspect' | 'approve' | 'deny'

function duration(seconds?: number) {
  if (!seconds) return '长期有效，直至撤销'
  if (seconds % 3600 === 0) return `${seconds / 3600} 小时`
  if (seconds % 60 === 0) return `${seconds / 60} 分钟`
  return `${seconds} 秒`
}

// Only use stable codes. Even an upstream error that echoes the request must not render the device code.
function problem(error: unknown, action: Action) {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'invalid_argument': return action === 'inspect' ? '请检查设备码，应为 8 位字母或数字。' : '申请内容与提交的决定不符，请重新核对申请。'
      case 'not_found': return '设备码无效或已过期。请核对网关与设备码，或在设备上重新申请。'
      case 'permission_denied': return '需要 system/sk 管理权限。请切换到有权限的连接后重试。'
      case 'conflict': return '申请已变更或设备名已被占用。请重新查看申请，同名设备请用 --device-id 指定其他名称。'
      case 'rate_limited': return '请求过于频繁，请稍后再查看申请。'
    }
  }
  return action === 'inspect'
    ? '无法读取申请。请检查网关连接后重试。'
    : '暂时无法确认操作结果。请先重新查看申请，核对最新状态。'
}

const statusMessage = {
  pending: '只批准你自己发起的配对。请与设备终端核对设备码、网关和设备名称。',
  approved: '已批准。请保持设备终端运行，等待设备领取凭据。',
  consumed: '设备已领取凭据。请在设备列表中确认是否在线。',
  denied: '已拒绝配对。若要重新连接，请在设备上重新申请。',
}

function PairingInstructions({ origin }: { origin: string }) {
  const command = `tb connect ${origin.includes('[') ? `'${origin}'` : origin} --pair`
  return (
    <div className="min-w-0 space-y-2">
      <CopySnippet
        className="[&_.j-btn]:min-h-9 [&_.j-btn]:min-w-9"
        code={command}
        copiedLabel="已复制"
        copyLabel="复制连接命令"
        errorLabel="无法访问剪贴板，请手动复制已选中的命令。"
        label="连接命令"
      />
      <p className="text-xs leading-5 text-muted-foreground">
        默认用本机名注册，长期有效，不开放文件或命令。临时连接 2 小时可加
        {' '}
        <code className="whitespace-nowrap">--ttl 7200</code>
        。
      </p>
      <Collapsible>
        <CollapsibleTrigger className="group flex min-h-9 items-center gap-1 text-sm">
          <ChevronRight aria-hidden className="size-4 group-aria-expanded:rotate-90" />
          申请 Shell 或目录访问
        </CollapsibleTrigger>
        <CollapsibleContent className="min-w-0 space-y-2 text-xs leading-5">
          <p>
            只读目录可加
            {' '}
            <code>--fs /srv/app --fs-readonly</code>
            。只开放 Git 可加
            {' '}
            <code>--allow git</code>
            。
          </p>
          <p>以下命令申请以当前用户身份执行任意命令。以 root 运行将允许远程管理整台机器。</p>
          <CopySnippet
            className="[&_.j-btn]:min-h-9 [&_.j-btn]:min-w-9"
            code={`${command} --allow '*'`}
            copiedLabel="已复制"
            copyLabel="复制任意命令申请"
            errorLabel="无法访问剪贴板，请手动复制已选中的命令。"
            label="申请任意命令"
          />
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

function accessValues(values: string[]) {
  return values.map(value => <bdi className="block whitespace-pre-wrap [overflow-wrap:anywhere]" dir="ltr" key={value}>{value}</bdi>)
}

function AccessRows({ access }: { access: PairingAccess }) {
  const { runAs, shell, fs } = access
  const unrestricted = shell?.allow.includes('*')
  return (
    <>
      <KeyValueList.Item label="运行身份" value={runAs === 'root' ? 'root（设备自报）' : '普通用户（设备自报）'} />
      <KeyValueList.Item
        label="Shell"
        mono={Boolean(shell && !unrestricted)}
        value={shell ? unrestricted ? '任意命令' : accessValues(shell.allow) : '未开放'}
      />
      <KeyValueList.Item
        label={fs ? fs.readOnly ? '只读目录' : '读写目录' : '文件挂载'}
        mono={Boolean(fs)}
        value={fs ? accessValues(fs.roots) : '未挂载'}
      />
    </>
  )
}

function AccessImpact({ access }: { access: PairingAccess }) {
  const { shell, fs } = access
  const fullRoot = access.runAs === 'root' && shell?.allow.includes('*')
  return (
    <Alert role="alert" tone={fullRoot ? 'danger' : 'warn'}>
      {shell && (fullRoot
        ? '有此设备 Shell 读取和调用权限的用户或 Agent 可执行任意 root 命令，完全控制这台设备。'
        : '有此设备 Shell 读取和调用权限的用户或 Agent 可向上述命令传入自选参数。')}
      {shell && '目录挂载范围及只读设置不限制 Shell。'}
      {fs && (fs.readOnly
        ? '有文件节点读取权限的用户或 Agent 可读取所列目录。'
        : '有文件节点读取权限的用户或 Agent 可查看所列目录，有写入权限时还可修改或删除文件。')}
    </Alert>
  )
}

/** Keep codes in this mounted dialog only. No query keys, mutation cache, URL, toast or invoke history. */
function PairingContent({ conn, onDone }: { conn: Connection, onDone: () => void }) {
  const origin = pairingOrigin(conn.baseUrl)
  const id = useId()
  const [code, setCode] = useState('')
  const [review, setReview] = useState<PairingReview>()
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<Action>()
  const request = useRef<AbortController | null>(null)
  const heading = useRef<HTMLParagraphElement>(null)
  const userCode = code.trim()
  const displayCode = userCode.toUpperCase().replace(/^(.{4})(.{4})$/, '$1-$2')
  const pending = review?.status === 'pending'
  const access = review?.access
  const needsConfirmation = Boolean(access) && !confirmed

  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (review) heading.current?.focus()
    else document.getElementById(id)?.focus()
  }, [id, review, error])
  useEffect(() => {
    if (!review || !pending || busy) return
    const timer = window.setTimeout(() => {
      setReview(undefined)
      setError('申请已过期，请在设备上重新申请。')
    }, Math.max(0, Date.parse(review.expiresAt) - Date.now()))
    return () => window.clearTimeout(timer)
  }, [busy, pending, review])

  const run = async (action: Action) => {
    if (request.current || !origin || !userCode) return
    if (action !== 'inspect' && (!pending || !review || Date.parse(review.expiresAt) <= Date.now())) return
    if (action === 'approve' && needsConfirmation) return
    const controller = new AbortController()
    request.current = controller
    setBusy(action)
    setError('')
    if (action === 'inspect') setConfirmed(false)
    try {
      const result = await withClient(conn, (client) => {
        const opts = { signal: controller.signal }
        if (action === 'inspect' || !review) return client.pairInspect({ userCode }, opts)
        const args = { userCode, requestId: review.requestId }
        return action === 'approve' ? client.pairApprove({ ...args, access: review.access }, opts) : client.pairDeny(args, opts)
      })
      if (!controller.signal.aborted) setReview(result)
    } catch (cause) {
      if (!controller.signal.aborted) {
        // A lost approval acknowledgement is ambiguous. Require a fresh inspection before any new decision.
        setReview(undefined)
        setError(problem(cause, action))
      }
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(undefined)
    }
  }

  return (
    <DialogContent
      className="auto-rows-max grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg"
      onOpenAutoFocus={(event) => {
        const field = document.getElementById(id)
        if (field) {
          event.preventDefault()
          field.focus()
        }
      }}
    >
      <DialogHeader className="pr-8 text-left">
        <DialogTitle>连接设备</DialogTitle>
        <DialogDescription>
          {review
            ? access ? '请与设备终端核对运行身份、访问范围和期限。' : '配对只允许设备在指定路径注册，不会自动共享文件或命令。'
            : '在要连接的设备上运行命令，保持终端开启。'}
        </DialogDescription>
      </DialogHeader>
      {!origin && <Alert role="alert" tone="warn">请使用 HTTPS 网关根地址配对。仅本机回环地址支持 HTTP。</Alert>}
      {origin && !review && (
        <>
          <PairingInstructions origin={origin} />
          <form
            className="space-y-2.5"
            onSubmit={(event) => {
              event.preventDefault()
              void run('inspect')
            }}
          >
            <Label htmlFor={id}>设备码</Label>
            <div className="flex gap-2">
              <Input
                aria-describedby={error ? `${id}-error` : `${id}-hint`}
                autoCapitalize="characters"
                autoComplete="off"
                className="h-10 min-w-0 flex-1 font-mono tracking-widest uppercase"
                id={id}
                onChange={(event) => {
                  setCode(event.target.value)
                  setError('')
                }}
                placeholder="XXXX-XXXX"
                readOnly={Boolean(busy)}
                spellCheck={false}
                value={code}
              />
              <Button className="h-10" disabled={!userCode || Boolean(busy)} loading={Boolean(busy)} type="submit">
                查看申请
              </Button>
            </div>
            <p className="text-xs text-muted-foreground" id={`${id}-hint`}>输入设备终端显示的 8 位代码，大小写均可。</p>
          </form>
          {error && <Alert id={`${id}-error`} role="alert" tone="danger">{error}</Alert>}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
            <span>审批需要 system/sk 管理权限</span>
            <Button asChild size="sm" variant="link">
              <Link to="/manage/sk">
                管理密钥
                <ArrowRight />
              </Link>
            </Button>
          </div>
        </>
      )}
      {origin && review && (
        <>
          <p className="text-sm leading-6 outline-none" ref={heading} role="status" tabIndex={-1}>
            {statusMessage[review.status]}
          </p>
          <KeyValueList.Root className="[&_.j-kv-row]:grid-cols-[6rem_minmax(0,1fr)] [&_.j-kv-label]:border-b-0">
            {pending && <KeyValueList.Item label="设备码" mono value={displayCode} />}
            <KeyValueList.Item label="设备名称" mono value={review.deviceId} />
            <KeyValueList.Item label="网关" value={origin} />
            <KeyValueList.Item label="注册路径" mono value={`device/${review.deviceId}`} />
            {access && <AccessRows access={access} />}
            {review.status !== 'denied' && <KeyValueList.Item label="凭据期限" value={duration(review.ttlSeconds)} />}
            {pending && <KeyValueList.Item label="申请截止" value={new Date(review.expiresAt).toLocaleString()} />}
          </KeyValueList.Root>
          {pending && access && (
            <div className="space-y-3">
              <AccessImpact access={access} />
              <Checkbox
                checked={confirmed}
                disabled={Boolean(busy)}
                label="我已核对设备，确认开放上述权限"
                onChange={setConfirmed}
              />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              className="mr-auto min-h-10"
              disabled={Boolean(busy)}
              onClick={() => {
                setCode('')
                setReview(undefined)
              }}
              variant="ghost"
            >
              {pending ? '重新输入' : '继续配对'}
            </Button>
            {pending
              ? (
                  <>
                    <Button className="min-h-10" disabled={Boolean(busy)} loading={busy === 'deny'} onClick={() => void run('deny')} variant="outline">
                      拒绝
                    </Button>
                    <Button className="min-h-10" disabled={Boolean(busy) || needsConfirmation} loading={busy === 'approve'} onClick={() => void run('approve')}>
                      批准配对
                    </Button>
                  </>
                )
              : (
                  <>
                    {review.status === 'approved' && (
                      <Button className="min-h-10" disabled={Boolean(busy)} loading={busy === 'inspect'} onClick={() => void run('inspect')} variant="outline">
                        查询状态
                      </Button>
                    )}
                    <Button className="min-h-10" disabled={Boolean(busy)} onClick={onDone}>设备列表</Button>
                  </>
                )}
          </div>
        </>
      )}
    </DialogContent>
  )
}

interface DialogProps {
  onOpenChange: (open: boolean) => void
  onRefresh: () => void
  open: boolean
}

export function DevicePairingDialog({ open, onOpenChange, onRefresh }: DialogProps) {
  const { conn, revision } = useSession()
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      {open && conn && (
        <PairingContent
          conn={conn}
          key={revision}
          onDone={() => {
            onOpenChange(false)
            onRefresh()
          }}
        />
      )}
    </Dialog>
  )
}
