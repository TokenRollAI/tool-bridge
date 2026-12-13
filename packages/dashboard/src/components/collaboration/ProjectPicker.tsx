import { type DiscoverResult, formatResourceUri, type ResourceHit } from '@tool-bridge/sdk/client'
import { Alert, Spinner } from '@tokenroll/juice/primitives'
import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'
import { ApiError, withClient } from '@/lib/api'
import { useConn } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

// A context name alone is ambiguous. Only a complete, matching physical
// device path can be bound. A context sub-entry is never the whole project.
function onlineProject(hit: ResourceHit) {
  if (hit.kind !== 'context' || !hit.project || hit.presence !== 'online' || hit.selector || !hit.path) return
  const match = /^device\/([a-z0-9_][a-z0-9._-]*)\/projects\/([a-z0-9][a-z0-9._-]{0,62})$/.exec(hit.path)
  if (!match || match[1] !== hit.deviceId || match[2] !== hit.name || !hit.deviceId) return
  const uri = formatResourceUri('device', hit.deviceId, 'projects/' + hit.name)
  return uri.length <= 512 ? uri : undefined
}

function projectSearchError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'permission_denied') return '当前连接无权发现项目，请核对网关的读取权限。'
    if (error.code === 'invalid_argument') return '请填写项目名、设备名或完整项目地址。'
  }
  return '无法查找项目，请检查网关连接后重试。'
}

export function ProjectPicker({ disabled, previous, selected, select }: {
  disabled: boolean
  previous?: string
  select: (uri: string) => void
  selected: string
}) {
  const conn = useConn()
  const [filter, setFilter] = useState(previous ?? '')
  const [request, setRequest] = useState<{ query: string } | null>({ query: filter })
  const [result, setResult] = useState<DiscoverResult>()
  const [error, setError] = useState('')

  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const { signal } = controller
    const input = { project: true, kind: 'context' as const, limit: 40, ...(request.query && { query: request.query }) }
    void withClient(conn, client => client.discover(input, { signal }))
      .then((data) => { if (!signal.aborted) setResult(data) })
      .catch((cause) => { if (!signal.aborted) setError(projectSearchError(cause)) })
    return () => controller.abort()
  }, [conn, request])

  function reset(next: { query: string } | null) {
    select('')
    setError('')
    setResult(undefined)
    setRequest(next)
  }

  const choices = [...new Set(result?.items.map(onlineProject).filter(uri => uri !== undefined))]
  const repeated = new Set(choices.map(uri => uri.split('/').at(-1))).size < choices.length
  return (
    <div className="min-w-0 space-y-2 text-xs leading-5 text-muted-foreground">
      <p>发送、领取和提交报告时核验设备可见的文本。访问项目仍需设备单独授权。</p>
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (!disabled) reset({ query: filter.trim() })
        }}
      >
        <Input
          aria-label="项目名称或设备地址"
          autoComplete="off"
          disabled={disabled}
          maxLength={512}
          onChange={(event) => {
            setFilter(event.target.value)
            reset(null)
          }}
          placeholder="项目名、设备名或完整地址"
          spellCheck={false}
          value={filter}
        />
        <Button className="min-h-9 shrink-0" disabled={disabled} size="sm" type="submit" variant="outline">查找项目</Button>
      </form>
      {error && <Alert role="alert" tone="danger">{error}</Alert>}
      {request && !error && !result && (
        <p className="flex items-center gap-2" role="status">
          <Spinner size="xs" />
          正在查找在线项目…
        </p>
      )}
      {result?.partial && <Alert role="status" tone="warn">结果不完整，可能还有同名项目。请核对设备地址或缩小查找范围。</Alert>}
      {result && !choices.length && <p role="status">没有可选的在线项目。请检查设备连接、共享范围和项目名称后再查找。</p>}
      {repeated && <p>有同名项目，请按设备地址选择。</p>}
      {choices.length > 0 && (
        <ul aria-label="在线项目" className="max-h-44 space-y-1 overflow-y-auto p-0.5">
          {choices.map(uri => (
            <li key={uri}>
              <Button
                aria-label={uri}
                aria-pressed={selected === uri}
                className="h-auto min-h-10 w-full justify-start py-2 text-left whitespace-normal"
                disabled={disabled}
                onClick={() => select(uri)}
                size="sm"
                type="button"
                variant={selected === uri ? 'secondary' : 'outline'}
              >
                <code className="min-w-0 text-xs [overflow-wrap:anywhere]">{uri}</code>
                {selected === uri && <Check aria-hidden className="ml-auto shrink-0" />}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
