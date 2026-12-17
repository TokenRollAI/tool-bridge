import { Check, ChevronDown, Copy, Download, FileCode2, FolderPlus, X } from 'lucide-react'
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import type { Draft } from '@/components/workspace-builder/manifest'
import { ResourceInspection } from '@/components/workspace-builder/ResourceInspection'
import { limit, validWorkspace } from '@/components/workspace-builder/resources'
import { ManifestImport } from '@/components/workspace-builder/ManifestImport'
import { ResourcePicker } from '@/components/workspace-builder/ResourcePicker'
import { MaterialLinks } from '@/components/workspace-builder/MaterialLinks'
import { CopyButton } from '@/components/CopyButton'
import { PageHeader } from '@/components/PageHeader'
import { useConn } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { Surface } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useKeyBase } from '@/lib/queries'

function Command({ command }: { command: string }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 text-foreground">
      <code className="min-w-0 text-xs [overflow-wrap:anywhere]">{command}</code>
      <CopyButton className="size-9 shrink-0" label={'复制 ' + command} value={command} />
    </div>
  )
}

function ExportActions({ source }: { source: string }) {
  const [status, setStatus] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(source)
      setStatus('已复制')
    } catch {
      setStatus('复制失败，请下载文件或手动复制预览。')
    }
  }

  function download() {
    try {
      const url = URL.createObjectURL(new Blob([source], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = '.tbconfig'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setStatus('下载')
    } catch {
      setStatus('下载失败，请复制清单。')
    }
  }

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button className="h-10 flex-1 rounded-lg" disabled={!source} onClick={() => void copy()} variant="outline">
          {status === '已复制' ? <Check /> : <Copy />}
          {status === '已复制' ? status : '复制清单'}
        </Button>
        <Button className="h-10 flex-1 rounded-lg" disabled={!source} onClick={download} variant="signal">
          <Download />
          下载 .tbconfig
        </Button>
      </div>
      {status === '下载'
        ? (
            <p className="border-l-2 border-signal pl-2 text-xs leading-5" role="status">
              下载后请核对文件名。如果浏览器保存为
              {' '}
              <code>tbconfig.json</code>
              ，请改名为
              {' '}
              <code>.tbconfig</code>
              ，保留开头的点。
            </p>
          )
        : status && status !== '已复制' && <p className="text-xs text-destructive" role="alert">{status}</p>}
    </>
  )
}

