import { Pencil, StickyNote } from 'lucide-react'
import { useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { useInvalidate, useInvoke } from '@/lib/queries'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'

function AddNoteTrigger() {
  return (
    <Button className="h-7 px-2 text-xs text-muted-foreground" size="xs" variant="ghost">
      <StickyNote />
      添加补充说明
    </Button>
  )
}

function NoteDialog({
  path,
  current,
  trigger,
}: {
  current: string
  path: string
  trigger: React.ReactNode
}) {
  const invoke = useInvoke()
  const invalidate = useInvalidate()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState(current)
  const [err, setErr] = useState<string | null>(null)

  const done = (msg: string) => {
    toast.success(msg)
    setOpen(false)
    setErr(null)
    invalidate('help', 'helpMarkdown', 'tree')
  }

  const save = () => {
    if (text.trim() === '') {
      setErr('内容不能为空(清除请用「移除」)')
      return
    }
    invoke.mutate(
      { commandPath: 'system/annotation/set', args: { path, text: text.trim() } },
      { onSuccess: () => done('补充说明已保存'), onError: e => setErr(e.message) },
    )
  }

  const remove = () => {
    invoke.mutate(
      { commandPath: 'system/annotation/remove', args: { path } },
      { onSuccess: () => done('补充说明已移除'), onError: e => setErr(e.message) },
    )
  }

  return (
    <Dialog
      onOpenChange={(o) => {
        setOpen(o)
        if (o) setText(current)
      }}
      open={open}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words text-base">
            补充说明 ·
            {' '}
            <code className="font-mono text-sm">{path === '' ? '/' : path}</code>
          </DialogTitle>
          <DialogDescription>
            展示在该路径 ~help 的 Notes 区块(admin scope;≤ 2000 字符)。
          </DialogDescription>
        </DialogHeader>
        <Textarea
          className="min-h-28 text-sm"
          maxLength={2000}
          onChange={e => setText(e.target.value)}
          placeholder="这个路径的使用要点、前置条件、已知坑……"
          value={text}
        />
        {err && (
          <p className="text-xs text-destructive" role="alert">
            {err}
          </p>
        )}
        <DialogFooter>
          {current !== '' && (
            <Button disabled={invoke.isPending} onClick={remove} variant="outline">
              移除
            </Button>
          )}
          <Button disabled={invoke.isPending} loading={invoke.isPending} onClick={save}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Path 补充说明卡片(system/annotation,对等 `tb note`):
 * 展示来自 ~help 注入的 note(零额外请求),编辑/清除走 system/annotation set/remove
 * (admin scope,无权时 403 toast)。
 */
export function NoteCard({ path, note }: { note?: string, path: string }) {
  if (note === undefined) {
    return (
      <div className="flex items-center gap-2">
        <NoteDialog current="" path={path} trigger={<AddNoteTrigger />} />
      </div>
    )
  }
  return (
    <div className="flex min-w-0 items-start gap-2.5 rounded-[12px] border border-warn/30 bg-warn-soft/75 px-3.5 py-2.5">
      <StickyNote className="mt-0.5 size-3.5 shrink-0 text-warn" />
      <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm text-foreground">{note}</p>
      <NoteDialog
        current={note}
        path={path}
        trigger={(
          <Button aria-label="编辑补充说明" size="icon-xs" title="编辑补充说明" variant="ghost">
            <Pencil />
          </Button>
        )}
      />
    </div>
  )
}
