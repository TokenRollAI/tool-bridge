import { memo, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'

const pageSize = 100

// Bound the DOM even for a 256 KiB file made entirely of line breaks. Keep
// numeric offsets for this open response, then slice just the visible rows.
export const ReviewText = memo(function ReviewText({ content, line }: { content: string, line?: number }) {
  const starts = useMemo(() => {
    const offsets = [0]
    for (let i = 0; i < content.length - 1; i++) {
      if (content[i] === '\n') offsets.push(i + 1)
    }
    return offsets
  }, [content])
  const total = starts.length
  const [first, setFirst] = useState(() => line && line <= total ? Math.floor((line - 1) / pageSize) * pageSize : 0)
  const end = Math.min(total, first + pageSize)
  if (!content) return <p className="text-xs text-muted-foreground">文件为空</p>
  return (
    <>
      {line && line > total && <p className="text-xs text-muted-foreground" role="status">指定行超出文件范围，已从第一行显示。</p>}
      <pre aria-label="文件正文" className="max-h-72 max-w-full overflow-auto font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]" key={first}>
        {starts.slice(first, end).map((start, i) => {
          const number = first + i + 1
          const text = content.slice(start, starts[number])
          return (
            <span
              className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 before:min-w-[4ch] before:text-right before:text-muted-foreground before:tabular-nums before:select-none before:content-[attr(data-line)]"
              data-line={number}
              key={number}
            >
              {number === line
                ? <mark className="bg-signal-soft text-foreground" ref={node => node?.scrollIntoView?.({ block: 'center' })}>{text}</mark>
                : <span>{text}</span>}
            </span>
          )
        })}
      </pre>
      {total > pageSize && (
        <div className="flex flex-wrap items-center justify-between gap-1">
          <Button className="min-h-9" disabled={first === 0} onClick={() => setFirst(first - pageSize)} size="sm" variant="ghost">上一段</Button>
          <span className="text-xs text-muted-foreground tabular-nums" role="status">{`${first + 1}–${end} / ${total} 行`}</span>
          <Button className="min-h-9" disabled={end === total} onClick={() => setFirst(end)} size="sm" variant="ghost">下一段</Button>
        </div>
      )}
    </>
  )
})
