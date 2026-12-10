import {
  ArrowRight,
  KeyRound,
  Moon,
  Network,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react'
import { createSetupClient, type SetupStatus } from '@tool-bridge/sdk/client'
import { Spinner } from '@tokenroll/juice/primitives'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useTheme } from 'next-themes'
import { Link } from 'react-router'
import { type ApiError, validateConnection } from '@/lib/api'
import { useSession } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

function endpointLabel(baseUrl: string): string {
  if (baseUrl.trim() === '') return `同源 · ${window.location.host}`
  try {
    return new URL(baseUrl).host || baseUrl
  } catch {
    return baseUrl
  }
}

function connectionErrorMessage(error: ApiError | null): string {
  if (!error) return ''
  if (error.status === 401) return 'Secret Key 无法识别：它可能无效、已禁用或已过期。'
  if (error.status === 403) return '凭据已识别，但没有读取根节点 /~help 的权限。'
  if (error.code === 'network') {
    return '浏览器无法到达该网关。请检查地址和网络；跨域连接还需由网关允许 CORS。'
  }
  return error.message
}

/**
 * 登录门：GET /~help 通过即建立本地 profile。优先恢复已保存档案，
 * 同时保留同源与跨域 BaseURL 两种新连接方式。
 */
export function LoginPage() {
  const { login, profiles, switchTo, removeProfile } = useSession()
  const { resolvedTheme, setTheme } = useTheme()
  const isDark = resolvedTheme !== 'light'
  const [baseUrl, setBaseUrl] = useState('')
  const [sk, setSk] = useState('')
  const [name, setName] = useState('default')
  const [setupState, setSetupState] = useState<SetupStatus['state'] | null>(null)
  useEffect(() => {
    let active = true
    void createSetupClient({ baseUrl: '' }).status().then((value) => {
      if (active) setSetupState(value.state)
    }).catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  const mutation = useMutation({
    mutationFn: async () => {
      const normalized = baseUrl.trim().replace(/\/+$/, '')
      await validateConnection({ baseUrl: normalized, sk: sk.trim() })
      return { name: name.trim() || 'default', baseUrl: normalized, sk: sk.trim() }
    },
    onSuccess: profile => login(profile),
  })

  const error = mutation.error as ApiError | null
  const usesSameOrigin = baseUrl.trim() === ''
  const target = usesSameOrigin ? window.location.origin : baseUrl.trim()

  return (
    <div className="relative flex h-svh flex-col overflow-x-hidden overflow-y-auto bg-background">
      <header className="relative z-10 flex h-14 shrink-0 items-center justify-between border-b border-border/80 bg-background/90 px-5 backdrop-blur-sm sm:px-8 lg:px-12">
        <div className="flex items-center gap-2.5">
          <img alt="" className="size-6 dark:invert" src="/ui/icon-light.png" />
          <span className="text-sm font-semibold tracking-tight">Tool Bridge</span>
        </div>
        <Button
          aria-label="切换主题"
          onClick={() => setTheme(isDark ? 'light' : 'dark')}
          size="icon-sm"
          variant="ghost"
        >
          {isDark ? <Sun /> : <Moon />}
        </Button>
      </header>

      {setupState && setupState !== 'ready' && (
        <div className="relative z-10 mx-auto mt-5 flex w-[calc(100%-2.5rem)] max-w-3xl items-center justify-between gap-4 rounded-[14px] border border-signal/35 bg-signal-soft/60 px-4 py-3 text-sm">
          <p className="text-foreground">{setupState === 'recovery' ? '此实例需要恢复，请检查部署状态。' : '此实例尚未完成安装，请先配对配置服务。'}</p>
          <Button asChild size="sm" variant="signal"><Link to="/setup">{setupState === 'recovery' ? '查看恢复说明' : '开始安装'}</Link></Button>
        </div>
      )}
      <main className="grid flex-1 lg:grid-cols-[minmax(18rem,24rem)_1fr]">
        <aside aria-label="已保存的连接档案" className="border-b border-border/80 bg-panel px-5 py-7 sm:px-8 lg:border-r lg:border-b-0 lg:px-10">
          {profiles.length > 0
            ? (
                <section aria-labelledby="saved-profile-title">
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <h2 className="text-xs font-medium text-muted-foreground" id="saved-profile-title">
                      继续使用
                    </h2>
                    <Badge variant="secondary">
                      {profiles.length}
                      {' '}
                      个本地档案
                    </Badge>
                  </div>
                  <div className="grid max-h-[60svh] gap-2 overflow-y-auto pr-0.5">
                    {profiles.map(profile => (
                      <div
                        className="tb-slab group/profile flex min-w-0 items-stretch overflow-hidden rounded-[12px]"
                        key={profile.id}
                      >
                        <button
                          className="flex min-w-0 flex-1 touch-manipulation items-center gap-3 px-3 py-2.5 text-left outline-none transition-colors hover:bg-[var(--juice-w4)] focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                          disabled={mutation.isPending}
                          onClick={() => switchTo(profile.name)}
                          title={`使用 ${profile.name} · ${profile.baseUrl || window.location.origin}`}
                          type="button"
                        >
                          <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-[var(--juice-w6)] text-muted-foreground">
                            <KeyRound className="size-3.5" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-mono text-xs font-medium text-foreground">
                              {profile.name}
                            </span>
                            <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                              {endpointLabel(profile.baseUrl)}
                            </span>
                          </span>
                          <ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover/profile:translate-x-0.5 group-hover/profile:text-foreground" />
                        </button>
                        <Button
                          aria-label={`删除档案 ${profile.name}`}
                          className="h-auto w-10 rounded-none border-l border-border/70 text-muted-foreground hover:text-destructive"
                          disabled={mutation.isPending}
                          onClick={() => removeProfile(profile.name)}
                          size="icon"
                          title="删除本地档案"
                          type="button"
                          variant="ghost"
                        >
                          <X className="size-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </section>
              )
            : (
                <div className="tb-well p-4">
                  <p className="text-xs font-medium text-foreground">本地连接档案</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">此浏览器还没有保存的连接档案。验证通过后会自动记住以便下次直达。</p>
                </div>
              )}
        </aside>
        <section aria-labelledby="new-connection-title" className="mx-auto w-full max-w-xl self-center px-5 py-8 sm:px-10">
          <div className="tb-slab rounded-[20px] p-6 sm:p-8">
            <div className="mb-5">
              <h1 className="text-2xl font-semibold tracking-[-0.025em]" id="new-connection-title">
                {profiles.length > 0 ? '添加新连接' : '建立第一条连接'}
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">使用网关地址与访问密钥接入 HTBP 工作台。</p>
            </div>

            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault()
                if (!mutation.isPending) mutation.mutate()
              }}
            >
              <div className="grid gap-2">
                <Label>连接目标</Label>
                <div className="tb-well flex min-w-0 items-center gap-3 p-3">
                  <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-card text-foreground shadow-[var(--juice-shadow-pill)]">
                    <Network className="size-3.5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-medium">当前网关</span>
                    <span className="mt-0.5 block truncate font-mono text-xs text-muted-foreground">
                      {window.location.origin}
                    </span>
                  </span>
                  <Button
                    disabled={mutation.isPending}
                    onClick={() => {
                      setBaseUrl('')
                      if (!mutation.isPending) mutation.reset()
                    }}
                    size="xs"
                    type="button"
                    variant={usesSameOrigin ? 'secondary' : 'outline'}
                  >
                    {usesSameOrigin ? <ShieldCheck className="text-ok" /> : <ArrowRight />}
                    {usesSameOrigin ? '已选择' : '改用同源'}
                  </Button>
                </div>
              </div>

              <div className="grid gap-1.5">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="baseUrl">其他网关地址</Label>
                  <span className="text-xs text-muted-foreground">可选 · 适用于远程网关</span>
                </div>
                <Input
                  autoComplete="url"
                  className="h-10 font-mono text-sm"
                  disabled={mutation.isPending}
                  id="baseUrl"
                  onChange={(event) => {
                    setBaseUrl(event.target.value)
                    if (!mutation.isPending) mutation.reset()
                  }}
                  placeholder="https://gateway.example.com"
                  spellCheck={false}
                  value={baseUrl}
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="sk">访问密钥（Secret Key）</Label>
                <Input
                  aria-describedby={error ? 'connection-note login-error' : 'connection-note'}
                  aria-invalid={Boolean(error)}
                  autoComplete="off"
                  className="h-10 font-mono text-sm"
                  disabled={mutation.isPending}
                  id="sk"
                  onChange={(event) => {
                    setSk(event.target.value)
                    if (!mutation.isPending) mutation.reset()
                  }}
                  placeholder="tbk_…"
                  required
                  type="password"
                  value={sk}
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="profile">档案名</Label>
                <Input
                  autoComplete="off"
                  className="h-10 font-mono text-sm"
                  disabled={mutation.isPending}
                  id="profile"
                  onChange={(event) => {
                    setName(event.target.value)
                    if (!mutation.isPending) mutation.reset()
                  }}
                  value={name}
                />
                <p className="text-xs text-muted-foreground">为连接起一个易辨认的名称；同名档案会被更新。</p>
              </div>

              <div
                className="flex items-start gap-2.5 py-1"
                id="connection-note"
              >
                {mutation.isPending
                  ? <Spinner className="mt-0.5 shrink-0" size="xs" />
                  : <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
                <p
                  aria-live="polite"
                  className="min-w-0 text-xs leading-5 text-muted-foreground"
                >
                  {mutation.isPending
                    ? (
                        <>
                          正在读取
                          {' '}
                          <span className="break-all font-mono text-foreground">
                            {target}
                            /~help
                          </span>
                          {' '}
                          验证连接与权限…
                        </>
                      )
                    : (
                        <>只读取 /~help 完成验证；凭据保存在本浏览器，请仅在受信任设备使用。</>
                      )}
                </p>
              </div>

              {error && (
                <div
                  className="rounded-[10px] border border-destructive/35 bg-destructive-soft px-3.5 py-2.5 text-xs leading-5 text-destructive"
                  id="login-error"
                  role="alert"
                >
                  {connectionErrorMessage(error)}
                </div>
              )}

              <Button
                className="mt-1 w-full"
                disabled={mutation.isPending || sk.trim() === ''}
                loading={mutation.isPending}
                size="lg"
                type="submit"
              >
                {!mutation.isPending && <KeyRound />}
                {mutation.isPending ? '正在验证…' : '连接工作区'}
                {!mutation.isPending && <ArrowRight className="ml-auto" />}
              </Button>
            </form>
          </div>
        </section>
      </main>
    </div>
  )
}
