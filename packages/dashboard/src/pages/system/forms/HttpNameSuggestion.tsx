import { type NameSuggestion, type NameSuggestionInput, pairingOrigin, parseNameSuggestionInput } from '@tool-bridge/sdk/client'
import { Alert, Checkbox } from '@tokenroll/juice/primitives'
import { useEffect, useId, useRef, useState } from 'react'
import { ApiError, type Connection, withClient } from '@/lib/api'
import { CopyButton } from '@/components/CopyButton'
import { useSession } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { httpOperationNames, HttpToolsError } from './registryConfig'

interface Props {
  onAdopt: (value: string) => void
  path: string
  toolsJson: string
}

const fallback: Record<NonNullable<NameSuggestion['reason']>, string> = {
  unavailable: '模型暂不可用',
  invalid: '模型未返回有效名称',
  timeout: '模型请求超时',
  limited: '已达到模型使用限额',
  conflict: '模型建议的名称已被使用',
}

function Preview({ conn, path, toolsJson, onAdopt }: Props & { conn: Connection }) {
  const [operations, setOperations] = useState<string[]>([])
  const [local, setLocal] = useState<NameSuggestion>()
  const [model, setModel] = useState<NameSuggestion>()
  const [showModel, setShowModel] = useState(false)
  const [mount, setMount] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const id = useId()
  const suggestion = model ?? local
  useEffect(() => () => controller.current?.abort(), [])

  const suggest = async (external: boolean) => {
    if (controller.current || (external && (!local || !confirmed))) return
    setError('')
    setModel(undefined)
    setConfirmed(false)
    let input: NameSuggestionInput
    try {
      input = parseNameSuggestionInput(external
        ? { operations, deepseekPath: mount.trim(), allowExternal: true }
        : { operations: httpOperationNames(toolsJson) })
    } catch (cause) {
      if (cause instanceof HttpToolsError) {
        setError(`请检查 tools JSON。${cause.message}`)
        return
      }
      setError(external
        ? '请输入已有的内置 DeepSeek 节点路径，例如 models/deepseek。'
        : '请检查 tools JSON。支持 1–16 个操作名，每个 1–64 位。以英文字母开头，可含数字、点、下划线和连字符。')
      return
    }

    const current = new AbortController()
    controller.current = current
    setBusy(true)
    try {
      const result = await withClient(conn, client => client.suggestName(input, { signal: current.signal }))
      if (current.signal.aborted) return
      if (external) {
        setModel(result)
      } else {
        setOperations(input.operations)
        setLocal(result)
      }
    } catch (cause) {
      if (current.signal.aborted) return
      const denied = cause instanceof ApiError && cause.code === 'permission_denied'
      setError(!external
        ? '暂时无法获取规则建议，可直接填写路径。'
        : denied
          ? '当前连接缺少密钥管理或模型调用权限，已保留规则建议。'
          : '未能确认模型结果，已保留规则建议。请先核对用量再重试。')
    } finally {
      if (!current.signal.aborted) setBusy(false)
      controller.current = null
    }
  }

  return (
    <div className="grid min-w-0 gap-2 text-xs leading-5 text-muted-foreground">
      {!suggestion
        ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Button className="min-h-9" disabled={busy} loading={busy} onClick={() => void suggest(false)} size="sm" type="button" variant="outline">
                建议名称
              </Button>
              网关仅根据操作名生成建议，不调用模型。
            </div>
          )
        : (
            <>
              <div className="flex min-w-0 flex-wrap items-center gap-2" role="status">
                {suggestion.source === 'deepseek' ? 'DeepSeek 建议' : '规则建议'}
                <code className="font-medium text-foreground [overflow-wrap:anywhere]">{suggestion.name}</code>
                {path.trim()
                  ? (
                      <>
                        <CopyButton label="复制建议名称" value={suggestion.name} />
                        已填写的路径会保留。
                      </>
                    )
                  : <Button className="min-h-9" disabled={busy} onClick={() => onAdopt(suggestion.name)} size="sm" type="button" variant="secondary">采用名称</Button>}
              </div>
              {suggestion.reason && (
                <p role="status">
                  {fallback[suggestion.reason]}
                  ，已使用规则建议。
                </p>
              )}
              {pairingOrigin(conn.baseUrl) && (
                <Button
                  aria-expanded={showModel}
                  className="min-h-9 justify-self-start"
                  disabled={busy}
                  onClick={() => {
                    setShowModel(!showModel)
                    setConfirmed(false)
                  }}
                  size="sm"
                  type="button"
                  variant="link"
                >
                  {showModel ? '收起 DeepSeek 选项' : '使用 DeepSeek'}
                </Button>
              )}
              {showModel && (
                <div className="grid min-w-0 gap-2 border-l-2 border-border pl-3">
                  <Label htmlFor={id}>内置 DeepSeek 节点路径</Label>
                  <Input
                    autoComplete="off"
                    className="font-mono text-xs"
                    disabled={busy}
                    id={id}
                    maxLength={256}
                    onChange={(event) => {
                      setMount(event.target.value)
                      setConfirmed(false)
                      setModel(undefined)
                      setError('')
                    }}
                    placeholder="models/deepseek"
                    spellCheck={false}
                    value={mount}
                  />
                  <p>只发送以下操作名，请先确认其中没有敏感信息。</p>
                  <ul aria-label="将发送的操作名" className="flex flex-wrap gap-x-3 gap-y-1 text-foreground">
                    {operations.map(name => <li className="min-w-0 font-mono [overflow-wrap:anywhere]" key={name}>{name}</li>)}
                  </ul>
                  <Checkbox
                    checked={confirmed}
                    disabled={busy || !mount.trim()}
                    label="同意本次发送给 DeepSeek，可能产生模型费用。"
                    onChange={setConfirmed}
                  />
                  <Button
                    className="min-h-9 justify-self-start"
                    disabled={busy || !confirmed || !mount.trim()}
                    loading={busy}
                    onClick={() => void suggest(true)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    确认发送并建议名称
                  </Button>
                </div>
              )}
            </>
          )}
      {error && <Alert role="alert" tone="warn">{error}</Alert>}
    </div>
  )
}

export function HttpNameSuggestion(props: Props) {
  const { conn, revision } = useSession()
  return conn && <Preview {...props} conn={conn} key={revision} />
}
