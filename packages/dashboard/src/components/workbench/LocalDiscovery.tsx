import { workPreviewLimit as limit, parseWorkDiscovery, type WorkDiscovery, workPreviewApproval, type WorkSnapshot } from '@tool-bridge/sdk/client'
import { Alert, Checkbox, SegmentedControl } from '@tokenroll/juice/primitives'
import { ExternalLink, FileSearch } from 'lucide-react'
import { useRef, useState } from 'react'
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { localTime } from '@/components/collaboration/shared'
import { CopyButton } from '@/components/CopyButton'
import { Button } from '@/components/ui/button'
import { Surface } from '@/components/ui/card'

type Pull = WorkDiscovery['items'][number]
type Evidence = Pull['basis'][number] | 'all' | 'none' | 'review'
const source = { codex: 'Codex', agy: 'agy' }
function needsReview(item: Pull) {
  return item.status === 'changed' || (item.status === 'new' && !!item.basis.length)
}
const state = { OPEN: '开放中', CLOSED: '已关闭', MERGED: '已合并' }
const status = { new: '未保存', changed: '线索已变化，需重新确认', saved: '已保存到本机' }
const basis = { branch: '分支匹配', url: '完整 PR 链接' }

function Command({ label, value }: { label: string, value: string }) {
  return (
    <Surface className="flex items-start gap-1 rounded-lg!" variant="flat">
      <code className="min-w-0 flex-1 p-2 text-xs leading-5 text-foreground [overflow-wrap:anywhere]">{value}</code>
      <CopyButton className="size-9 shrink-0" label={label} value={value} />
    </Surface>
  )
}

function Instructions() {
  return (
    <section className="space-y-2">
      <h3 className="font-medium text-foreground">还没有快照？</h3>
      <p>在信任的 Git 仓库里打开终端。把 owner/repo 换成小写的所有者和仓库名，运行命令读取 GitHub 的 PR 元数据。</p>
      <Command label="复制预览命令" value="tb work discover --github owner/repo --days 14 --out ~/tb-work.json" />
      <p>
        默认不含标题。需要 GitHub PR 标题时，可在 --out 前加
        {' '}
        <code>--pr-titles</code>
        。检测到敏感信息的标题会略过。
      </p>
      <p>如需匹配本机会话，在 --out 前加 --codex 或 --agy，也可同时加。快照不含会话标题。</p>
      <p className="font-medium">快照含仓库名，也可能含目标标签和 PR 标题。请妥善保管，勿公开分享。</p>
      <p>在上方选择主目录里的 tb-work.json。命令只在当前仓库外创建本人可读写的新文件，遇到重名请换个文件名。</p>
    </section>
  )
}

// Only SDK-validated slugs, integers, source flags and hex digests enter commands.
// Titles and goals are display-only. Let the CLI resolve the current local goal.
function remember(data: WorkDiscovery, item: Pull, approval: string) {
  const flags = data.sources.map(key => key === 'codex' ? ' --codex' : ' --agy').join('')
  return `tb work remember ${item.number} --github ${data.repo} --days ${data.days}${flags} --approve ${approval}`
}

