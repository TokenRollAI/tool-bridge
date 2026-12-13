import { type AgentProfile, sessionProofOf } from '@tool-bridge/sdk/client'
import { Alert } from '@tokenroll/juice/primitives'
import { useState } from 'react'
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { ConfirmAction } from '@/components/ConfirmAction'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card } from '@/components/ui/card'
import { sessionEndImpact, useAgentWindow } from './agent-window-context'
import { localTime, useCollaborationAction } from './shared'
import { Address } from './Address'

export interface AgentPanel {
  mode: 'open' | 'register'
  name?: string
}

export function AgentForm({ panel, close, registered, opened }: {
  close: () => void
  opened: () => void
  panel: AgentPanel
  registered: (name: string) => void
}) {
  const { setSession } = useAgentWindow()
  const { busy, error, run } = useCollaborationAction()
  const [name, setName] = useState(panel.name ?? '')
  const [description, setDescription] = useState('')
  const register = panel.mode === 'register'
  const valid = /^[a-z][a-z0-9-]{0,47}$/.test(name)

  function submit() {
    if (!valid) return
    if (register) {
      void run((client, options) => client.agents.register({ name, description: description.trim() }, options), profile => registered(profile.name))
    } else {
      void run((client, options) => client.agents.open({ name }, options), (result) => {
        setSession(result)
        opened()
      })
    }
  }

  return (
    <Sheet onOpenChange={next => !next && !busy && close()} open side="right">
      <SheetContent className="bg-panel" showCloseButton={!busy}>
        <SheetHeader>
          <SheetTitle>{register ? '登记 Agent' : '在此窗口打开会话'}</SheetTitle>
          <SheetDescription>
            {register
              ? '将名称绑定到当前身份。离线时也能收到委托，登记不会启动后台进程。'
              : '仅可打开当前身份的 Agent。会话有效期一小时，需手动续期。刷新、关闭标签页或切换身份后，凭据无法恢复。'}
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="agent-name">Agent 名称</Label>
            <Input autoCapitalize="none" autoComplete="off" disabled={busy} id="agent-name" maxLength={48} onChange={e => setName(e.target.value)} placeholder="reviewer" spellCheck={false} value={name} />
            <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
              {valid ? 'agent://' + name : '以小写字母开头，限小写字母、数字和连字符，最多 48 个字符。'}
            </p>
          </div>
          {register && (
            <div className="space-y-2">
              <Label htmlFor="agent-description">简介（可选）</Label>
              <Input autoComplete="off" disabled={busy} id="agent-description" maxLength={200} onChange={e => setDescription(e.target.value)} placeholder="例如，负责评审项目变更" value={description} />
            </div>
          )}
          {error && <Alert role="alert" tone="danger">{error}</Alert>}
        </SheetBody>
        <SheetFooter>
          <Button disabled={busy} onClick={close} variant="ghost">取消</Button>
          <Button disabled={busy || !valid} loading={busy} onClick={submit}>{register ? '确认登记' : '确认打开'}</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

export function SessionBar({ show, refresh }: { refresh: () => void, show: (panel: AgentPanel) => void }) {
  const { session, expired, setSession } = useAgentWindow()
  const { run, busy, error } = useCollaborationAction()

  return (
    <Card className="space-y-3 rounded-[16px] px-5 py-4" variant="slab">
      {expired && (
        <Alert role="status" tone="warn">
          会话已到期。
          {sessionEndImpact}
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {session
          ? (
              <>
                <div className="min-w-0 flex-1 basis-64">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <strong className="text-sm">本窗口会话</strong>
                    <span className="text-xs text-muted-foreground">
                      {localTime(session.expiresAt)}
                      {' '}
                      到期
                    </span>
                  </div>
                  <Address label="复制会话地址" value={'session://' + session.name + '/' + session.sessionId} />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy}
                    onClick={() => void run((client, options) => client.agents.heartbeat(sessionProofOf(session), options), (updated) => {
                      setSession(updated)
                      refresh()
                    })}
                    variant="outline"
                  >
                    续期一小时
                  </Button>
                  <ConfirmAction
                    actionLabel="确认关闭"
                    description={sessionEndImpact}
                    onConfirm={() => run((client, options) => client.agents.close(sessionProofOf(session), options), () => {
                      setSession()
                      refresh()
                    })}
                    title="关闭本窗口会话？"
                    trigger={<Button disabled={busy} variant="ghost">关闭会话</Button>}
                  />
                </div>
              </>
            )
          : (
              <>
                <div className="min-w-0 flex-1 basis-64 space-y-1">
                  <strong className="text-sm">本窗口未打开会话</strong>
                  <p className="text-sm text-muted-foreground">可以直接发送委托。要领取任务，请先用已登记的 Agent 打开会话。</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => show({ mode: 'register' })} variant="ghost">登记 Agent</Button>
                  <Button onClick={() => show({ mode: 'open' })} variant="outline">打开会话</Button>
                </div>
              </>
            )}
      </div>
      {error && session && <Alert role="alert" tone="danger">{error}</Alert>}
    </Card>
  )
}

export function AgentRow({ profile, send, open }: {
  open: (name: string) => void
  profile: AgentProfile
  send: (to: string) => void
}) {
  const { session } = useAgentWindow()
  return (
    <li className="space-y-2 px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Address value={profile.uri} />
          {profile.presence === 'online'
            ? (
                <Badge variant="ok">
                  {profile.sessions.length}
                  {' '}
                  个在线会话
                </Badge>
              )
            : <Badge variant="secondary">离线可收件</Badge>}
        </div>
        <div className="flex flex-wrap gap-2">
          {!session && <Button className="min-h-9" onClick={() => open(profile.name)} size="sm" variant="ghost">打开会话</Button>}
          <Button className="min-h-9" onClick={() => send(profile.uri)} size="sm" variant="outline">委托给 Agent</Button>
        </div>
      </div>
      {profile.description && <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{profile.description}</p>}
      {profile.sessions.map(item => (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2" key={item.id}>
          <div className="min-w-0 text-muted-foreground">
            <Address value={item.uri} />
            <p className="text-xs">
              {localTime(item.expiresAt)}
              {' '}
              到期
              {item.id === session?.sessionId && ' · 本窗口'}
            </p>
          </div>
          <Button className="min-h-9" onClick={() => send(item.uri)} size="sm" variant="outline">仅委托此会话</Button>
        </div>
      ))}
    </li>
  )
}
