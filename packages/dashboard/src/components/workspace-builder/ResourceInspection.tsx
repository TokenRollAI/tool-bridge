import {
  pairingOrigin, parseResourceUri, isSensitiveWorkspaceText as sensitive, type WorkspaceMaterial, type WorkspaceToolInfo,
} from '@tool-bridge/sdk/client'
import { Alert, Spinner } from '@tokenroll/juice/primitives'
import { useEffect, useRef, useState } from 'react'
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { CopyButton } from '@/components/CopyButton'
import { ApiError, withClient } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { physicalPath, requiredKeys } from './resources'
import { ToolArguments } from './ToolArguments'
import { verifySource } from './manifest'

type Source = WorkspaceToolInfo | WorkspaceMaterial
const codeClass = 'max-h-52 min-w-0 overflow-y-auto rounded-md bg-muted/50 p-3 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]'

function Terminal({ source }: { source: Source }) {
  const { uri, sourceId } = source
  // Only simple, canonical URI segments may enter a command. Never interpolate
  // JSON arguments, a version, response content or any gateway-selected path.
  if (!/^(tool|context):\/\/[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)+$/.test(uri)) {
    return <p>地址含特殊字符，未生成终端命令。请在本机安全传入完整 URI。</p>
  }
  const tool = 'command' in source
  const commands = tool
    ? ['tb workspace pin ' + uri + ' --expect ' + sourceId,
        'tb workspace call ' + uri + ' --expect ' + sourceId + ' --args-file args.json']
    : ['tb workspace material ' + uri + ' --json', 'tb workspace open reference.json']
  return (
    <section className="space-y-2 border-t border-border pt-3 text-xs leading-5 text-muted-foreground">
      <h3 className="text-sm font-medium text-foreground">在本机复核</h3>
      <p>
        {tool
          ? '应用清单后先预览，核对来源并按终端提示用 --approve 批准。将参数写入 args.json 后再调用。'
          : '应用清单后可查询当前版本。要打开此处核对的版本，请将复制的引用保存为 reference.json。'}
      </p>
      {commands.map(command => (
        <div className="flex min-w-0 items-center justify-between gap-2 text-foreground" key={command}>
          <code className="min-w-0 [overflow-wrap:anywhere]">{command}</code>
          <CopyButton className="size-9 shrink-0" label={'复制 ' + command} value={command} />
        </div>
      ))}
    </section>
  )
}

function ReadOnlyTrial({ source, onStale }: { onStale: () => void, source: Source }) {
  const conn = useConn()
  const [input, setInput] = useState('{}')
  const [result, setResult] = useState<string>()
  const [issue, setIssue] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const tool = 'command' in source
  async function run() {
    if (pending.current) return
    setIssue('')
    setResult(undefined)
    let args: Record<string, unknown>
    try {
      args = JSON.parse(input)
      if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => k.startsWith('~'))) throw new Error()
      if (tool) {
        const missing = requiredKeys(source.inputSchema).filter(key => !Object.hasOwn(args, key))
        if (missing.length) {
          setIssue('请填写必填参数 ' + missing.join('、'))
          return
        }
      }
      if (sensitive(JSON.stringify(args), conn.sk)) {
        setIssue('参数可能含凭据，请移除后再试。')
        return
      }
    } catch {
      setIssue('请输入 JSON 对象，不能包含以 ~ 开头的控制字段。')
      return
    }
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    setBusy(true)
    try {
      const { uri, path, sourceId } = source
      const content = await withClient(conn, async client => tool
        ? (await client.workspace.callTool({ uri, path, sourceId, arguments: args }, { signal })).content
        : (await client.workspace.open(source, { signal })).content)
      if (signal.aborted) return
      const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2)
      if (sensitive(text, conn.sk)) setIssue('结果可能含凭据，已隐藏。')
      else setResult(text)
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof ApiError && error.status === 400 && tool) setIssue('参数不符合命令要求，请对照输入格式修改。')
      else if (error instanceof ApiError && [401, 403, 404, 409].includes(error.status)) onStale()
      else setIssue(tool ? '未取得有效结果，调用可能已执行。请先核对再决定是否重试。' : '无法读取此版本，请重新核对来源。')
    } finally {
      if (!signal.aborted) {
        pending.current = null
        setBusy(false)
      }
    }
  }
  return (
    <section className="min-w-0 space-y-2 border-t border-border pt-3">
      {tool && (
        <ToolArguments
          input={input}
          onChange={(value) => {
            pending.current?.abort()
            pending.current = null
            setBusy(false)
            setInput(value)
            setIssue('')
            setResult(undefined)
          }}
          schema={source.inputSchema}
        />
      )}
      <Button className="h-10 rounded-lg" disabled={busy} onClick={() => void run()} variant="signal">
        {busy && <Spinner size="xs" />}
        {tool ? '执行只读查询' : '读取此版本'}
      </Button>
      {issue && <Alert role="alert" tone="warn">{issue}</Alert>}
      {result !== undefined && (
        <div aria-live="polite" className="space-y-1">
          <h3 className="font-medium">{tool ? '查询结果' : '正文'}</h3>
          <pre className={codeClass}>{result || '内容为空'}</pre>
        </div>
      )}
    </section>
  )
}

