import { useEffect, useRef, useState } from 'react'
import { FileUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { type Draft, readDraft, verifySource } from './manifest'
import { limit } from './resources'

interface Props {
  merge: (draft: Draft) => void
  name: string
  selected: string[]
}

export function ManifestImport({ merge, name, selected }: Props) {
  const conn = useConn()
  const input = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const previewPanel = useRef<HTMLElement>(null)
  const restoreFocus = useRef(false)
  const pending = useRef<AbortController | null>(null)
  const [preview, setPreview] = useState<Draft>()
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const additions = preview?.resources.filter(uri => !selected.includes(uri)) ?? []
  const overflow = selected.length + additions.length > limit
  const useFileName = !selected.length && name === 'team'

  // A verification only applies to the draft that was previewed.
  useEffect(() => () => pending.current?.abort(), [name, selected])

  useEffect(() => {
    if (preview && !restoreFocus.current) {
      previewPanel.current?.focus()
      restoreFocus.current = true
    } else if (!preview && !busy && restoreFocus.current) {
      trigger.current?.focus()
      restoreFocus.current = false
    }
  }, [preview, busy])

  async function open(file: File) {
    setBusy(true)
    setError('')
    setStatus('')
    try {
      setPreview(await readDraft(file, conn.sk))
    } catch {
      setError('请选择 Dashboard 导出的 JSON 清单，限 16 KiB、1–24 个互异的公开地址。')
    } finally {
      setBusy(false)
    }
  }

  async function confirm(draft: Draft) {
    if (pending.current || overflow) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const size = 4
      for (let start = 0; start < draft.resources.length; start += size) {
        setStatus(`正在核对来源，已完成 ${start} / ${draft.resources.length}`)
        const batch = draft.resources.slice(start, start + size)
        const checks = await Promise.allSettled(batch.map(uri => verifySource(conn, uri, controller.signal)))
        if (controller.signal.aborted) return
        const failed = checks.findIndex(result => result.status === 'rejected')
        if (failed >= 0) {
          setStatus('')
          setError(`第 ${start + failed + 1} 项无法确认唯一可用来源。请检查地址与权限，清单未改动。`)
          return
        }
      }
      merge({ workspace: useFileName ? draft.workspace : name, resources: [...selected, ...additions] })
      setPreview(undefined)
      setStatus(`已核对 ${draft.resources.length} 项，新增 ${additions.length} 项。`)
    } finally {
      if (pending.current === controller) {
        if (controller.signal.aborted) setStatus('核对已停止，清单未合入。')
        pending.current = null
        setBusy(false)
      }
    }
  }

  return (
    <div className="space-y-1 text-xs leading-5 text-muted-foreground">
      <input
        accept=".tbconfig,.json,application/json"
        aria-label="选择本地 .tbconfig"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void open(file)
        }}
        ref={input}
        type="file"
      />
      {preview
        ? (
            <section aria-label="本地导入预览" className="space-y-2 border-l-2 border-signal pl-3 focus-visible:outline-signal" ref={previewPanel} tabIndex={-1}>
              <p className="font-medium text-foreground [overflow-wrap:anywhere]">
                {`来自 ${preview.workspace} · ${preview.resources.length} 项，新增 ${additions.length} 项`}
              </p>
              <ol className="max-h-36 list-inside list-decimal overflow-y-auto font-mono [overflow-wrap:anywhere]">
                {preview.resources.map(uri => (
                  <li key={uri}>
                    {uri}
                    {selected.includes(uri) && '（已选）'}
                  </li>
                ))}
              </ol>
              <p>
                {useFileName ? '采用文件中的名称。' : '保留当前名称和已选项。'}
                核对时仅向当前网关发送资源地址，不读取正文。
              </p>
              {overflow && <p className="text-destructive" role="alert">合入后超过 24 项，请先移除部分已选项。</p>}
              <div className="flex flex-wrap gap-1">
                <Button className="h-9 rounded-md" disabled={busy || overflow} onClick={() => void confirm(preview)} size="sm" variant="outline">核对来源并合入</Button>
                <Button
                  className="h-9 rounded-md"
                  onClick={() => {
                    pending.current?.abort()
                    pending.current = null
                    setBusy(false)
                    setPreview(undefined)
                    setStatus('')
                    setError('')
                  }}
                  size="sm"
                  variant="ghost"
                >
                  取消
                </Button>
              </div>
            </section>
          )
        : (
            <Button className="h-9 rounded-md text-xs" disabled={busy} onClick={() => input.current?.click()} ref={trigger} size="sm" variant="outline">
              <FileUp />
              导入 .tbconfig
            </Button>
          )}
      {status && <p role="status">{status}</p>}
      {error && <p className="text-destructive" role="alert">{error}</p>}
    </div>
  )
}
