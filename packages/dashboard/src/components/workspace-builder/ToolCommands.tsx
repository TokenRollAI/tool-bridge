import { formatResourceUri, isSensitiveWorkspaceText as sensitive } from '@tool-bridge/sdk/client'
import { Check, ChevronDown, Plus } from 'lucide-react'
import { Spinner } from '@tokenroll/juice/primitives'
import { useEffect, useState } from 'react'
import type { HelpCmd, HelpJson } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { getHelp } from '@/lib/api'
import { type Candidate, limit, physicalPath, publicUri } from './resources'

function visibleCommands(parent: Candidate, help: HelpJson, sk: string) {
  const { hit } = parent
  if (help.node.path !== hit.path || !['http', 'tool', 'mcp', 'device', 'builtin'].includes(help.node.kind)) throw new Error()
  const names = new Set<string>()
  const duplicates = new Set<string>()
  for (const cmd of help.cmds) {
    const name = cmd.name.toLowerCase()
    if (names.has(name)) duplicates.add(name)
    names.add(name)
  }
  return help.cmds.flatMap((cmd) => {
    const { name } = cmd
    if (!name || name.startsWith('~') || name.includes('/') || name !== name.toLowerCase()
      || duplicates.has(name) || cmd.path !== '/' + hit.path + '/' + name) return []
    try {
      const uri = publicUri(formatResourceUri('tool', hit.name, name), sk)
      if (!uri) return []
      const row = { uri, hit: { ...hit, uri, selector: name }, reason: '' }
      // Help is an index. Only the gateway can verify a GET or a structured device profile.
      const candidate = (help.node.kind === 'http' || (help.node.kind === 'tool' && !!hit.deviceId))
        && cmd.scope === 'call' && cmd.effect === 'read' && !cmd.confirm && cmd.delivery !== 'mailbox'
      return [{ row, cmd, candidate }]
    } catch {
      return []
    }
  })
}

function Contract({ cmd }: { cmd: HelpCmd }) {
  const conn = useConn()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const { signal } = controller
    const path = cmd.path.slice(1)
    void getHelp(conn, path, signal).then((help) => {
      if (signal.aborted) return
      const item = help.cmds[0]
      if (help.node.path !== path || help.cmds.length !== 1 || item?.path !== cmd.path || item.name !== cmd.name) throw new Error()
      const schema = JSON.stringify(item.inputSchema, null, 2)
      setText(schema && !sensitive(schema, conn.sk) ? schema : '没有可展示的输入格式。')
    }).catch(() => { if (!signal.aborted) setText('暂时无法读取命令契约。') })
    return () => controller.abort()
  }, [cmd, conn, open])
  return (
    <>
      <Button
        aria-expanded={open}
        aria-label={'查看契约 ' + cmd.name}
        className="h-9 shrink-0 rounded-md px-2 text-xs"
        onClick={() => {
          setText('')
          setOpen(!open)
        }}
        size="sm"
        variant="ghost"
      >
        {open ? '收起' : '查看契约'}
        <ChevronDown className={open ? 'rotate-180' : ''} />
      </Button>
      {open && <pre className="col-span-2 max-h-48 overflow-y-auto rounded-md bg-muted/50 p-2 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]" role="status">{text || '正在读取契约…'}</pre>}
    </>
  )
}

interface Props {
  checking: string
  choose: (row: Candidate) => Promise<void>
  parent: Candidate
  selected: string[]
}

export function ToolCommands({ checking, choose, parent, selected }: Props) {
  const conn = useConn()
  const [commands, setCommands] = useState<ReturnType<typeof visibleCommands> | null>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const { hit } = parent
    const path = hit.path
    if (!path || !physicalPath(path, hit.name, conn.sk) || parent.reason) {
      setCommands(null)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    void getHelp(conn, path, signal)
      .then((help) => { if (!signal.aborted) setCommands(visibleCommands(parent, help, conn.sk)) })
      .catch(() => { if (!signal.aborted) setCommands(null) })
    return () => controller.abort()
  }, [conn, parent, attempt])

  if (commands === undefined) return <p className="p-4 text-sm" role="status">正在读取命令目录…</p>
  if (!commands?.length) {
    return (
      <div className="flex items-center justify-between gap-2 p-4 text-sm" role="status">
        {commands ? '没有可列出的命令。' : '无法加载命令。'}
        可在上方手动补全 URI。
        <Button
          className="h-9 shrink-0"
          onClick={() => {
            setCommands(undefined)
            setAttempt(value => value + 1)
          }}
          size="sm"
          variant="outline"
        >
          重试
        </Button>
      </div>
    )
  }
  return (
    <>
      <p className="px-4 py-2 text-xs leading-5 text-muted-foreground">选择只读命令加入清单，再查看来源核实能否试用。也可在上方补全 URI。</p>
      <ul aria-label="可见命令" className="max-h-[38dvh] divide-y divide-border/70 overflow-y-auto lg:max-h-[min(55dvh,34rem)]">
        {commands.map(({ row, cmd, candidate }) => {
          const active = selected.includes(row.uri)
          const description = cmd.h && !sensitive(cmd.h, conn.sk) ? cmd.h : ''
          return (
            <li className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-4 py-2 text-xs leading-5" key={row.uri}>
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <code className="mr-2 text-[13px] font-medium">{cmd.name}</code>
                <span className="text-muted-foreground">{candidate ? '只读候选' : '仅查看契约'}</span>
                {description && <p className="line-clamp-2 text-muted-foreground">{description}</p>}
              </div>
              {candidate
                ? (
                    <Button
                      aria-label={(active ? '取消选择 ' : '加入 ') + row.uri}
                      aria-pressed={active}
                      className="h-10 shrink-0 rounded-md px-2 text-xs"
                      disabled={!!checking || (!active && selected.length >= limit)}
                      onClick={() => void choose(row)}
                      size="sm"
                      variant={active ? 'ghost' : 'outline'}
                    >
                      {checking === row.uri ? <Spinner size="xs" /> : active ? <Check /> : <Plus />}
                      {active ? '已加入' : '加入'}
                    </Button>
                  )
                : <Contract cmd={cmd} />}
            </li>
          )
        })}
      </ul>
    </>
  )
}
