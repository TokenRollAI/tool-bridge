import { createDeviceInvite, type DeviceInviteInput, pairingOrigin } from '@tool-bridge/sdk/client'
import { Alert, Checkbox, SegmentedControl } from '@tokenroll/juice/primitives'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { CheckCircle2, Copy, RefreshCw } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ApiError, type Connection, withClient } from '@/lib/api'
import { useSession } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

type Invite = Awaited<ReturnType<typeof createDeviceInvite>>
type CheckOnline = (deviceId: string) => Promise<boolean>
type Progress = { invite: Invite, stage: 'waiting' } | { stage: 'claimed' | 'online' }
const choiceStyle = 'w-full [&_.j-seg-btn]:min-h-9 [&_.j-seg-btn]:flex-1 [&_.j-seg-btn]:justify-center [&_.j-seg-btn]:px-1'

function inviteProblem(error: unknown) {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'permission_denied': return '需要 system/sk 管理权限。请切换到有权限的连接。'
      case 'conflict': return '设备名称已被占用。若刚生成过命令，请等待它过期或换一个名称。'
      case 'invalid_argument': return '请检查设备名称、运行身份和连接方式。'
      case 'rate_limited': return '生成过于频繁，请稍后重试。'
      case 'not_found': return '网关不支持一键接入，请升级网关或改用设备码。'
    }
  }
  return '无法确认是否已生成命令。请检查网关连接，或等 5 分钟后重试。'
}

