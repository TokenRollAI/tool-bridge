import { type AgentSession, sessionProofOf, type TaskReviewResult } from '@tool-bridge/sdk/client'
import { ArrowUp, FileText, Folder, FolderOpen } from 'lucide-react'
import { Alert, Spinner } from '@tokenroll/juice/primitives'
import { useEffect, useState } from 'react'
import { ApiError, withClient } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { Surface } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { ReviewText } from './ReviewText'

// Keep locations and server-provided offsets, never prior responses. Returning
// to a page always rechecks the task, session and revision through the gateway.
type Directory = { action: 'list', offsets: number[], parent?: Directory, path?: string }
type Page = Directory | { action: 'grep', directory: Directory, offsets: number[], pattern: string }
type View = Page | { action: 'read', from?: Page, line?: number, path: string }
type Result = Exclude<TaskReviewResult, { action: 'check' }>
const changed = '项目版本或任务状态已变化。请刷新状态并核对委托版本。'
const itemClass = 'h-auto min-h-9 w-full justify-start py-2 text-left whitespace-normal'
const folder = (path?: string, parent?: Directory): Directory => ({ action: 'list', offsets: [0], path: path || undefined, parent })
const parentPath = (path: string) => path.split('/').slice(0, -1).join('/')

function destination(input: string): View | undefined {
  const text = input.replace(/^\.\//, '')
  const directory = text.endsWith('/')
  const line = /:([1-9]\d*)$/.exec(text)
  const path = directory ? text.slice(0, -1) : text.slice(0, line?.index)
  if (!path.trim() || path.length > 4096 || /[\\:]|\p{Cc}/u.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) return
  if (directory) return folder(path)
  if (line && !Number.isSafeInteger(Number(line[1]))) return
  return { action: 'read', path, line: line ? Number(line[1]) : undefined }
}

function reviewInput(view: View) {
  if (view.action === 'read') return { action: view.action, path: view.path }
  const offset = view.offsets.at(-1)!
  if (view.action === 'list') return { action: view.action, path: view.path, offset, limit: 80 }
  return { action: view.action, path: view.directory.path, offset, limit: 40, pattern: view.pattern, ignoreCase: true, literal: true }
}

function PageControls({ page, nextOffset, show }: { nextOffset?: number, page: Page, show: (view: View) => void }) {
  const { offsets } = page
  const next = nextOffset !== undefined && nextOffset > offsets.at(-1)!
  if (offsets.length === 1 && !next) return null
  return (
    <div className="flex items-center justify-between gap-1">
      <Button className="min-h-9" disabled={offsets.length === 1} onClick={() => show({ ...page, offsets: offsets.slice(0, -1) })} size="sm" variant="ghost">上一页</Button>
      <span className="text-xs text-muted-foreground tabular-nums" role="status">{`第 ${offsets.length} 页`}</span>
      <Button className="min-h-9" disabled={!next} onClick={() => next && show({ ...page, offsets: [...offsets, nextOffset] })} size="sm" variant="ghost">下一页</Button>
    </div>
  )
}

// Only the current response lives in this mounted view. No file, keyword or
// proof enters the browser URL, TanStack Query, storage or command history.
export function ReviewFiles({ id, revision, session }: { id: string, revision: string, session: AgentSession }) {
  const conn = useConn()
  const [view, setView] = useState<View>()
  const [keyword, setKeyword] = useState('')
  const [jump, setJump] = useState<string>()
  const [result, setResult] = useState<Result>()
  const [error, setError] = useState('')

  function show(next?: View) {
    setResult(undefined)
    setError('')
    setView(next)
    setJump(undefined)
    if (!next) setKeyword('')
    if (next?.action === 'grep') setKeyword(next.pattern)
  }

  useEffect(() => {
    if (!view) return
    const controller = new AbortController()
    const { signal } = controller
    void withClient(conn, client => client.tasks.review({
      ...reviewInput(view), id, session: sessionProofOf(session),
    }, { signal })).then((data) => {
      if (signal.aborted) return
      if (data.revision !== revision) setError(changed)
      else setResult(data)
    }).catch((cause) => {
      if (signal.aborted) return
      if (cause instanceof ApiError && cause.code === 'conflict') setError(changed)
      else if (cause instanceof ApiError && (cause.code === 'invalid_argument' || cause.status === 501
        || (cause.code === 'unavailable' && cause.message.includes('pagination')))) {
        setError('请核对相对路径和搜索词，并确认网关与设备都支持分页评审。')
      } else setError('读取失败，请刷新任务状态并检查设备连接与目录授权。')
    })
    return () => controller.abort()
  }, [conn, id, view, revision, session])

  if (!view) {
    return (
      <Button onClick={() => show(folder())} variant="outline">
        <FolderOpen />
        查看项目文件
      </Button>
    )
  }

  const directory = view.action === 'list' ? view : view.action === 'grep' ? view.directory : folder(parentPath(view.path))
  const back = view.action === 'read'
    ? view.from ?? directory
    : view.action === 'grep'
      ? directory
      : view.path ? view.parent ?? folder(parentPath(view.path)) : undefined
  const target = jump === undefined ? undefined : destination(jump)
  const path = view.action === 'grep' ? (directory.path ?? '项目根目录') + ' · 搜索「' + view.pattern + '」' : view.path ?? '项目根目录'
  return (
    <Surface className="min-w-0 space-y-2 rounded-[12px] p-3 [overflow-wrap:anywhere]" variant="recessed">
      <div className="flex flex-wrap items-center gap-x-1">
        <h3 className="mr-auto font-medium">项目文件 · 只读</h3>
        <Button className="min-h-9" onClick={() => setJump(jump === undefined ? '' : undefined)} size="sm" variant="ghost">{jump === undefined ? '路径直达' : '返回搜索'}</Button>
        <Button className="min-h-9" onClick={() => show()} size="sm" variant="ghost">收起文件</Button>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (jump !== undefined) {
            if (target) show(target)
          } else if (keyword.trim()) {
            show({ action: 'grep', pattern: keyword.trim(), directory, offsets: [0] })
          }
        }}
      >
        {jump !== undefined
          ? (
              <Input aria-label="项目相对路径" autoComplete="off" maxLength={4106} onChange={e => setJump(e.target.value)} placeholder="src/ 或 src/main.ts:42" spellCheck={false} value={jump} />
            )
          : (
              <Input aria-label="项目关键词" autoComplete="off" maxLength={2048} onChange={e => setKeyword(e.target.value)} placeholder={directory.path ? '搜索当前目录及子目录' : '在项目中搜索文字'} value={keyword} />
            )}
        <Button className="min-h-9 shrink-0" disabled={jump !== undefined ? !target : !keyword.trim()} size="sm" type="submit" variant="outline">
          {jump !== undefined ? '前往' : '搜索'}
        </Button>
      </form>
      {jump !== undefined && <p className="text-xs text-muted-foreground">从项目根目录填写相对路径。目录以 / 结尾，文件可加 :行号。</p>}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        {back && (
          <Button className="min-h-9" onClick={() => show(back)} size="sm" variant="ghost">
            <ArrowUp />
            {back.action === 'grep' ? '返回搜索结果' : back.path ? '上一级' : '根目录'}
          </Button>
        )}
        {back && (back.action === 'grep' || back.path) && <Button className="min-h-9" onClick={() => show(folder())} size="sm" variant="ghost">根目录</Button>}
        <code className="min-w-0">{path}</code>
      </div>
      {!result && !error && <Spinner size="xs" />}
      {error && <Alert role="alert" tone="warn">{error}</Alert>}
      {result?.action === 'read' && view.action === 'read' && <ReviewText content={result.content} line={view.line} />}
      {result?.action === 'list' && view.action === 'list' && (
        <ul aria-label="项目目录" className="max-h-64 overflow-y-auto">
          {!result.entries.length && <li className="text-xs text-muted-foreground">目录为空</li>}
          {result.entries.map(({ kind, name }) => {
            const entry = view.path ? view.path + '/' + name : name
            const isFolder = kind === 'directory'
            return (
              <li key={name}>
                <Button
                  aria-label={(isFolder ? '打开目录 ' : '读取文件 ') + name}
                  className={itemClass}
                  onClick={() => show(isFolder ? folder(entry, view) : { action: 'read', path: entry, from: view })}
                  size="sm"
                  variant="ghost"
                >
                  {isFolder ? <Folder /> : <FileText />}
                  <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      {result?.action === 'grep' && view.action === 'grep' && (
        <ul aria-label="项目搜索结果" className="max-h-64 divide-y divide-border/60 overflow-y-auto">
          {!result.matches.length && <li className="text-xs text-muted-foreground">没有匹配的文字</li>}
          {result.matches.map(match => (
            <li key={JSON.stringify([match.path, match.line])}>
              <Button
                aria-label={`读取文件 ${match.path} 第 ${match.line} 行`}
                className={itemClass}
                onClick={() => show({ action: 'read', path: match.path, line: match.line, from: view })}
                size="sm"
                variant="ghost"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <code className="block text-xs text-muted-foreground">{match.path + ':' + match.line}</code>
                  <span className="line-clamp-2 font-mono text-xs">{match.text}</span>
                </span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {result && result.action !== 'read' && view.action !== 'read' && (
        <>
          <PageControls nextOffset={result.nextOffset} page={view} show={show} />
          {result.truncated && result.nextOffset === undefined && (
            <p className="text-xs text-muted-foreground" role="status">结果不完整，长行可能已截短。打开文件查看原文。</p>
          )}
        </>
      )}
    </Surface>
  )
}
