import { parseTaskMaterials, type WorkspaceMaterial } from '@tool-bridge/sdk/client'
import { useId, useState } from 'react'
import { lookupError, useMaterialLookup } from '@/components/workspace-builder/materialLookup'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'

const pendingRead = '请读取版本后再提交，或取消添加。'
const invalid = '未添加。请粘贴具体条目 URI、完整引用对象或数组，检查重复项、敏感字段和数量。'

export type MaterialDraft = { error?: string, refs?: WorkspaceMaterial[] }

export function MaterialField({ label, draft, change, disabled }: {
  change: (value: MaterialDraft) => void
  disabled: boolean
  draft: MaterialDraft
  label: string
}) {
  const { loading, read, cancel, checked, sensitive } = useMaterialLookup()
  const id = useId()
  const [adding, setAdding] = useState(false)
  const [uri, setUri] = useState('')
  const refs = draft.refs ?? []

  function finishAdding(next = draft.refs) {
    setUri('')
    change({ refs: next })
    setAdding(false)
  }

  function append(incoming: WorkspaceMaterial[]) {
    try {
      if (!incoming.length) throw new Error()
      finishAdding(parseTaskMaterials([...refs, ...incoming]))
    } catch {
      change({ refs: draft.refs, error: invalid })
    }
  }

  // Only keep public URI text. Parse pasted JSON immediately and never retain invalid input.
  function edit(text: string) {
    const raw = text.trim()
    if (!raw) {
      setUri('')
      change({ refs: draft.refs })
      return
    }
    try {
      if (sensitive(raw)) throw new Error()
      if (raw.startsWith('context://') || 'context://'.startsWith(raw)) {
        if (raw.length > 512 || /[?#\\\s]/.test(raw) || sensitive(decodeURIComponent(raw))) throw new Error()
        setUri(raw)
        change({ refs: draft.refs, error: pendingRead })
        return
      }
      setUri('')
      const value: unknown = JSON.parse(raw)
      append((Array.isArray(value) ? value : [value]).map(checked))
    } catch {
      setUri('')
      change({ refs: draft.refs, error: invalid })
    }
  }

  function resolve() {
    change({ refs: draft.refs, error: pendingRead })
    void read(uri, ref => append([ref]), () => change({ refs: draft.refs, error: lookupError }))
  }

  return (
    <div className="min-w-0 space-y-2">
      {!!refs.length && (
        <ul aria-label={label} className="divide-y divide-border/60">
          {refs.map((ref, index) => (
            <li className="flex min-w-0 items-center gap-2 py-1.5" key={ref.sourceId}>
              <div className="min-w-0 flex-1 text-xs [overflow-wrap:anywhere]">
                <code>{ref.uri}</code>
                <p className="text-muted-foreground">{`${ref.path} · 版本 ${ref.version}`}</p>
              </div>
              <Button
                aria-label={'移除 ' + ref.uri}
                className="min-h-9 shrink-0"
                disabled={disabled || loading}
                onClick={() => change({ ...draft, refs: refs.length > 1 ? refs.filter((_, i) => i !== index) : undefined })}
                size="sm"
                type="button"
                variant="ghost"
              >
                移除
              </Button>
            </li>
          ))}
        </ul>
      )}
      {adding
        ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={id}>{label + '引用'}</Label>
                <Button
                  className="min-h-9"
                  disabled={disabled && !draft.error}
                  onClick={() => {
                    cancel()
                    finishAdding()
                  }}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  取消添加
                </Button>
              </div>
              <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]" id={id + '-hint'}>
                粘贴 Context 条目地址并读取版本，或复制
                {' '}
                <code>tb workspace material &lt;uri&gt; --json</code>
                {' '}
                的输出。最多 8 项，请勿粘贴正文或凭据。
              </p>
              <Textarea
                aria-describedby={id + '-hint'}
                aria-invalid={!!draft.error && draft.error !== pendingRead}
                autoCapitalize="none"
                autoComplete="off"
                disabled={disabled || loading}
                id={id}
                onChange={event => edit(event.target.value)}
                onPaste={(event) => {
                  event.preventDefault()
                  edit(event.clipboardData.getData('text/plain'))
                }}
                placeholder="context://notes/report.md 或 JSON 对象、数组"
                rows={2}
                spellCheck={false}
                value={uri}
              />
              {uri && (
                <Button className="min-h-10" disabled={disabled || loading} loading={loading} onClick={resolve} size="sm" type="button" variant="outline">
                  读取版本
                </Button>
              )}
              {draft.error && draft.error !== pendingRead && <p className="text-xs text-destructive" role="alert">{draft.error}</p>}
            </>
          )
        : refs.length < 8 && (
          <Button className="min-h-9" disabled={disabled} onClick={() => setAdding(true)} size="sm" type="button" variant="outline">
            {'添加' + label}
          </Button>
        )}
      {(adding || !!refs.length) && <p className="text-xs leading-5 text-muted-foreground">双方可见引用、节点路径和版本。打开正文仍需读取权限。</p>}
    </div>
  )
}
