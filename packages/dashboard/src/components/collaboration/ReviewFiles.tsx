import { type AgentSession, sessionProofOf, type TaskReviewResult } from '@tool-bridge/sdk/client'
import { ArrowUp, FileText, Folder, FolderOpen } from 'lucide-react'
import { Alert, Spinner } from '@tokenroll/juice/primitives'
import { memo, useEffect, useState } from 'react'
import { ApiError, withClient } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { Surface } from '@/components/ui/card'
import { Input } from '@/components/ui/input'

type Query = { action: 'list', path?: string } | { action: 'read', path: string } | { action: 'grep', pattern: string }
type Result = Exclude<TaskReviewResult, { action: 'check' }>
const changed = '项目版本或任务状态已变化。请刷新状态并核对委托版本。'
const itemClass = 'h-auto min-h-9 w-full justify-start py-2 text-left whitespace-normal'

const FileTextView = memo(function FileTextView({ content, line }: { content: string, line?: number }) {
  const lines = line && content.split('\n')
  if (!lines || !line || line > lines.length) return content || '文件为空'
  return (
    <>
      {line > 1 && lines.slice(0, line - 1).join('\n') + '\n'}
      <mark className="bg-signal-soft text-foreground" ref={node => node?.scrollIntoView?.({ block: 'nearest' })}>{lines[line - 1]}</mark>
      {line < lines.length && '\n' + lines.slice(line).join('\n')}
    </>
  )
})

// Only the current response lives in this mounted view. Opening, navigating
// and searching are explicit reads. No file, search term or proof enters Query.
export function ReviewFiles({ id, revision, session }: { id: string, revision: string, session: AgentSession }) {
  const conn = useConn()
  const [request, setRequest] = useState<{ line?: number, query: Query }>()
  const [keyword, setKeyword] = useState('')
  const [result, setResult] = useState<Result>()
  const [error, setError] = useState('')

  function show(query?: Query, line?: number) {
    setResult(undefined)
    setError('')
    setRequest(query && { query, line })
    if (!query) setKeyword('')
  }

  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const { signal } = controller
    const query = request.query
    void withClient(conn, client => client.tasks.review({
      ...query, ...(query.action === 'grep' && { literal: true, ignoreCase: true, limit: 40 }),
      id, session: sessionProofOf(session),
    }, { signal })).then((data) => {
      if (signal.aborted) return
      if (data.revision !== revision) setError(changed)
      else setResult(data)
    }).catch((cause) => {
      if (signal.aborted) return
      if (cause instanceof ApiError && cause.code === 'conflict') setError(changed)
      else setError('读取失败，请刷新任务状态并检查设备连接与目录授权。')
    })
    return () => controller.abort()
  }, [conn, id, request, revision, session])

  if (!request) {
    return (
      <Button onClick={() => show({ action: 'list' })} variant="outline">
        <FolderOpen />
        查看项目文件
      </Button>
    )
  }

  const { query } = request
  const path = query.action === 'grep' ? '' : query.path ?? ''
  const parent = path.split('/').slice(0, -1).join('/')
  return (
    <Surface className="min-w-0 space-y-2 rounded-[12px] p-3 [overflow-wrap:anywhere]" variant="recessed">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h3 className="font-medium">项目文件 · 只读</h3>
        <Button className="min-h-9" onClick={() => show()} size="sm" variant="ghost">收起文件</Button>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (keyword.trim()) show({ action: 'grep', pattern: keyword.trim() })
        }}
      >
        <Input aria-label="项目关键词" autoComplete="off" maxLength={2048} onChange={e => setKeyword(e.target.value)} placeholder="在项目中搜索文字" value={keyword} />
        <Button className="min-h-9 shrink-0" disabled={!keyword.trim()} size="sm" type="submit" variant="outline">搜索</Button>
      </form>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        {(path || query.action === 'grep') && (
          <Button className="min-h-9" onClick={() => show({ action: 'list', path: parent || undefined })} size="sm" variant="ghost">
            <ArrowUp />
            {parent ? '上一级' : '根目录'}
          </Button>
        )}
        <code className="min-w-0">{query.action === 'grep' ? '搜索「' + query.pattern + '」' : path || '项目根目录'}</code>
      </div>
      {!result && !error && <Spinner size="xs" />}
      {error && <Alert role="alert" tone="warn">{error}</Alert>}
      {result?.action === 'read' && (
        <pre aria-label="文件正文" className="max-h-72 max-w-full overflow-auto font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          <FileTextView content={result.content} line={request.line} />
        </pre>
      )}
      {result?.action === 'list' && (
        <ul aria-label="项目目录" className="max-h-64 overflow-y-auto">
          {!result.entries.length && <li className="text-xs text-muted-foreground">目录为空</li>}
          {result.entries.map(({ kind, name }) => {
            const entry = path ? path + '/' + name : name
            const folder = kind === 'directory'
            return (
              <li key={name}>
                <Button
                  aria-label={(folder ? '打开目录 ' : '读取文件 ') + name}
                  className={itemClass}
                  onClick={() => show({ action: folder ? 'list' : 'read', path: entry })}
                  size="sm"
                  variant="ghost"
                >
                  {folder ? <Folder /> : <FileText />}
                  <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      {result?.action === 'grep' && (
        <ul aria-label="项目搜索结果" className="max-h-64 divide-y divide-border/60 overflow-y-auto">
          {!result.matches.length && <li className="text-xs text-muted-foreground">没有匹配的文字</li>}
          {result.matches.map(match => (
            <li key={JSON.stringify([match.path, match.line])}>
              <Button
                aria-label={`读取文件 ${match.path} 第 ${match.line} 行`}
                className={itemClass}
                onClick={() => show({ action: 'read', path: match.path }, match.line)}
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
      {result && result.action !== 'read' && result.truncated && (
        <p className="text-xs text-muted-foreground" role="status">结果不完整，请缩小搜索范围。</p>
      )}
    </Surface>
  )
}
