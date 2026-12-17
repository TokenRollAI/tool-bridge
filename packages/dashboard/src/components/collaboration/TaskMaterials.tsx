import type { WorkspaceDocument, WorkspaceMaterial } from '@tool-bridge/sdk/client'
import { Alert, Spinner } from '@tokenroll/juice/primitives'
import { useEffect, useRef, useState } from 'react'
import { ApiError, withClient } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { useKeyBase } from '@/lib/queries'
import { MaterialContent } from './MaterialContent'
import { Address } from './Address'

type Preview = { document?: WorkspaceDocument, error?: string, raw?: boolean, sourceId: string }

function readError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'conflict') return '来源或版本已变化，无法打开委托中的版本。请向提交方核对。'
    if ([401, 403, 404].includes(error.status)) return '当前身份无法读取，材料可能已移除或权限已变更。'
    if (error.status === 502) return '无法核实来源和版本，已停止显示正文。'
  }
  return '暂时无法打开此版本，请检查网关连接及材料格式后重试。'
}

function MaterialAddress({ material }: { material: WorkspaceMaterial }) {
  const [expanded, setExpanded] = useState(false)
  const { uri, path, version, sourceId } = material
  const short = version.length > 24 ? version.slice(0, 10) + '…' + version.slice(-6) : version
  return (
    <div className="min-w-0 text-xs">
      <code className="block truncate text-[13px] leading-5" title={uri}>{uri}</code>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <p className="min-w-0 truncate text-muted-foreground" title={version}>{`版本 ${short} · ${path}`}</p>
        <Button
          aria-expanded={expanded}
          className="min-h-9 shrink-0"
          onClick={() => setExpanded(!expanded)}
          size="sm"
          variant="ghost"
        >
          {expanded ? '收起来源' : '查看来源'}
        </Button>
      </div>
      {expanded && (
        <div className="space-y-1 border-l border-border pl-3 text-muted-foreground">
          <Address label="复制材料地址" value={uri} />
          <p>{'节点路径 · ' + path}</p>
          <p>完整版本</p>
          <Address label="复制完整版本" value={version} />
          <p>来源标识</p>
          <Address label="复制来源标识" value={sourceId} />
        </div>
      )}
    </div>
  )
}

function MaterialList({ title, refs }: { refs: WorkspaceMaterial[], title: string }) {
  const conn = useConn()
  const current = useRef<AbortController | null>(null)
  const [preview, setPreview] = useState<Preview>()
  useEffect(() => () => current.current?.abort(), [])

  // Only explicit reads. Keep the document out of query and mutation caches.
  function open(ref: WorkspaceMaterial) {
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    const { sourceId } = ref
    setPreview({ sourceId })
    void withClient(conn, client => client.workspace.open(ref, { signal })).then(
      (document) => { if (!signal.aborted) setPreview({ sourceId, document }) },
      (error) => { if (!signal.aborted) setPreview({ sourceId, error: readError(error) }) },
    )
  }

  return (
    <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
      <h4 className="font-medium">{`${title} · ${refs.length}`}</h4>
      <ul className="divide-y divide-border/60">
        {refs.map((ref) => {
          const active = preview?.sourceId === ref.sourceId ? preview : undefined
          return (
            <li className="min-w-0 space-y-1 py-2" key={ref.sourceId}>
              <MaterialAddress material={ref} />
              <div className="flex flex-wrap items-center gap-1">
                {active?.document && (
                  <>
                    <span className="mr-auto text-xs text-muted-foreground" role="status">已核验</span>
                    <Button className="min-h-9" onClick={() => setPreview({ ...active, raw: !active.raw })} size="sm" variant="ghost">
                      {active.raw ? '返回预览' : '查看原文'}
                    </Button>
                  </>
                )}
                {active && !active.error && !active.document
                  ? <Spinner size="xs" />
                  : (
                      <Button
                        aria-label={(active ? '重新核验 ' : '打开此版本 ') + ref.uri}
                        className="min-h-9"
                        onClick={() => open(ref)}
                        size="sm"
                        variant={active ? 'ghost' : 'outline'}
                      >
                        {active ? '重新核验' : '打开此版本'}
                      </Button>
                    )}
                {active && (
                  <Button
                    className="min-h-9"
                    onClick={() => {
                      current.current?.abort()
                      setPreview(undefined)
                    }}
                    size="sm"
                    variant="outline"
                  >
                    关闭预览
                  </Button>
                )}
              </div>
              {active?.error && <Alert role="alert" tone="warn">{active.error}</Alert>}
              {active?.document && (
                <div className="min-w-0 border-t border-border/60 pt-3">
                  <MaterialContent content={active.document.content} markdown={active.document.contentType.startsWith('text/markdown')} raw={!!active.raw} />
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

export function TaskMaterials({ title, refs }: { refs?: WorkspaceMaterial[], title: string }) {
  const identity = useKeyBase()
  if (!refs?.length) return null
  return <MaterialList key={JSON.stringify([identity, refs])} refs={refs} title={title} />
}
