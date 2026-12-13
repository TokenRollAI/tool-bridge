import {
  type DiscoverInput,
  type DiscoverResult,
  pairingOrigin,
  type ResourceHit,
  type ResourceKind,
} from '@tool-bridge/sdk/client'
import { Alert, InputGroup, InputGroupAddon, InputGroupInput, Spinner } from '@tokenroll/juice/primitives'
import { ArrowUpRight, ChevronDown, Search, SearchX, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Card, Surface } from '@/components/ui/card'
import { ApiError, withClient } from '@/lib/api'
import { useConn } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { encodeTreePath } from '@/lib/path'
import { PresenceBadge } from './PresenceBadge'
import { CopyButton } from './CopyButton'
import { EmptyState } from './EmptyState'

type Filter = ResourceKind | 'all' | 'project'
const labels: Record<Filter, string> = {
  all: '全部类型', project: '项目', tool: '工具', context: '上下文', device: '设备', agent: 'Agent', skill: '技能',
}

function discoveryError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 404) return '当前网关不支持资源发现'
    if (error.code === 'invalid_argument') return '请检查资源地址与所选类型'
    if (error.code === 'permission_denied') return '当前连接无权查找资源'
    if (error.code === 'rate_limited') return '查找过于频繁，请稍后重试'
  }
  return '暂时无法读取资源，请检查网关连接'
}

// Only offer a copyable command for a known physical project. A user-supplied
// selector may name a file, and a short URI may point to multiple projects.
function projectAddress(hit: ResourceHit) {
  if (hit.kind !== 'context' || !hit.project || !hit.path || hit.selector !== undefined || hit.uri !== 'context://' + hit.name) return
  const match = /^device\/([a-z0-9_][a-z0-9._-]*)\/projects\/([a-z0-9][a-z0-9._-]{0,62})$/.exec(hit.path)
  if (!match || match[1] !== hit.deviceId || match[2] !== hit.name) return
  const uri = `device://${match[1]}/projects/${match[2]}`
  return uri.length <= 512 ? uri : undefined
}

function CommandLine({ label, value }: { label: string, value: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <code className="min-w-0 text-xs leading-5 text-foreground [overflow-wrap:anywhere]">{value}</code>
      <CopyButton className="ml-auto size-9 shrink-0" label={label} value={value} />
    </div>
  )
}

function HostSetup() {
  const [open, setOpen] = useState(false)
  return (
    <div className="border-t border-border/60 pt-1">
      <Button
        aria-expanded={open}
        className="group min-h-9 px-1"
        onClick={() => setOpen(!open)}
        size="sm"
        type="button"
        variant="ghost"
      >
        首次配置 Codex / Pi
        <ChevronDown className="group-aria-expanded:rotate-180" />
      </Button>
      {open && (
        <>
          <p>在运行 Agent 的电脑上，按所用客户端选择一条命令。每个客户端只需配置一次。</p>
          <CommandLine label="复制 Codex 配置命令" value="codex mcp add tb_workspace -- tb workspace mcp" />
          <CommandLine label="复制 Pi 配置命令" value="pi mcp add tb_workspace --exposure direct -- tb workspace mcp" />
        </>
      )}
    </div>
  )
}

