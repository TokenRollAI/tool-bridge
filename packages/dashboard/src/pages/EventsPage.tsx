import type { EventEnvelope } from '@tool-bridge/sdk/client'
import { Alert, Spinner } from '@tokenroll/juice/primitives'
import { History, Radio, Send } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useConn, useSession } from '@/lib/session-context'
import { EmptyState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { Card, Surface } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { withClient } from '@/lib/api'

const RECENT_TOPICS_PREFIX = 'tb.recentTopics.v1:'
const MAX_RECENT_TOPICS = 8

function readRecentTopics(profileKey: string): string[] {
  try {
    const raw = localStorage.getItem(`${RECENT_TOPICS_PREFIX}${profileKey}`)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []
  } catch {
    return []
  }
}

function writeRecentTopics(profileKey: string, topics: string[]): void {
  try {
    localStorage.setItem(`${RECENT_TOPICS_PREFIX}${profileKey}`, JSON.stringify(topics.slice(0, MAX_RECENT_TOPICS)))
  } catch {
    // 忽略受限环境下的存储失败
  }
}

function TopicStream({ path }: { path: string }) {
  const conn = useConn()
  const [items, setItems] = useState<EventEnvelope[]>([])
  const [status, setStatus] = useState('尚未订阅')
  const [observing, setObserving] = useState(false)
  const [gap, setGap] = useState<string>()
  const [type, setType] = useState('')
  const [body, setBody] = useState('{}')
  const [publishing, setPublishing] = useState(false)
  const [receipt, setReceipt] = useState('')
  const position = useRef<string | undefined>(undefined)
  const attempt = useRef<{ body: string, key: string, type: string } | undefined>(undefined)
  const observer = useRef<AbortController | undefined>(undefined)

  useEffect(() => () => {
    observer.current?.abort()
  }, [])

  const follow = async (once: boolean, after = position.current) => {
    observer.current?.abort()
    const controller = new AbortController()
    observer.current = controller
    setObserving(true)
    setGap(undefined)
    setStatus(once ? '等待一条事件' : '正在跟随')
    try {
      do {
        const page = await withClient(conn, client => client.events.read(path, {
          after, limit: once ? 1 : 50, waitMs: 15_000,
        }, { signal: controller.signal }))
        if (controller.signal.aborted) return
        if (page.gap) {
          setGap(page.gap.earliestCursor)
          setStatus('上次位置的历史已过期，或主题已重建')
          return
        }
        after = page.nextCursor
        position.current = after
        if (page.events.length) {
          setItems((current) => {
            const merged = new Map(current.map(item => [item.id, item]))
            for (const item of page.events) merged.set(item.id, item)
            return [...merged.values()].slice(-100)
          })
        }
        if (once) setStatus(page.events.length ? '已收到事件' : '等待超时，可从当前位置继续')
      } while (!once && !controller.signal.aborted)
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error instanceof Error ? error.message : '读取失败，可继续订阅')
    } finally {
      if (observer.current === controller) setObserving(false)
    }
  }

  const publish = async () => {
    setPublishing(true)
    setReceipt('')
    try {
      const data = JSON.parse(body)
      if (!attempt.current || attempt.current.body !== body || attempt.current.type !== type) {
        attempt.current = { body, type, key: crypto.randomUUID() }
      }
      const result = await withClient(conn, client => client.events.publish(path, {
        type: type.trim(), data, idempotencyKey: attempt.current!.key,
      }))
      attempt.current = undefined
      setReceipt(`已发布 · ${result.id}`)
    } catch (error) {
      setReceipt(error instanceof SyntaxError ? '事件内容需要有效的 JSON' : error instanceof Error ? error.message : '发布失败')
    } finally {
      setPublishing(false)
    }
  }

  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <Card aria-label="事件流" as="section" className="space-y-4 rounded-[16px] p-5" variant="slab">
        <div className="flex flex-wrap items-center gap-2 border-b border-border/70 pb-4">
          <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-ok-soft/75 text-ok">
            <Radio className="size-4" />
          </span>
          <strong className="mr-auto break-all font-mono text-sm font-semibold">{path}</strong>
          {observing
            ? (
                <Button
                  onClick={() => {
                    observer.current?.abort()
                    setStatus('已暂停')
                  }}
                  size="sm"
                  variant="outline"
                >
                  暂停
                </Button>
              )
            : gap
              ? (
                  <Button
                    onClick={() => {
                      setItems([])
                      void follow(false, gap)
                    }}
                    size="sm"
                  >
                    从最早可用位置继续
                  </Button>
                )
              : (
                  <>
                    <Button onClick={() => void follow(true)} size="sm" variant="outline">等待一条</Button>
                    <Button onClick={() => void follow(false)} size="sm">{position.current ? '继续跟随' : '开始跟随'}</Button>
                  </>
                )}
        </div>
        <div aria-live="polite" className="flex items-center gap-2 text-xs text-muted-foreground">
          {observing && <Spinner size="xs" />}
          <Badge variant={gap ? 'warn' : observing ? 'signal' : 'secondary'}>{status}</Badge>
          <span className="ml-auto font-mono tabular-nums">
            {items.length}
            {' 条事件'}
          </span>
        </div>
        <Surface className="divide-y divide-border/70 rounded-[12px] px-3" variant="recessed">
          {items.length === 0 && (
            <EmptyState icon={Radio} title="暂无已读取的事件" variant="inline">
              点击上方「开始跟随」持续接收实时事件，或「等待一条」阻塞拉取单条记录。
            </EmptyState>
          )}
          {items.map(event => (
            <details className="py-2.5 text-sm" key={event.id}>
              <summary className="cursor-pointer break-all font-medium">
                <time className="mr-3 font-mono text-xs tabular-nums text-muted-foreground" dateTime={event.recordedAt}>{new Date(event.recordedAt).toLocaleTimeString()}</time>
                <span className="font-mono text-[13px]">{event.type}</span>
                {event.subject ? <span className="text-muted-foreground">{` · ${event.subject}`}</span> : ''}
              </summary>
              <pre className="mt-2 max-h-52 overflow-auto rounded-[8px] border border-border/70 bg-card p-3 font-mono text-xs whitespace-pre-wrap break-all">{JSON.stringify(event, null, 2)}</pre>
            </details>
          ))}
        </Surface>
      </Card>

      <Card aria-label="发布事件" as="section" className="space-y-4 rounded-[16px] p-5" variant="slab">
        <div className="flex items-center gap-2 border-b border-border/70 pb-3.5">
          <span className="grid size-7 shrink-0 place-items-center rounded-[8px] bg-[var(--juice-w6)] text-muted-foreground">
            <Send className="size-3.5" />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight">发布事件</h2>
            <p className="text-xs text-muted-foreground">同内容重试自动沿用幂等键，避免重复投递。</p>
          </div>
        </div>
        <form
          className="space-y-3.5"
          onSubmit={(e) => {
            e.preventDefault()
            void publish()
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="event-type">事件类型</Label>
            <Input
              className="font-mono text-xs"
              disabled={publishing}
              id="event-type"
              onChange={e => setType(e.target.value)}
              placeholder="build.finished"
              required
              value={type}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="event-data">内容（JSON）</Label>
            <Textarea
              className="min-h-32 font-mono text-xs"
              disabled={publishing}
              id="event-data"
              onChange={e => setBody(e.target.value)}
              required
              value={body}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={publishing || !type.trim()} loading={publishing} size="sm" type="submit">
              {!publishing && <Send />}
              发布
            </Button>
            {receipt && <p aria-live="polite" className="font-mono text-xs break-all text-muted-foreground">{receipt}</p>}
          </div>
        </form>
      </Card>
    </div>
  )
}

export function EventsPage() {
  const { active, revision } = useSession()
  const conn = useConn()
  const [params, setParams] = useSearchParams()
  const selected = params.get('topic') ?? ''
  const [input, setInput] = useState(selected)
  const [message, setMessage] = useState('')
  const [creating, setCreating] = useState(false)
  const profileKey = `${active?.id ?? 'default'}:${active?.baseUrl ?? ''}`
  const [recentTopics, setRecentTopics] = useState<string[]>(() => readRecentTopics(profileKey))

  useEffect(() => {
    setRecentTopics(readRecentTopics(profileKey))
  }, [profileKey])

  const rememberTopic = (nextTopic: string) => {
    if (!nextTopic) return
    setRecentTopics((current) => {
      const updated = [nextTopic, ...current.filter(item => item !== nextTopic)].slice(0, MAX_RECENT_TOPICS)
      writeRecentTopics(profileKey, updated)
      return updated
    })
  }

  const openTopic = (nextTopic: string) => {
    const normalized = nextTopic.trim().replace(/^\/+|\/+$/g, '')
    if (!normalized) return
    setInput(normalized)
    setMessage('')
    rememberTopic(normalized)
    setParams({ topic: normalized })
  }

  const topic = input.trim().replace(/^\/+|\/+$/g, '')
  const create = async () => {
    setCreating(true)
    try {
      await withClient(conn, client => client.events.create(topic))
      rememberTopic(topic)
      setParams({ topic })
      setMessage('主题已创建')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '创建失败')
    } finally {
      setCreating(false)
    }
  }

  return (
    <main className="workspace-page max-w-6xl space-y-6">
      <PageHeader description="按主题路径创建、发布、等待或实时跟随持久化事件。" title="事件" />

      <Card className="space-y-3 rounded-[16px] p-4" variant="slab">
        <form
          className="flex flex-wrap items-end gap-2.5"
          onSubmit={(e) => {
            e.preventDefault()
            openTopic(topic)
          }}
        >
          <div className="min-w-48 flex-1 space-y-1.5">
            <Label htmlFor="event-path">主题路径</Label>
            <Input
              className="font-mono text-sm"
              id="event-path"
              onChange={e => setInput(e.target.value)}
              placeholder="project/builds"
              value={input}
            />
          </div>
          <Button disabled={!topic || creating} type="submit" variant="outline">打开主题</Button>
          <Button disabled={!topic || creating} loading={creating} onClick={() => void create()} type="button" variant="secondary">创建主题</Button>
        </form>

        <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs text-muted-foreground">
          <History className="size-3.5 shrink-0" />
          <span>{recentTopics.length > 0 ? '最近打开：' : '快速示例：'}</span>
          {(recentTopics.length > 0 ? recentTopics : ['project/builds']).map(item => (
            <Button
              className="h-6 rounded-full px-2.5 font-mono text-[11px]"
              key={item}
              onClick={() => openTopic(item)}
              size="xs"
              type="button"
              variant={selected === item ? 'secondary' : 'outline'}
            >
              {item}
            </Button>
          ))}
        </div>
      </Card>

      {message && (
        <Alert role="status" tone="info">
          {message}
        </Alert>
      )}

      {selected
        ? <TopicStream key={`${revision}/${selected}`} path={selected} />
        : (
            <Card className="rounded-[16px] p-2" variant="slab">
              <EmptyState
                action={(
                  <Button onClick={() => openTopic('project/builds')} size="sm" variant="outline">
                    打开示例主题 project/builds
                  </Button>
                )}
                icon={Radio}
                title="选择一个主题开始订阅或发布"
                variant="inline"
              >
                <p>持久游标订阅 · 幂等事件发布 · 断线重放。打开任意主题路径即可在左侧实时观察事件流、右侧构造 JSON 负载发布。</p>
              </EmptyState>
            </Card>
          )}
    </main>
  )
}
