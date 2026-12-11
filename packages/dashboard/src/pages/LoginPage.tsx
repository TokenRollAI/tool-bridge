import {
  ArrowRight,
  Globe,
  KeyRound,
  Moon,
  Network,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react'
import { Alert, AppHeader, MaskedSecretField, Spinner } from '@tokenroll/juice/primitives'
import { createSetupClient, type SetupStatus } from '@tool-bridge/sdk/client'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useTheme } from 'next-themes'
import { Link } from 'react-router'
import { type ApiError, validateConnection } from '@/lib/api'
import { Card, Surface } from '@/components/ui/card'
import { useSession } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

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
  const [showRemoteUrl, setShowRemoteUrl] = useState(false)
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
  const hasProfiles = profiles.length > 0
  const remoteOpen = showRemoteUrl || !usesSameOrigin

  return (
    <div className="relative flex h-svh flex-col overflow-x-hidden overflow-y-auto bg-background">
      <AppHeader.Root className="px-5 sm:px-8 lg:px-12">
        <AppHeader.Left>
          <AppHeader.Brand
            icon={<img alt="" className="size-6 dark:invert" src="/ui/icon-light.png" />}
            title="Tool Bridge"
          />
        </AppHeader.Left>
        <AppHeader.Right>
          <Button
            aria-label="切换主题"
            onClick={() => setTheme(isDark ? 'light' : 'dark')}
            size="icon-sm"
            variant="ghost"
          >
            {isDark ? <Sun /> : <Moon />}
          </Button>
        </AppHeader.Right>
      </AppHeader.Root>

      {setupState && setupState !== 'ready' && (
        <div className="mx-auto mt-5 w-[calc(100%-2.5rem)] max-w-3xl">
          <Alert className="flex flex-wrap items-center justify-between gap-3" tone="warn">
            <span className="text-sm text-foreground">
              {setupState === 'recovery'
                ? '此实例需要恢复，请检查部署状态。'
                : '此实例尚未完成安装，请先配对配置服务。'}
            </span>
            <Button asChild size="sm" variant="signal">
              <Link to="/setup">{setupState === 'recovery' ? '查看恢复说明' : '开始安装'}</Link>
            </Button>
          </Alert>
        </div>
      )}

      <main className="mx-auto flex w-full max-w-5xl flex-1 items-center justify-center px-5 py-8 sm:px-8">
        <div
          className={cn(
            'grid w-full items-start gap-6',
            hasProfiles
              ? 'lg:grid-cols-[minmax(18rem,22rem)_minmax(0,1fr)]'
              : 'max-w-md',
          )}
        >
          {hasProfiles && (
            <Card
              aria-labelledby="saved-profile-title"
              as="section"
              className="overflow-hidden rounded-[20px] p-5"
              variant="slab"
            >
              <div className="mb-3.5 flex items-center justify-between gap-3">
                <h2 className="text-xs font-medium text-muted-foreground" id="saved-profile-title">
                  已保存的连接档案
                </h2>
                <Badge className="tabular-nums" variant="secondary">
                  {profiles.length}
                  {' '}
                  个档案
                </Badge>
              </div>
              <div className="grid max-h-[55svh] gap-2 overflow-y-auto pr-0.5">
                {profiles.map(profile => (
                  <Surface
                    className="group/profile flex min-w-0 items-stretch overflow-hidden rounded-[12px]"
                    key={profile.id}
                    variant="recessed"
                  >
                    <Button
                      className="h-auto min-w-0 flex-1 justify-start rounded-none px-3 py-2.5 text-left font-normal hover:bg-[var(--juice-w6)] [&_.j-btn-content]:w-full [&_.j-btn-content]:min-w-0 [&_.j-btn-content]:gap-3"
                      disabled={mutation.isPending}
                      onClick={() => switchTo(profile.name)}
                      title={`使用 ${profile.name} · ${profile.baseUrl || window.location.origin}`}
                      variant="ghost"
                    >
                      <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-card text-muted-foreground shadow-[var(--juice-shadow-pill)]">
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
                    </Button>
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
                  </Surface>
                ))}
              </div>
            </Card>
          )}

          <Card
            aria-labelledby="new-connection-title"
            as="section"
            className="w-full rounded-[20px] p-6 sm:p-8"
            variant="slab"
          >
            <div className="mb-6">
              <h1 className="text-2xl font-semibold tracking-[-0.025em]" id="new-connection-title">
                {hasProfiles ? '添加新连接' : '连接 Tool Bridge'}
              </h1>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                输入访问密钥即可接入当前网关的 HTBP 工作台。
              </p>
            </div>

            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault()
                if (!mutation.isPending) mutation.mutate()
              }}
            >
              <div className="grid gap-2">
                <div className="flex items-center justify-between gap-2">
                  <Label>连接目标</Label>
                  <Button
                    className="h-auto px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                    disabled={mutation.isPending}
                    onClick={() => {
                      if (remoteOpen) {
                        setBaseUrl('')
                        setShowRemoteUrl(false)
                      } else {
                        setShowRemoteUrl(true)
                      }
                      if (!mutation.isPending) mutation.reset()
                    }}
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    <Globe className="size-3" />
                    {remoteOpen ? '切回当前同源网关' : '改用远程网关地址'}
                  </Button>
                </div>

                {!remoteOpen
                  ? (
                      <Surface className="flex min-w-0 items-center gap-3 rounded-[10px] px-3 py-2.5" variant="recessed">
                        <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-card text-foreground shadow-[var(--juice-shadow-pill)]">
                          <Network className="size-3.5" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-xs font-medium text-foreground">当前同源网关</span>
                          <span className="mt-0.5 block truncate font-mono text-xs text-muted-foreground">
                            {window.location.origin}
                          </span>
                        </span>
                        <Badge variant="ok">同源</Badge>
                      </Surface>
                    )
                  : (
                      <div className="grid gap-1.5">
                        <Label className="sr-only" htmlFor="baseUrl">其他网关地址</Label>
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
                        <p className="text-xs text-muted-foreground">跨域连接需要目标网关允许当前来源的 CORS 请求。</p>
                      </div>
                    )}
              </div>

              <MaskedSecretField
                aria-describedby={error ? 'connection-note login-error' : 'connection-note'}
                aria-invalid={Boolean(error)}
                autoComplete="off"
                className="font-mono text-sm"
                disabled={mutation.isPending}
                hideLabel="隐藏密钥"
                id="sk"
                label="访问密钥（Secret Key）"
                onChange={(event) => {
                  setSk(event.target.value)
                  if (!mutation.isPending) mutation.reset()
                }}
                placeholder="tbk_…"
                required
                revealLabel="显示密钥"
                value={sk}
              />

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
                <p className="text-xs text-muted-foreground">用于在本机区分多个网关或权限身份；同名档案会被更新。</p>
              </div>

              <div className="flex items-start gap-2.5 py-1" id="connection-note">
                {mutation.isPending
                  ? <Spinner className="mt-0.5 shrink-0" size="xs" />
                  : <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
                <p aria-live="polite" className="min-w-0 text-xs leading-5 text-muted-foreground">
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
                        <>仅读取 /~help 验证权限；凭据只保存在当前浏览器，请在受信任设备使用。</>
                      )}
                </p>
              </div>

              {error && (
                <Alert id="login-error" role="alert" tone="danger">
                  {connectionErrorMessage(error)}
                </Alert>
              )}

              <Button
                className="mt-1 w-full disabled:opacity-45"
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
          </Card>
        </div>
      </main>
    </div>
  )
}
