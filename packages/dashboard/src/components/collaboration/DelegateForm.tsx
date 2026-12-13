import { type AgentTask, parseAgentTarget, parseResourceUri } from '@tool-bridge/sdk/client'
import { Alert } from '@tokenroll/juice/primitives'
import { useState } from 'react'
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAgentWindow } from './agent-window-context'
import { useCollaborationAction } from './shared'

function targetAddress(text: string) {
  const to = text.includes('://') ? text : 'agent://' + text
  try {
    return { to, ...parseAgentTarget(to) }
  } catch {
    return undefined
  }
}

function validResource(text: string) {
  try {
    return !!parseResourceUri(text)
  } catch {
    return false
  }
}

export function DelegateForm({ to, close, sent }: { close: () => void, sent: (task: AgentTask) => void, to?: string }) {
  const { attempt } = useAgentWindow()
  const [draft] = useState(() => !to || attempt.current?.to === to ? attempt.current : undefined)
  const [address, setAddress] = useState(to ?? draft?.to ?? '')
  const [instruction, setInstruction] = useState(draft?.instruction ?? '')
  const [reference, setReference] = useState(draft?.reference ?? '')
  const [version, setVersion] = useState(draft?.version ?? '')
  const { run, busy, error } = useCollaborationAction()
  const target = targetAddress(address.trim())
  const resource = reference.trim()
  const revision = version.trim()
  const validPair = (!resource && !revision) || (!!revision && validResource(resource))
  const ready = target && instruction.trim() && validPair

  function submit() {
    if (!target || !ready) return
    void run((client, options) => {
      const previous = attempt.current
      const task = {
        to: target.to, instruction: instruction.trim(),
        ...(resource ? { reference: resource, version: revision } : {}),
      }
      // A lost response may follow a successful delivery. Retry an identical
      // submission with its original ID even after closing this sheet.
      const same = previous && previous.to === task.to && previous.instruction === task.instruction
        && previous.reference === task.reference && previous.version === task.version
      attempt.current = same ? previous : { ...task, requestId: crypto.randomUUID() }
      return client.tasks.create(attempt.current, options)
    }, (result) => {
      attempt.current = undefined
      sent(result)
    })
  }

  return (
    <Sheet onOpenChange={next => !next && !busy && close()} open side="right">
      <SheetContent className="bg-panel" showCloseButton={!busy}>
        <SheetHeader>
          <SheetTitle>发起委托</SheetTitle>
          <SheetDescription>请核对接收方。委托只发送文本，不会授权资源访问或自动执行命令。</SheetDescription>
        </SheetHeader>
        <SheetBody className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="delegate-to">接收方</Label>
            <Input autoCapitalize="none" autoComplete="off" disabled={busy} id="delegate-to" maxLength={100} onChange={e => setAddress(e.target.value)} placeholder="reviewer 或 session://…" spellCheck={false} value={address} />
            <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
              {target?.sessionId
                ? '只有指定会话能领取，关闭或到期后未领取的任务将失效。'
                : target ? '发给 ' + target.to + '，离线时也能收件。' : '填写已登记的 Agent 名称，或粘贴 agent://、session:// 地址。'}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="delegate-instruction">任务说明</Label>
            <Textarea autoComplete="off" disabled={busy} id="delegate-instruction" maxLength={4000} onChange={e => setInstruction(e.target.value)} placeholder="希望对方检查什么，报告需要包含哪些信息？" rows={6} value={instruction} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="delegate-reference">资源引用（可选）</Label>
            <Input autoComplete="off" disabled={busy} id="delegate-reference" maxLength={512} onChange={e => setReference(e.target.value)} placeholder="context://bridge" spellCheck={false} value={reference} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="delegate-version">资源版本</Label>
            <Input autoComplete="off" disabled={busy} id="delegate-version" maxLength={128} onChange={e => setVersion(e.target.value)} placeholder="提交哈希或版本标识" value={version} />
            <p className="text-xs text-muted-foreground">
              {resource && !validResource(resource) ? '请填写有效的资源地址。' : '引用资源时需同时提供版本。'}
            </p>
          </div>
          {error && <Alert role="alert" tone="danger">{error}</Alert>}
          {(draft || error) && <p className="text-xs text-muted-foreground">原样重试会沿用同一请求 ID。修改内容后将创建新委托。</p>}
        </SheetBody>
        <SheetFooter>
          <Button disabled={busy} onClick={close} variant="ghost">取消</Button>
          <Button disabled={busy || !ready} loading={busy} onClick={submit}>发送委托</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