function Inspection({ source, onStale }: { onStale: () => void, source: Source }) {
  const conn = useConn()
  const origin = pairingOrigin(conn.baseUrl)
  const { uri, path, sourceId } = source
  const tool = 'command' in source
  const reference = tool ? { uri, path, sourceId } : source
  return (
    <>
      <section className="min-w-0 space-y-2">
        <h3 className="font-medium">{tool ? (source.provider === 'http' ? 'HTTP GET · 只读' : '设备命令 · 只读') : 'Context 条目'}</h3>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs leading-5 [&_dd]:font-mono [&_dt]:text-muted-foreground">
          <dt>网关</dt>
          <dd>{origin && !sensitive(origin, conn.sk) ? origin : '当前网关'}</dd>
          <dt>物理节点</dt>
          <dd>{path}</dd>
          <dt>{tool ? '命令' : '版本'}</dt>
          <dd>{tool ? source.command : source.version}</dd>
          <dt>来源指纹</dt>
          <dd>{sourceId}</dd>
        </dl>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <CopyButton className="size-9 shrink-0" label="复制精确引用" value={JSON.stringify(reference, null, 2)} variant="outline" />
          <span>复制精确引用交给 worker。接收方须在同一网关独立获准。</span>
        </div>
        {tool && <p className="text-xs text-muted-foreground">指纹核对挂载和命令契约，无法确认上游实际登录账号。</p>}
      </section>
      <ReadOnlyTrial onStale={onStale} source={source} />
      <Terminal source={source} />
    </>
  )
}

export function ResourceInspection({ uri }: { uri: string }) {
  const conn = useConn()
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState<Source>()
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const ref = parseResourceUri(uri)
  if (!ref?.selector || (ref.kind !== 'context' && ref.kind !== 'tool')
    || (ref.kind === 'tool' && ref.selector.includes('/'))) return null
  const { kind, name, selector } = ref

  async function inspect() {
    pending.current?.abort()
    setSource(undefined)
    setError('')
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    if (!pairingOrigin(conn.baseUrl)) {
      setError('请连接 HTTPS 网关根地址。本机回环地址可使用 HTTP。')
      return
    }
    try {
      const hit = await verifySource(conn, uri, signal)
      if (signal.aborted) return
      const { path } = hit
      if (hit.kind !== kind || hit.project || hit.name !== name || hit.selector !== selector
        || !path || !physicalPath(path, name, conn.sk)) throw new Error()
      const result = await withClient<Source>(conn, client => kind === 'tool'
        ? client.workspace.resolveTool({ uri, path }, { signal })
        : client.workspace.material({ uri, path }, { signal }))
      if (sensitive(JSON.stringify(result), conn.sk)) throw new Error()
      if (!signal.aborted) setSource(result)
    } catch {
      if (!signal.aborted) setError('无法核对唯一来源。请检查权限、网关版本和资源是否支持只读访问。')
    }
  }

  return (
    <Sheet
      onOpenChange={(next) => {
        setOpen(next)
        if (next) void inspect()
        else {
          pending.current?.abort()
          setSource(undefined)
          setError('')
        }
      }}
      open={open}
      side="right"
    >
      <SheetTrigger asChild>
        <Button aria-label={'查看来源 ' + uri} className="h-9 shrink-0 rounded-md text-xs" size="sm" variant="outline">查看来源</Button>
      </SheetTrigger>
      {open && (
        <SheetContent className="bg-panel">
          <SheetHeader>
            <SheetTitle>{kind === 'tool' ? '核对工具命令' : '核对条目版本'}</SheetTitle>
            <SheetDescription className="[overflow-wrap:anywhere]">{uri}</SheetDescription>
          </SheetHeader>
          <SheetBody className="min-w-0 grid-cols-1 content-start gap-4 text-sm leading-6 [overflow-wrap:anywhere]">
            <p className="text-xs text-muted-foreground">使用当前网页身份。只读试用不会修改本机绑定，关闭后清除结果。</p>
            {error
              ? (
                  <div className="space-y-2">
                    <Alert role="alert" tone="warn">{error}</Alert>
                    <Button className="h-9" onClick={() => void inspect()} variant="outline">重新核对</Button>
                  </div>
                )
              : source
                ? (
                    <Inspection
                      onStale={() => {
                        setSource(undefined)
                        setError('来源、版本或访问权限已变化，请重新核对。')
                      }}
                      source={source}
                    />
                  )
                : <p role="status">正在核对来源…</p>}
          </SheetBody>
        </SheetContent>
      )}
    </Sheet>
  )
}
