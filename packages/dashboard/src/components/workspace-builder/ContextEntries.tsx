import { ArrowUp, Check, ChevronRight, FileText, Folder, Plus } from 'lucide-react'
import { Spinner } from '@tokenroll/juice/primitives'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { type Entries, listEntries } from './entries'
import { type Candidate, limit } from './resources'

interface Location {
  cursors: string[]
  folder: string
}

interface Props {
  checking: string
  choose: (row: Candidate) => Promise<void>
  parent: Candidate
  selected: string[]
}

export function ContextEntries({ parent, selected, checking, choose }: Props) {
  const conn = useConn()
  const panel = useRef<HTMLDivElement>(null)
  const [stack, setStack] = useState<Location[]>([{ folder: '', cursors: [] }])
  const [page, setPage] = useState<Entries | null>()
  const { folder, cursors } = stack.at(-1)!

  function navigate(next: Location[]) {
    panel.current?.focus()
    setPage(undefined)
    setStack(next)
  }

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void listEntries(conn, parent, folder, cursors.at(-1), signal)
      .then((result) => {
        if (!signal.aborted) setPage(result.cursor && cursors.includes(result.cursor) ? null : result)
      })
      .catch(() => { if (!signal.aborted) setPage(null) })
    return () => controller.abort()
  }, [conn, parent, folder, cursors])

  const next = page?.cursor
  const previous = stack.slice(0, -1)
  return (
    <div aria-label={parent.uri + ' 条目'} className="space-y-1 border-t border-border/60 bg-muted/30 px-3 py-1.5 focus-visible:outline-signal" ref={panel} role="group" tabIndex={-1}>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {folder && (
          <Button className="h-9 shrink-0" onClick={() => navigate(previous)} size="sm" variant="ghost">
            <ArrowUp />
            上一级
          </Button>
        )}
        <span className="min-w-0 [overflow-wrap:anywhere]" role="status">{folder ? folder + '/' : '只列出条目，不读取正文'}</span>
      </div>
      {page === undefined
        ? (
            <p className="flex items-center gap-2 py-2 text-xs" role="status">
              <Spinner size="xs" />
              正在核对来源并加载条目…
            </p>
          )
        : page === null
          ? (
              <div className="flex items-center gap-2 text-xs" role="alert">
                无法列出条目，请检查来源和读取权限。
                <Button className="h-9 shrink-0" onClick={() => navigate([...previous, { folder, cursors: [...cursors] }])} size="sm" variant="outline">重试</Button>
              </div>
            )
          : !page.items.length
              ? <p className="py-2 text-xs" role="status">本页没有可选条目。</p>
              : (
                  <ul>
                    {page.items.map(({ directory, row }) => {
                      const path = row.hit.selector!
                      const active = !directory && selected.includes(row.uri)
                      return (
                        <li key={path + (directory ? '/' : '')}>
                          <Button
                            aria-label={directory ? '打开目录 ' + path : (active ? '取消选择 ' : '加入 ') + row.uri}
                            aria-pressed={directory ? undefined : active}
                            className="h-auto min-h-10 w-full justify-start gap-2 rounded-md px-2 text-left whitespace-normal [&_.j-btn-content]:w-full [&_.j-btn-content]:min-w-0"
                            disabled={!directory && (!!checking || (!active && selected.length >= limit))}
                            onClick={() => directory ? navigate([...stack, { folder: path, cursors: [] }]) : void choose(row)}
                            variant="ghost"
                          >
                            {directory ? <Folder /> : <FileText />}
                            <code className="min-w-0 flex-1 text-xs [overflow-wrap:anywhere]">{folder ? path.slice(folder.length + 1) : path}</code>
                            {directory ? <ChevronRight /> : checking === row.uri ? <Spinner size="xs" /> : active ? <Check className="text-signal" /> : <Plus />}
                          </Button>
                        </li>
                      )
                    })}
                  </ul>
                )}
      {(cursors.length > 0 || next) && (
        <div className="flex items-center justify-between gap-1 text-xs">
          <Button className="h-9" disabled={!cursors.length} onClick={() => navigate([...previous, { folder, cursors: cursors.slice(0, -1) }])} size="sm" variant="ghost">上一页</Button>
          <span aria-live="polite">{`第 ${cursors.length + 1} 页`}</span>
          <Button className="h-9" disabled={!next} onClick={() => next && navigate([...previous, { folder, cursors: [...cursors, next] }])} size="sm" variant="ghost">下一页</Button>
        </div>
      )}
    </div>
  )
}