function ProjectActions({ origin, path, project }: { origin: string, path: string, project: string }) {
  const [mode, setMode] = useState<'bind' | 'open'>()
  const binding = mode === 'bind'
  return (
    <div aria-label={'项目操作 ' + project} className="col-span-full min-w-0 space-y-2" role="group">
      <div className="flex flex-wrap items-center gap-2">
        {(['bind', 'open'] as const).map(action => (
          <Button
            aria-expanded={mode === action}
            className="group min-h-9"
            key={action}
            onClick={() => setMode(mode === action ? undefined : action)}
            size="sm"
            type="button"
            variant={action === 'bind' ? 'outline' : 'ghost'}
          >
            {action === 'bind' ? '关联到当前工作区' : '另开 Pi'}
            <ChevronDown className="group-aria-expanded:rotate-180" />
          </Button>
        ))}
      </div>
      {mode && (
        <Surface className="min-w-0 space-y-1 rounded-[12px] px-3 py-2 text-xs leading-5 text-muted-foreground" variant="recessed">
          <p>
            {binding
              ? '供已有 Codex / Pi 使用。先用 tb login 登录此网关，再进入 Agent 的本地工作目录，在终端运行关联命令。'
              : '在终端运行此命令，单独打开一个 Pi 会话。'}
          </p>
          <CommandLine
            key={mode}
            label={(binding ? '复制关联命令 ' : '复制项目命令 ') + path}
            value={`tb ${binding ? 'workspace bind' : 'project open'} ${project} --base-url '${origin}'`}
          />
          <p>复制不会执行命令。访问项目仍需设备授权。</p>
          {binding && <HostSetup />}
        </Surface>
      )}
    </div>
  )
}

function ResourceRow({ hit, origin }: { hit: ResourceHit, origin: string | null }) {
  const project = projectAddress(hit)
  const path = hit.kind === 'agent' ? undefined : hit.path
  const safePath = path && path.split('/').every(part => part && part !== '.' && part !== '..' && !part.includes('\\'))
  return (
    <li className="grid min-w-0 gap-1.5 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2">
        <Badge variant="secondary">{labels[hit.project ? 'project' : hit.kind]}</Badge>
        <div className="flex min-w-0 items-center gap-1">
          <code className="min-w-0 text-[13px] font-medium [overflow-wrap:anywhere]">{hit.uri}</code>
          {!project && <CopyButton className="size-9 shrink-0" label={`复制地址 ${hit.uri}`} value={hit.uri} />}
        </div>
        {hit.presence && <PresenceBadge state={hit.presence} />}
      </div>
      {safePath && (
        <Button asChild className="order-last min-h-9 justify-self-start sm:order-none sm:col-start-2 sm:row-start-1" size="sm" variant="outline">
          <Link aria-label={`查看节点 ${path}`} to={`/nodes/${encodeTreePath(path)}?tab=invoke`}>
            查看节点
            <ArrowUpRight />
          </Link>
        </Button>
      )}
      {path && (
        <div className="col-start-1 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <code className="min-w-0 [overflow-wrap:anywhere]">{project ?? path}</code>
          {project && <CopyButton className="size-9 shrink-0" label={`复制项目地址 ${project}`} value={project} />}
        </div>
      )}
      {hit.kind === 'agent' && hit.keyId && (
        <div className="col-start-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="shrink-0">接收方 ID</span>
          <code className="min-w-0 [overflow-wrap:anywhere]">{hit.keyId}</code>
          <CopyButton className="size-9 shrink-0" label={`复制接收方 ID ${hit.keyId}`} value={hit.keyId} />
        </div>
      )}
      {hit.description && <p className="col-start-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">{hit.description}</p>}
      {project && path && origin && hit.presence === 'online' && (
        <ProjectActions origin={origin} path={path} project={project} />
      )}
    </li>
  )
}