// Never render the bearer, including in hidden inputs, accessible names or error messages.
function CopyCommand({ invite, onExpire }: { invite: Invite, onExpire: () => void }) {
  const deadline = Date.parse(invite.expiresAt)
  const [remaining, setRemaining] = useState(() => Math.ceil((deadline - Date.now()) / 1000))
  const [feedback, setFeedback] = useState('')
  const copyButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    copyButton.current?.focus()
  }, [])
  useEffect(() => {
    const tick = () => {
      const seconds = Math.ceil((deadline - Date.now()) / 1000)
      if (seconds <= 0) onExpire()
      else setRemaining(seconds)
    }
    const timer = window.setInterval(tick, 1000)
    const expiry = window.setTimeout(onExpire, Math.max(0, deadline - Date.now()))
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      window.clearTimeout(expiry)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [deadline, onExpire])

  const copy = async () => {
    if (Date.now() >= deadline) return onExpire()
    try {
      await navigator.clipboard.writeText(invite.command)
      setFeedback('已复制，请粘贴到目标设备的终端运行。')
    } catch {
      setFeedback('无法复制。请允许浏览器访问剪贴板后重试。')
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm tabular-nums">
          {`${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')} 后失效 · 仅可领取一次`}
        </span>
        <Button className="min-h-10" onClick={() => void copy()} ref={copyButton} type="button">
          <Copy />
          复制接入命令
        </Button>
      </div>
      <p className="text-sm" role="status">{feedback}</p>
      <p className="text-xs leading-5 text-muted-foreground">
        命令含一次性凭据，请勿分享或保存到终端历史。关闭后无法再次复制，已复制的命令在领取或到期前仍有效。
      </p>
    </div>
  )
}

interface InviteOptions {
  access: 'register' | 'shell'
  mode: 'service' | 'foreground'
  name: string
  runAs: DeviceInviteInput['runAs']
}

interface ContentProps {
  checkOnline: CheckOnline
  conn: Connection
  onDone: () => void
  onPair: () => void
}

function InviteContent({ conn, checkOnline, onDone, onPair }: ContentProps) {
  const origin = pairingOrigin(conn.baseUrl)
  const id = useId()
  const [{ name, runAs, mode, access }, setOptions] = useState<InviteOptions>({
    name: '', runAs: 'user', mode: 'service', access: 'register',
  })
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<Progress>()
  const [attempt, setAttempt] = useState(0)
  const request = useRef<AbortController | null>(null)
  const deviceId = name.trim()
  const valid = /^[a-z0-9][a-z0-9._-]{0,62}$/.test(deviceId)
  const full = access === 'shell'
  const temporary = mode === 'foreground'
  const identity = runAs === 'root' ? 'root' : '普通用户'
  const canGenerate = valid && !busy && (!full || confirmed)

  const changeOptions = (change: Partial<InviteOptions>) => {
    setOptions(previous => ({ ...previous, ...change }))
    setConfirmed(false)
    setError('')
  }
  const expire = useCallback(() => {
    setProgress(undefined)
    setError('接入命令已过期。若已运行，请先查看设备列表。')
  }, [])

  useEffect(() => () => request.current?.abort(), [])

  // Keep all bearer material local. Once consumed, discard the entire response
  // before refreshing the ordinary device list, which may be cached.
  useEffect(() => {
    if (!progress || progress.stage === 'online') return
    const controller = new AbortController()
    const { signal } = controller
    let timer: number
    let checks = 0
    const check = async () => {
      try {
        if (progress.stage === 'waiting') {
          const { userCode, expiresAt } = progress.invite
          if (Date.parse(expiresAt) <= Date.now()) return
          const review = await withClient(conn, client => client.pairInspect({ userCode }, { signal }))
          if (signal.aborted) return
          if (review.deviceId !== deviceId || review.status === 'denied') {
            setProgress(undefined)
            setError('接入命令已失效，请核对设备后重新生成。')
            return
          }
          if (review.status === 'consumed') {
            setProgress({ stage: 'claimed' })
            return
          }
        } else {
          const online = await checkOnline(deviceId)
          if (signal.aborted) return
          if (online) {
            setProgress({ stage: 'online' })
            return
          }
          if (++checks >= 6) {
            setError('暂未在已加载的列表中确认在线。请检查终端输出，或到设备列表查看更多。')
            return
          }
        }
        timer = window.setTimeout(check, 5000)
      } catch (cause) {
        if (signal.aborted) return
        if (cause instanceof ApiError && cause.code === 'not_found') {
          setProgress(undefined)
          setError('接入命令已失效，请先检查设备列表。')
        } else {
          setError('暂时无法查询状态，请稍后重试。')
        }
      }
    }
    timer = window.setTimeout(check, progress.stage === 'waiting' && !attempt ? 5000 : 0)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [attempt, checkOnline, conn, deviceId, progress])

  const generate = async () => {
    if (!origin || !canGenerate || request.current || progress) return
    const input: DeviceInviteInput = {
      deviceId, runAs,
      ...(temporary ? { ttlSeconds: 7200 } : {}),
      ...(full ? { allow: ['*'] } : {}),
    }
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError('')
    setAttempt(0)
    try {
      const invite = await withClient(conn, client => createDeviceInvite(client, conn.baseUrl, input, { signal: controller.signal }))
      if (controller.signal.aborted) return
      if (invite.deviceId !== deviceId || !(Date.parse(invite.expiresAt) > Date.now())) {
        setError('接入命令无效或已过期，请重新生成。')
        return
      }
      setProgress({ stage: 'waiting', invite })
    } catch (cause) {
      if (!controller.signal.aborted) setError(inviteProblem(cause))
    } finally {
      request.current = null
      if (!controller.signal.aborted) {
        setConfirmed(false)
        setBusy(false)
      }
    }
  }

  return (
    <DialogContent
      className="auto-rows-max grid-cols-[minmax(0,1fr)] overflow-y-auto p-4 sm:max-w-lg sm:p-6"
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
        <DialogDescription className="[overflow-wrap:anywhere]">
          Linux 一键接入 · 自动下载独立程序，无需 Node.js。
          {origin && <span className="block">{origin}</span>}
        </DialogDescription>
      </DialogHeader>
      {!origin && <Alert role="alert" tone="warn">请使用 HTTPS 网关根地址。仅本机回环地址支持 HTTP。</Alert>}
      {origin && !progress && (
        <form
          className="min-w-0 space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            void generate()
          }}
        >
          <fieldset className="min-w-0 space-y-3" disabled={busy}>
            <div className="space-y-2">
              <Label htmlFor={id}>设备名称</Label>
              <Input
                aria-describedby={`${id}-hint`}
                aria-invalid={!!deviceId && !valid}
                autoCapitalize="none"
                autoComplete="off"
                className="h-10"
                id={id}
                onChange={event => changeOptions({ name: event.target.value })}
                placeholder="例如 sg-vps"
                spellCheck={false}
                value={name}
              />
              <p className="text-xs leading-5 text-muted-foreground" id={`${id}-hint`}>
                {deviceId && !valid ? '用小写字母或数字开头，可含 . _ -，最长 63 位。' : '生成的命令 5 分钟内有效，只能领取一次。'}
              </p>
            </div>
            <div className="space-y-1.5">
              <p className="text-sm font-medium">运行身份</p>
              <SegmentedControl
                aria-label="运行身份"
                className={choiceStyle}
                onChange={runAs => changeOptions({ runAs })}
                options={[{ label: '普通用户', value: 'user' }, { label: 'root', value: 'root' }]}
                role="group"
                value={runAs}
              />
            </div>
            <div className="space-y-1.5">
              <p className="text-sm font-medium">连接方式</p>
              <SegmentedControl
                aria-label="连接方式"
                className={choiceStyle}
                onChange={mode => changeOptions({ mode })}
                options={[{ label: '长期 · systemd', value: 'service' }, { label: '临时 · 前台', value: 'foreground' }]}
                role="group"
                value={mode}
              />
              <p className="text-xs leading-5 text-muted-foreground">
                {temporary ? '前台运行，关闭终端即断开。凭据自领取起 2 小时有效。' : `安装 systemd ${runAs === 'root' ? '系统' : '用户'}服务，退出终端后继续运行。凭据长期有效，直至撤销。`}
              </p>
            </div>
            <div className="space-y-1.5">
              <p className="text-sm font-medium">远程权限</p>
              <SegmentedControl
                aria-label="远程权限"
                className={choiceStyle}
                onChange={access => changeOptions({ access })}
                options={[{ label: '仅注册', value: 'register' }, { label: '完全命令权限', value: 'shell' }]}
                role="group"
                value={access}
              />
              {full
                ? (
                    <>
                      <Alert role="alert" tone="danger">
                        {`拥有此设备 Shell 读取和调用权限的用户或 Agent 可用 ${identity} 身份执行任意命令，`}
                        {runAs === 'root' ? '完全控制整台设备。' : '读写该用户可访问的文件。'}
                      </Alert>
                      <Checkbox checked={confirmed} label={`确认允许以 ${identity} 身份执行任意命令`} onChange={setConfirmed} />
                    </>
                  )
                : <p className="text-xs leading-5 text-muted-foreground">只注册设备，不开放文件或远程命令。</p>}
            </div>
          </fieldset>
          {error && <Alert role="alert" tone="warn">{error}</Alert>}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <Button className="min-h-10 px-1" disabled={busy} onClick={onPair} type="button" variant="link">用设备码审批</Button>
            <Button className="min-h-10" disabled={!canGenerate} loading={busy} type="submit" variant={full ? 'destructive' : 'default'}>
              生成接入命令
            </Button>
          </div>
        </form>
      )}
      {progress && (
        <>
          <div className="space-y-1 text-sm">
            <p className="font-mono font-medium [overflow-wrap:anywhere]">{`device/${deviceId}`}</p>
            <p className="text-xs text-muted-foreground">
              {[identity, temporary ? '前台 2 小时' : 'systemd 长期运行', full ? '完全命令权限' : '仅注册'].join(' · ')}
            </p>
          </div>
          <p className="flex items-center gap-2 text-sm font-medium" role="status">
            {progress.stage === 'online'
              ? (
                  <>
                    <CheckCircle2 className="size-4 text-ok" />
                    接入完成，设备已在线。
                  </>
                )
              : progress.stage === 'claimed'
                ? '设备已领取凭据，尚未确认在线。'
                : `等待领取。请以 ${identity} 身份在目标设备上运行命令。`}
          </p>
          {progress.stage === 'waiting' && <CopyCommand invite={progress.invite} onExpire={expire} />}
          {error && <Alert role="alert" tone="warn">{error}</Alert>}
          <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
            {progress.stage !== 'online' && (
              <Button
                className="min-h-10"
                onClick={() => {
                  setAttempt(value => value + 1)
                  setError('')
                }}
                variant="outline"
              >
                <RefreshCw />
                查询状态
              </Button>
            )}
            <Button className="min-h-10" onClick={onDone} variant={progress.stage === 'online' ? 'default' : 'ghost'}>
              {progress.stage === 'online' ? '完成' : '设备列表'}
            </Button>
          </div>
        </>
      )}
    </DialogContent>
  )
}

interface DialogProps {
  checkOnline: CheckOnline
  onOpenChange: (open: boolean) => void
  onPair: () => void
  open: boolean
}

export function DeviceInviteDialog({ open, onOpenChange, ...props }: DialogProps) {
  const { conn, revision } = useSession()
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      {open && conn && <InviteContent conn={conn} key={revision} onDone={() => onOpenChange(false)} {...props} />}
    </Dialog>
  )
}
