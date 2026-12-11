import { CodeBlock, CodeBlockCode, CodeBlockHeader } from '@tokenroll/juice/primitives'
import { SquareTerminal } from 'lucide-react'
import { useState } from 'react'
import { CopyButton } from '@/components/CopyButton'
import { useSession } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { Surface } from '@/components/ui/card'
import { cn } from '@/lib/utils'

/** shell 单引号安全包裹。 */
function sq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/**
 * 三入口对照:当前表单参数的等价 `tb call` 与 curl 命令(可复制)。
 * SK 一律以 $TB_SK 占位,不落明文——Dashboard 能做的 CLI/API 必须能做。
 * 唯一直连形态:`tb call <commandPath>`、`curl POST /<commandPath>` body 即 arguments。
 * commandPath 为含命令/工具叶子段的完整路径。
 */
export function CliHint({
  commandPath,
  args,
  delivery,
  idempotencyKey,
  mode = 'collapsible',
  ttlSeconds,
}: {
  args: unknown
  commandPath: string
  delivery?: 'fallback' | 'mailbox' | 'realtime'
  idempotencyKey?: string
  mode?: 'collapsible' | 'inline'
  ttlSeconds?: number
}) {
  const [open, setOpen] = useState(false)
  const { active } = useSession()
  const base = active?.baseUrl || window.location.origin

  const argsJson = JSON.stringify({
    ...((args ?? {}) as Record<string, unknown>),
    ...(delivery === undefined ? {} : { '~delivery': delivery }),
  })
  const deliveryFlags = delivery === undefined
    ? ''
    : ` --delivery ${delivery}${ttlSeconds === undefined ? '' : ` --ttl ${ttlSeconds}`}${idempotencyKey === undefined ? '' : ` --idempotency-key ${sq(idempotencyKey)}`}`
  const tbArgsJson = JSON.stringify(args ?? {})
  const tbArgsFlag = tbArgsJson === '{}' ? '' : ` --args ${sq(tbArgsJson)}`
  const tb = `tb call ${commandPath}${tbArgsFlag}${deliveryFlags}`
  const url = `${base}/${commandPath}${ttlSeconds === undefined ? '' : `?ttlSeconds=${ttlSeconds}`}`
  const curl = [
    `curl -X POST ${sq(url)}`,
    `-H "Authorization: Bearer $TB_SK"`,
    `-H 'Content-Type: application/json'`,
    ...(idempotencyKey === undefined
      ? []
      : [`-H ${sq(`X-TB-Idempotency-Key: ${idempotencyKey}`)}`]),
    `-d ${sq(argsJson)}`,
  ].join(' \\\n  ')

  if (mode === 'inline') {
    return (
      <div className="grid min-w-0 gap-3">
        {[
          { cmd: tb, filename: 'tb CLI', language: 'bash' },
          { cmd: curl, filename: 'cURL', language: 'bash' },
        ].map(({ cmd, filename, language }) => (
          <CodeBlock key={filename}>
            <CodeBlockHeader
              code={cmd}
              copiedLabel="已复制"
              copyLabel="复制命令"
              filename={filename}
              language={language}
            />
            <CodeBlockCode code={cmd} />
          </CodeBlock>
        ))}
      </div>
    )
  }

  return (
    <Surface className="mt-2 min-w-0 max-w-full rounded-[12px] px-3.5 py-2.5" variant="recessed">
      <Button
        aria-expanded={open}
        className={cn(
          'h-auto w-full justify-start rounded-[6px] p-0 text-left font-mono text-[11px] font-medium text-muted-foreground hover:bg-transparent hover:text-foreground [&_.j-btn-content]:w-full [&_.j-btn-content]:gap-2',
        )}
        onClick={() => setOpen(v => !v)}
        size="xs"
        variant="ghost"
      >
        <SquareTerminal className="size-3.5" />
        <span>等价 CLI / curl</span>
        <span className="ml-auto font-sans text-[11px]">{open ? '收起' : '展开'}</span>
      </Button>
      {open && (
        <div className="mt-2.5 grid min-w-0 gap-2">
          {[
            { label: 'tb', cmd: tb },
            { label: 'curl', cmd: curl },
          ].map(({ label, cmd }) => (
            <div
              className="grid min-w-0 max-w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-1.5 rounded-[8px] border border-border/70 bg-card sm:gap-2"
              key={label}
            >
              <span className="shrink-0 border-r border-border/70 px-2.5 py-2 font-mono text-[10px] font-medium text-muted-foreground">
                {label}
              </span>
              <pre className="min-w-0 max-w-full self-center overflow-x-auto px-1 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-foreground">
                {cmd}
              </pre>
              <CopyButton className="m-1.5 shrink-0" value={cmd} />
            </div>
          ))}
        </div>
      )}
    </Surface>
  )
}