function Results({ input, retry }: { input: DiscoverInput, retry: () => void }) {
  const conn = useConn()
  const [result, setResult] = useState<DiscoverResult>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void withClient(conn, client => client.discover(input, { signal }))
      .then((data) => { if (!signal.aborted) setResult(data) })
      .catch((cause) => { if (!signal.aborted) setError(discoveryError(cause)) })
    return () => controller.abort()
  }, [conn, input])

  if (error) {
    return (
      <EmptyState
        action={<Button onClick={retry} variant="outline">重试</Button>}
        icon={SearchX}
        title={error}
        tone="danger"
        variant="inline"
      />
    )
  }
  if (!result) {
    return (
      <p className="flex items-center gap-2 p-5 text-sm text-muted-foreground" role="status">
        <Spinner size="xs" />
        正在查找资源…
      </p>
    )
  }

  const origin = pairingOrigin(conn.baseUrl)
  const { items, state } = result
  const repeatedUri = new Set(items.map(item => item.uri)).size < items.length
  return (
    <>
      {result.partial && (
        <div className="border-b border-border/70 p-3">
          <Alert role="status" tone="warn">结果不完整，无法确认是否还有同名资源。请缩小范围或稍后重试。</Alert>
        </div>
      )}
      {(state === 'ambiguous' || repeatedUri) && (
        <div className="border-b border-border/70 p-3">
          <Alert role="status" tone="warn">多个资源匹配此名称。请核对设备、节点路径或接收方 ID 后再选择。</Alert>
        </div>
      )}
      {items.length === 0
        ? (
            <EmptyState icon={SearchX} title={result.partial ? '本次未返回可见资源' : '没有可见的匹配资源'} variant="inline">
              请核对名称、资源类型和当前网关。
            </EmptyState>
          )
        : (
            <>
              <div className="space-y-1 border-b border-border/70 bg-[var(--juice-w4)] px-4 py-2.5 text-xs leading-5 text-muted-foreground">
                <p aria-live="polite" className="tabular-nums">{`已显示 ${items.length} 个可见资源`}</p>
                {items.some(hit => hit.project) && <p>打开项目时会再次核对设备上的目录授权。离线设备请先重新连接。</p>}
                {items.some(hit => hit.selector) && <p>已定位所属节点，具体命令或条目是否存在仍需确认。</p>}
              </div>
              <ul aria-label="资源发现结果" className="divide-y divide-border/60">
                {items.map(hit => (
                  <ResourceRow hit={hit} key={JSON.stringify([hit.uri, hit.path, hit.keyId])} origin={origin} />
                ))}
              </ul>
            </>
          )}
    </>
  )
}

/** Resource names, recipient IDs and search results never enter the URL, history or query cache. */
export function ResourceSearch() {
  const [draft, setDraft] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [request, setRequest] = useState<{ id: number, input: DiscoverInput }>({ id: 0, input: { limit: 40 } })

  const search = (query = draft, scope = filter) => {
    const input: DiscoverInput = { limit: 40 }
    if (query.trim()) input.query = query.trim()
    if (scope === 'project') {
      input.kind = 'context'
      input.project = true
    } else if (scope !== 'all') input.kind = scope
    setRequest(previous => ({ id: previous.id + 1, input }))
  }
  return (
    <>
      <form
        className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_11rem_7rem]"
        onSubmit={(event) => {
          event.preventDefault()
          search()
        }}
      >
        <InputGroup className="col-span-full min-w-0 sm:col-span-1">
          <InputGroupAddon><Search className="size-4 text-muted-foreground" /></InputGroupAddon>
          <InputGroupInput
            aria-label="资源名称或地址"
            autoComplete="off"
            maxLength={512}
            onChange={event => setDraft(event.target.value)}
            placeholder="bridge、context://bridge 或 device://mac"
            spellCheck={false}
            value={draft}
          />
          {draft && (
            <InputGroupAddon className="pr-1">
              <Button
                aria-label="清空资源查询"
                className="size-9"
                onClick={() => {
                  setDraft('')
                  search('')
                }}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <X />
              </Button>
            </InputGroupAddon>
          )}
        </InputGroup>
        <Select
          onValueChange={(value) => {
            if (!Object.hasOwn(labels, value)) return
            setFilter(value as Filter)
            search(draft, value as Filter)
          }}
          value={filter}
        >
          <SelectTrigger aria-label="资源类型" className="h-10 w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(labels).map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button className="h-10 min-w-28" type="submit">
          <Search />
          查找
        </Button>
      </form>
      <Card className="mt-5 min-h-48 min-w-0 overflow-hidden rounded-[16px]" variant="slab">
        {draft.trim() === (request.input.query ?? '')
          ? <Results input={request.input} key={request.id} retry={() => search()} />
          : <EmptyState icon={Search} title="按回车或点击查找" variant="inline" />}
      </Card>
    </>
  )
}
