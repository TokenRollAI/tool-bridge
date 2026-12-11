import { InputGroup, InputGroupAddon, InputGroupInput } from '@tokenroll/juice/primitives'
import { ChevronRight, Search, TerminalSquare, TriangleAlert } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router'
import { useMemo, useState } from 'react'
import type { HelpCmd } from '@/lib/types'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useProcessSessionCommands } from '@/lib/useProcessSessionCommands'
import { safeToolReturnPath, toolHref } from '@/lib/toolNavigation'
import { CmdPanel } from '@/components/node/CmdPanel'
import { sessionCommands } from '@/lib/deviceSession'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import { DeviceSessionPanel } from './DeviceSessionPanel'

/**
 * 命令目录打开独立调用页；旧 ?tool 深链接继续在 Inspector 内自动打开弹窗。
 */
export function CommandWorkspace({
  path,
  cmds,
  lazySchema,
  initialTool,
}: {
  cmds: HelpCmd[]
  initialTool?: string
  lazySchema: boolean
  path: string
}) {
  const sessionCmds = useProcessSessionCommands(path, cmds)
  const navigate = useNavigate()
  const location = useLocation()
  const [query, setQuery] = useState('')
  const [openTool, setOpenTool] = useState<string | null>(
    () => (cmds.some(cmd => cmd.name === initialTool) ? initialTool ?? null : null),
  )

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return cmds
    return cmds.filter(cmd =>
      `${cmd.name} ${cmd.h ?? ''} ${cmd.scope} ${cmd.effect ?? ''}`.toLowerCase().includes(needle),
    )
  }, [cmds, query])

  const active = openTool ? cmds.find(cmd => cmd.name === openTool) : undefined

  if (sessionCommands(sessionCmds)) return <DeviceSessionPanel cmds={sessionCmds} />

  return (
    <Card
      aria-label="命令工作区"
      as="section"
      className="min-w-0 overflow-hidden rounded-[16px]"
      variant="slab"
    >
      <div className="border-b border-border/70 bg-[var(--juice-w4)] px-4 py-3.5">
        <div className="flex items-center gap-2.5">
          <span className="grid size-8 place-items-center rounded-[8px] bg-card text-foreground shadow-[var(--juice-shadow-pill)]">
            <TerminalSquare className="size-4" />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight">命令目录</h2>
            <p className="text-xs tabular-nums text-muted-foreground">
              {cmds.length}
              {' 个命令'}
            </p>
          </div>
        </div>
        {cmds.length > 5 && (
          <InputGroup className="mt-3">
            <InputGroupAddon>
              <Search className="size-3.5 text-muted-foreground" />
            </InputGroupAddon>
            <InputGroupInput
              aria-label="筛选命令"
              className="font-mono text-xs"
              onChange={event => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setQuery('')
              }}
              placeholder="筛选命令…"
              value={query}
            />
            {query && (
              <InputGroupAddon className="font-mono text-xs tabular-nums text-muted-foreground">
                {visible.length}
              </InputGroupAddon>
            )}
          </InputGroup>
        )}
      </div>

      <div className="p-2">
        {visible.length === 0
          ? (
              <div className="px-3 py-8 text-center text-xs text-muted-foreground">
                没有匹配的命令
              </div>
            )
          : (
              visible.map(cmd => (
                <Button
                  className={cn(
                    'group mb-0.5 h-auto w-full min-w-0 justify-start rounded-[10px] border border-transparent px-3 py-2.5 text-left font-normal whitespace-normal',
                    'text-foreground/90 hover:bg-[var(--juice-w4)] hover:text-foreground',
                    '[&_.j-btn-content]:w-full [&_.j-btn-content]:min-w-0 [&_.j-btn-content]:items-start [&_.j-btn-content]:gap-2.5',
                  )}
                  key={cmd.name}
                  onClick={() => navigate(toolHref(path, cmd.name), {
                    state: { from: safeToolReturnPath(`${location.pathname}${location.search}`) },
                  })}
                  variant="ghost"
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="min-w-0 truncate font-mono text-[13px] font-medium">
                        {cmd.name}
                      </span>
                      <Badge variant="outline">
                        {cmd.scope}
                      </Badge>
                      {cmd.effect && cmd.effect !== cmd.scope && (
                        <Badge variant={cmd.effect === 'destructive' ? 'warn' : 'secondary'}>
                          {cmd.effect === 'destructive' && <TriangleAlert className="size-2.5" />}
                          {cmd.effect}
                        </Badge>
                      )}
                      {cmd.confirm && (
                        <Badge variant="destructive">
                          需确认
                        </Badge>
                      )}
                    </span>
                    {cmd.h && (
                      <span className="mt-1 line-clamp-2 block pr-1 text-xs leading-5 text-muted-foreground">
                        {cmd.h}
                      </span>
                    )}
                  </span>
                  <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                </Button>
              ))
            )}
      </div>

      <Dialog onOpenChange={open => !open && setOpenTool(null)} open={active != null}>
        <DialogContent
          className="flex max-h-[85svh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
        >
          {active && (
            <>
              <DialogTitle className="sr-only">
                调用
                {' '}
                {active.name}
              </DialogTitle>
              <div className="flex min-h-0 flex-1 flex-col px-5 pt-5 pb-2">
                <CmdPanel
                  cmd={active}
                  key={`${path}:${active.name}`}
                  lazySchema={lazySchema}
                  path={path}
                  variant="dialog"
                />
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  )
}