function Builder({ draftKey }: { draftKey: readonly unknown[] }) {
  const { sk } = useConn()
  const [starter, setStarter] = useState(false)
  const cache = useQueryClient()
  // Keep this memory-only query observed while editing. The five minutes
  // start on navigation away, and SessionProvider clears it on login changes.
  const { data: draft } = useQuery<Draft>({ queryKey: draftKey, queryFn: skipToken, gcTime: 5 * 60_000 })
  const [name, setName] = useState(draft?.workspace ?? 'team')
  const [resources, setResources] = useState<string[]>(draft?.resources ?? [])
  const [reset, setReset] = useState(0)
  const [preview, setPreview] = useState(false)
  const valid = validWorkspace(name, sk)
  const source = valid ? JSON.stringify({ version: 1, workspace: name, resources }, null, 2) + '\n' : ''

  useEffect(() => {
    cache.setQueryData<Draft>(draftKey, { workspace: valid && resources.length ? name : 'team', resources })
  }, [cache, draftKey, valid, name, resources])

  function clear() {
    setName('team')
    setResources([])
    setPreview(false)
    setReset(current => current + 1)
  }

  function toggle(uri: string) {
    setResources(current => resources.includes(uri)
      ? current.filter(value => value !== uri)
      : !current.includes(uri) && current.length < limit ? [...current, uri] : current)
  }

  return (
    <div className="workspace-page space-y-4">
      <PageHeader
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <MaterialLinks />
            <Button aria-expanded={starter} className="h-10 rounded-lg" onClick={() => setStarter(!starter)} variant="outline">
              <FolderPlus />
              启动管理者
              <ChevronDown className={starter ? 'rotate-180' : ''} />
            </Button>
          </div>
        )}
        description="选择资源生成清单。指定工具命令或 Context 条目后，可在清单中核对来源并只读试用。网页不会修改本机绑定或授予权限。"
        title="工作空间"
      />
      {starter && (
        <section className="max-w-2xl space-y-1 border-l-2 border-signal pl-3 text-sm leading-6 text-muted-foreground">
          <p>在终端创建管理者模板。请选择尚不存在的目录，同名工作空间会共用本机活动记录。</p>
          {valid ? <Command command={'tb workspace init manager --name ' + name} /> : <p>请先修正工作空间名称。</p>}
          <p>进入 manager 目录，启动常用的 Agent，请它按 AGENTS.md 做一次离线演练。已有仓库只需保存下方清单。</p>
        </section>
      )}
      <Surface className="grid min-w-0 overflow-hidden rounded-xl border border-border shadow-none lg:grid-cols-[minmax(0,1.2fr)_minmax(22rem,1fr)]">
        <ResourcePicker reset={reset} selected={resources} toggle={toggle} />
        <section aria-label="工作空间清单" className="min-w-0 space-y-3 border-t border-border p-4 lg:border-t-0 lg:border-l">
          <div className="flex items-center gap-2">
            <FileCode2 className="size-4 text-signal" />
            <h2 className="font-mono text-sm font-semibold">.tbconfig</h2>
            <span aria-live="polite" className="text-xs text-muted-foreground tabular-nums">{`${resources.length} / ${limit}`}</span>
            <Button
              aria-pressed={preview}
              className="ml-auto h-9 rounded-md text-xs"
              disabled={!valid && !preview}
              onClick={() => setPreview(!preview)}
              size="sm"
              variant="ghost"
            >
              {preview ? '返回清单' : '预览 JSON'}
            </Button>
          </div>
          <div className="flex items-center gap-3">
            <Label className="shrink-0 text-xs text-muted-foreground" htmlFor="workspace-name">工作空间名称</Label>
            <Input
              aria-invalid={!valid}
              autoComplete="off"
              className="h-10 min-w-0 flex-1 rounded-lg font-mono"
              id="workspace-name"
              maxLength={63}
              onChange={event => setName(event.target.value)}
              spellCheck={false}
              value={name}
            />
          </div>
          {!valid && <p className="text-xs text-destructive" role="alert">请输入公开名称，限 1–63 位小写字母、数字、点、下划线或短横线，以字母或数字开头。</p>}
          <ManifestImport
            key={reset}
            merge={(next) => {
              setResources(next.resources)
              setName(next.workspace)
              setPreview(false)
            }}
            name={name}
            selected={resources}
          />
          {preview && valid
            ? <pre className="max-h-64 overflow-y-auto font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">{source}</pre>
            : resources.length === 0
              ? <p className="border-y border-border py-4 text-sm text-muted-foreground">点选资源加入清单，再点一次即可移除。</p>
              : (
                  <ul aria-label="已选资源" className="max-h-60 divide-y divide-border/60 overflow-y-auto border-y border-border">
                    {resources.map(uri => (
                      <li className="flex items-center justify-between gap-2 py-0.5" key={uri}>
                        <code className="min-w-0 flex-1 text-xs [overflow-wrap:anywhere]">{uri}</code>
                        <ResourceInspection uri={uri} />
                        <Button aria-label={'移除 ' + uri} className="size-9 shrink-0 text-muted-foreground" onClick={() => toggle(uri)} size="icon-sm" variant="ghost"><X /></Button>
                      </li>
                    ))}
                  </ul>
                )}
          {resources.length === limit && <p className="text-xs text-signal" role="status">已达 24 项上限，请先移除一项。</p>}
          {resources.length > 0 && (
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>离开页面后暂存 5 分钟，刷新即清除。</span>
              <Button className="h-9 shrink-0 rounded-md text-xs" onClick={clear} size="sm" variant="ghost">清空草稿</Button>
            </div>
          )}
          <ExportActions key={source} source={resources.length ? source : ''} />
          <p className="text-xs leading-5 text-muted-foreground">只分享可公开的名称和地址，请检查其中是否含有密钥。应用时会复核终端账号的权限。设备项目只读。</p>
          <div className="space-y-1 border-t border-border pt-3 text-xs leading-5 text-muted-foreground">
            <h3 className="text-sm font-medium text-foreground">在本机应用</h3>
            <p>把 .tbconfig 放到项目根目录，在该目录或子目录打开终端，先预览要绑定的资源。</p>
            <Command command="tb workspace plan" />
            <p>
              确认目录、网关和资源都正确，再复制终端给出的完整
              <code>tb workspace apply</code>
              {' '}
              命令。未登录时先运行
              <code>tb login</code>
              ，再预览一次。
            </p>
          </div>
        </section>
      </Surface>
    </div>
  )
}

export function WorkspaceBuilderPage() {
  const draftKey = [...useKeyBase(), 'workspace-draft']
  return <Builder draftKey={draftKey} key={JSON.stringify(draftKey)} />
}
