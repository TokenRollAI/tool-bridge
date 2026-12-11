import { Alert } from '@tokenroll/juice/primitives'
import { Download } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ApiError, InvokeResult } from '@/lib/api'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CopyButton } from '@/components/CopyButton'
import { Button } from '@/components/ui/button'
import { Surface } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

function download(text: string, contentType: string) {
  const ext = contentType.includes('json')
    ? 'json'
    : contentType.includes('markdown')
      ? 'md'
      : 'txt'
  const url = URL.createObjectURL(new Blob([text], { type: contentType || 'text/plain' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `tb-result.${ext}`
  a.click()
  URL.revokeObjectURL(url)
}

/** 调用返回展示:markdown 渲染(默认表现)/ 原文切换;耗时 + 复制/下载;错误渲染 TBError。 */
export function ResultView({
  result,
  error,
  className,
}: {
  className?: string
  error?: ApiError | null
  result?: InvokeResult
}) {
  if (error) {
    return (
      <Alert className={className} role="alert" tone="danger">
        <p className="font-mono text-xs font-medium text-destructive">
          {error.code}
          {' · HTTP '}
          {error.status}
          {error.retryable ? ' · retryable' : ''}
        </p>
        <p className="mt-1 text-sm text-foreground">{error.message}</p>
      </Alert>
    )
  }
  if (!result) return null

  const isJson = result.contentType.includes('application/json')
  const pretty = isJson && result.json !== undefined ? JSON.stringify(result.json, null, 2) : null

  return (
    <Tabs
      className={cn(
        'min-w-0 max-w-full gap-0 overflow-hidden rounded-[12px] border border-border/80 bg-card',
        className,
      )}
      defaultValue="rendered"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border/70 bg-[var(--juice-w4)] px-3 py-2 sm:px-3.5">
        <Badge className="font-mono" variant={result.delivery === 'mailbox' && result.status === 202 ? 'info' : 'ok'}>
          {result.delivery === 'mailbox' && result.status === 202 ? '202 Accepted · 已入队' : `HTTP ${result.status}`}
        </Badge>
        <TabsList className="h-7">
          <TabsTrigger className="px-2.5 py-0.5 text-xs" value="rendered">
            {isJson ? 'JSON' : 'Markdown'}
          </TabsTrigger>
          <TabsTrigger className="px-2.5 py-0.5 text-xs" value="raw">
            原文
          </TabsTrigger>
        </TabsList>
        <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
          {result.ms}
          {' ms'}
        </span>
        <CopyButton label="复制返回值" value={pretty ?? result.text} />
        <Button
          aria-label="下载返回值"
          className="text-muted-foreground hover:text-foreground"
          onClick={() => download(pretty ?? result.text, result.contentType)}
          size="icon-xs"
          title="下载返回值"
          type="button"
          variant="ghost"
        >
          <Download />
        </Button>
      </div>
      <TabsContent className="m-0 p-3 sm:p-3.5" value="rendered">
        {isJson
          ? (
              <Surface className="max-h-[32rem] max-w-full overflow-auto rounded-[10px] px-3.5 py-3" variant="recessed">
                <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">
                  {pretty ?? result.text}
                </pre>
              </Surface>
            )
          : (
              <Surface className="prose prose-sm dark:prose-invert max-w-none overflow-x-auto rounded-[10px] px-3.5 py-3 break-words prose-pre:max-w-full prose-pre:overflow-x-auto prose-pre:rounded-[8px] prose-pre:bg-card prose-pre:text-xs prose-code:font-mono sm:px-4" variant="recessed">
                <Markdown remarkPlugins={[remarkGfm]}>{result.text}</Markdown>
              </Surface>
            )}
      </TabsContent>
      <TabsContent className="m-0 p-3 sm:p-3.5" value="raw">
        <Surface className="max-h-[32rem] max-w-full overflow-auto rounded-[10px] px-3.5 py-3" variant="recessed">
          <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">
            {result.text}
          </pre>
        </Surface>
      </TabsContent>
    </Tabs>
  )
}