function PullRow({ data, item, sameGoal, approval }: { approval?: string, data: WorkDiscovery, item: Pull, sameGoal: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const canSave = !data.partial && approval
  const matches = data.sources.filter(key => item.matches[key]).map(key => `${source[key]} ${item.matches[key]} 条`)
  return (
    <li className="py-2">
      <div className="flex flex-wrap items-center gap-x-2">
        <Button asChild className="min-h-9 px-0!" size="sm" variant="link">
          <a href={`https://github.com/${data.repo}/pull/${item.number}`} rel="noopener noreferrer" target="_blank">
            {`PR #${item.number}`}
            <ExternalLink aria-hidden />
          </a>
        </Button>
        <span>{state[item.state]}</span>
        <span className="text-xs text-muted-foreground">{`${localTime(item.updatedAt)} 更新`}</span>
      </div>
      {item.title && (
        <p className="mb-1 font-medium leading-5 [overflow-wrap:anywhere]">
          <bdi>{item.title}</bdi>
        </p>
      )}
      <p className="text-xs leading-5 text-muted-foreground">
        {item.basis.length
          ? [item.basis.map(key => basis[key]).join('、'), ...matches].join(' · ')
          : data.sources.length ? '未匹配到会话' : '仅 PR'}
      </p>
      {item.goal && (
        <p className="text-xs leading-5 [overflow-wrap:anywhere]">
          <span className="text-muted-foreground">本机目标 · </span>
          <bdi>{item.goal}</bdi>
          {sameGoal && <span className="text-muted-foreground">（与当前跟进同名，仅供对照）</span>}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <span className="text-xs leading-5">{status[item.status]}</span>
        {canSave && (
          <Button aria-expanded={expanded} className="min-h-9" onClick={() => setExpanded(!expanded)} size="sm" variant="ghost">
            {expanded ? '收起命令' : item.status === 'saved' ? '查看调整方法' : '查看保存命令'}
          </Button>
        )}
      </div>
      {canSave && expanded && (
        <div className="space-y-2 py-2 text-xs leading-5 text-muted-foreground">
          <p>核对 PR 和来源后，在原仓库运行。命令会核对你看到的这一条线索，一致才保存到本机。</p>
          <p>
            {`默认沿用本机已有目标，首次保存用 PR-${item.number}。仅在指定或更换目标时，手动追加 `}
            <code>--goal '目标名'</code>
            ，请自行填写名称。
          </p>
          <Command label="复制保存命令" value={remember(data, item, approval)} />
          <p>
            用
            <code>tb work journal</code>
            {' '}
            查看记录，用
            <code>tb work forget 记录ID</code>
            {' '}
            取消。重新生成快照后可看到变化。
          </p>
        </div>
      )}
    </li>
  )
}

type Reviewed = { approvals: Map<number, string>, data: WorkDiscovery }
function Results({ data, approvals, snapshot }: Reviewed & { snapshot?: WorkSnapshot }) {
  const [evidence, setEvidence] = useState<Evidence>('all')
  const [dayOnly, setDayOnly] = useState(false)
  const [openedAt] = useState(() => new Date())
  const observed = new Date(data.observedAt)
  const day = observed.toDateString()
  const onDay = data.items.filter(item => new Date(item.updatedAt).toDateString() === day)
  const scoped = dayOnly ? onDay : data.items
  const reviewCount = scoped.filter(needsReview).length
  const visible = scoped.filter((item) => {
    if (evidence === 'review') return needsReview(item)
    if (evidence === 'none') return !item.basis.length
    return evidence === 'all' || item.basis.includes(evidence)
  })
  const goals = new Set(snapshot?.items.map(item => item.goal))
  return (
    <section className="min-w-0 space-y-3 tabular-nums">
      <div className="space-y-1">
        <h3 className="font-semibold">{data.repo}</h3>
        <p className="text-xs text-muted-foreground">
          {`${localTime(data.observedAt)} （本地） · 近 ${data.days} 天`}
        </p>
        <p>{`共 ${data.items.length} 个 PR，快照当日更新 ${onDay.length} 个`}</p>
        <p className="text-xs text-muted-foreground">
          {data.sources.length
            ? `未归属到 PR 的会话 · ${data.sources.map(key => `${source[key]} ${data.unmatched[key]} 条`).join(' · ')}`
            : '仅 GitHub，未读取本机会话索引。'}
        </p>
      </div>
      {!data.partial && !!data.items.length && !approvals.size && (
        <Alert role="alert" tone="warn">此浏览器无法核对预览。请通过 HTTPS 或 localhost 打开工作台，或直接在终端重新预览并确认。</Alert>
      )}
      {data.partial && <Alert role="alert" tone="warn">结果不完整，统计仅含已读取的部分。不能保存，请缩短 --days 的范围后重新生成快照。</Alert>}
      {(day !== openedAt.toDateString() || observed > openedAt) && (
        <Alert role="alert" tone="warn">
          {observed > openedAt ? '快照时间晚于本机时间，请检查时钟。' : '这份快照并非今天生成，线索可能已过期。'}
          {' '}
          请重新生成快照核对。
        </Alert>
      )}
      <p className="text-xs text-muted-foreground">
        {data.sources.length > 0 && '链接取自会话标题。'}
        {data.sources.includes('codex') && '同仓库分支可能复用，需核实。'}
        合并或同名都不代表已验收。
      </p>
      {data.items.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 [&_.j-toggle-label]:min-h-10">
          {data.sources.length > 0 && (
            <SegmentedControl
              aria-label="按证据筛选"
              className="[&_.j-seg-btn]:min-h-9"
              onChange={setEvidence}
              options={[
                { value: 'all', label: '全部' },
                { value: 'review', label: `待核对 ${reviewCount}` },
                { value: 'url', label: '链接' },
                { value: 'branch', label: '分支', disabled: !data.sources.includes('codex') },
                { value: 'none', label: '仅 PR' },
              ]}
              role="group"
              value={evidence}
            />
          )}
          <Checkbox checked={dayOnly} label="只看快照当日更新" onChange={setDayOnly} />
        </div>
      )}
      {evidence === 'review' && <p className="text-xs text-muted-foreground">只列出新匹配的会话和已保存后发生变化的 PR。</p>}
      <p className="text-xs text-muted-foreground" role="status">
        {!data.items.length ? '此范围内没有 PR。' : visible.length ? `显示 ${visible.length} / ${data.items.length} 个 PR` : '没有符合筛选条件的 PR。'}
      </p>
      <ul className="divide-y divide-border/70 border-t border-border/70">
        {visible.map(item => <PullRow approval={approvals.get(item.number)} data={data} item={item} key={item.number} sameGoal={!!item.goal && goals.has(item.goal)} />)}
      </ul>
    </section>
  )
}

function Preview({ snapshot }: { snapshot?: WorkSnapshot }) {
  const input = useRef<HTMLInputElement>(null)
  const [data, setData] = useState<Reviewed>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function read(file: File) {
    setData(undefined)
    setError('')
    setBusy(true)
    try {
      if (file.size > limit) throw new Error()
      const bytes = await file.arrayBuffer()
      if (bytes.byteLength > limit) throw new Error()
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      const data = parseWorkDiscovery(JSON.parse(text))
      const approvals = new Map<number, string>()
      if (!data.partial && globalThis.crypto?.subtle) {
        await Promise.all(data.items.map(async item => approvals.set(item.number, await workPreviewApproval(data, item))))
      }
      setData({ data, approvals })
    } catch {
      setError('无法读取快照。请用下方命令重新生成 UTF-8 JSON 文件，大小不超过 128 KiB。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <SheetBody className="grid-cols-1 content-start gap-5 text-sm leading-6 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <input
          accept=".json,application/json"
          aria-label="选择本机工作发现 JSON"
          disabled={busy}
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void read(file)
          }}
          ref={input}
          type="file"
        />
        <Button className="min-h-10" disabled={busy} onClick={() => input.current?.click()} size="sm" variant={data ? 'outline' : 'default'}>
          <FileSearch />
          {busy ? '正在读取…' : data ? '更换文件' : '选择 JSON 文件'}
        </Button>
        <span className="text-xs text-muted-foreground">UTF-8 · 最大 128 KiB</span>
      </div>
      {error && <Alert role="alert" tone="warn">{error}</Alert>}
      {data ? <Results {...data} snapshot={snapshot} /> : !busy && <Instructions />}
    </SheetBody>
  )
}

export function LocalDiscovery({ open, onOpenChange, snapshot }: {
  onOpenChange: (open: boolean) => void
  open: boolean
  snapshot?: WorkSnapshot
}) {
  return (
    <Sheet onOpenChange={onOpenChange} open={open} side="right">
      <SheetTrigger asChild>
        <Button className="min-h-9" size="sm" variant="ghost">查看本机线索</Button>
      </SheetTrigger>
      {/* Unmount the portal immediately, including during the Sheet exit animation. */}
      {open && (
        <SheetContent className="bg-panel">
          <SheetHeader>
            <SheetTitle>本机线索</SheetTitle>
            <SheetDescription>文件仅在本机预览，关闭或切换登录即清空。不会上传或自动关联。</SheetDescription>
          </SheetHeader>
          <Preview snapshot={snapshot} />
        </SheetContent>
      )}
    </Sheet>
  )
}
