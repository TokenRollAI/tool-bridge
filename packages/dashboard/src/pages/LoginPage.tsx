import {
  ArrowLeftRight,
  ArrowRight,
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
import { ConfirmAction } from '@/components/ConfirmAction'
import { Card, Surface } from '@/components/ui/card'
import { useSession } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

function endpointLabel(baseUrl: string): string {
  if (baseUrl.trim() === '') return window.location.host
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
    document.title = '登录 · Tool Bridge'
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
  const replacing = profiles.some(profile => profile.name === (name.trim() || 'default'))

  return (
    <div className="tb-login flex h-svh flex-col overflow-y-auto bg-background">
      <AppHeader.Root className="border-none bg-transparent px-5 sm:px-8">
        <AppHeader.Left>
          <AppHeader.Brand
            className="tb-brand"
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

      <main className="mx-auto my-auto w-full max-w-[480px] px-4 py-6 sm:px-6 sm:pb-16">
        <Card aria-labelledby="login-title" as="section" className="overflow-hidden p-5 sm:p-8">
          <div className="mb-6">
            <div className="flex items-center justify-between gap-2">
              <h1 className="text-2xl font-semibold tracking-tight" id="login-title">登录工作台</h1>
              <svg aria-hidden="true" className="text-muted-foreground" fill="none" height="32" viewBox="0 0 88 32" width="88">
                <path d="M4 5h15c11 0 11 22 22 22h12c11 0 11-11 22-11h9M4 16h80M4 27h15c11 0 11-22 22-22h12c11 0 11 11 22 11" stroke="currentColor" strokeOpacity=".45" />
                <circle cx="4" cy="5" fill="currentColor" r="2" />
                <circle cx="4" cy="16" fill="currentColor" r="2" />
                <circle cx="4" cy="27" fill="currentColor" r="2" />
                <circle cx="84" cy="16" fill="var(--juice-signal)" r="4" />
              </svg>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {hasProfiles ? '选择已保存的连接，或使用新的访问密钥。' : '使用网关的访问密钥，查看委托和可用资源。'}
            </p>
          </div>

          {hasProfiles && (
            <section aria-label="已保存的连接档案" className="mb-5 grid max-h-44 gap-1.5 overflow-y-auto p-0.5">
              {profiles.map(profile => (
                <Surface className="flex min-w-0 items-center gap-1 pr-1" key={profile.id} variant="recessed">
                  <Button
                    className="h-auto min-w-0 flex-1 justify-start px-3 py-2.5 text-left [&_.j-btn-content]:min-w-0 [&_.j-btn-content]:flex-1"
                    disabled={mutation.isPending}
                    onClick={() => switchTo(profile.name)}
                    title={`使用 ${profile.name} · ${profile.baseUrl || window.location.origin}`}
                    variant="ghost"
                  >
                    <KeyRound className="mr-1 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{profile.name}</span>
                      <span className="mt-0.5 block truncate font-mono text-xs font-normal text-muted-foreground">
                        {endpointLabel(profile.baseUrl)}
                      </span>
                    </span>
                    <ArrowRight className="text-muted-foreground" />
                  </Button>
                  <ConfirmAction
                    actionLabel="删除档案"
                    description="将清除此浏览器保存的密钥、收藏和调用历史。网关上的密钥仍然有效。"
                    onConfirm={() => removeProfile(profile.name)}
                    title={`删除本机档案「${profile.name}」？`}
                    trigger={(
                      <Button
                        aria-label={`删除档案 ${profile.name}`}
                        className="text-muted-foreground hover:text-destructive"
                        disabled={mutation.isPending}
                        size="icon"
                        variant="ghost"
                      >
                        <X />
                      </Button>
                    )}
                  />
                </Surface>
              ))}
            </section>
          )}

          <form
            className="grid min-w-0 grid-cols-1 gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (!mutation.isPending && sk.trim()) mutation.mutate()
            }}
          >
            <div className="grid min-w-0 gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-medium">{remoteOpen ? '远程网关' : '当前网关'}</span>
                <Button
                  className="-mr-2 text-xs text-muted-foreground"
                  disabled={mutation.isPending}
                  onClick={() => {
                    setBaseUrl('')
                    setShowRemoteUrl(!remoteOpen)
                    mutation.reset()
                  }}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <ArrowLeftRight />
                  {remoteOpen ? '切回当前网关' : '切换网关'}
                </Button>
              </div>
              {remoteOpen
                ? (
                    <>
                      <Label className="sr-only" htmlFor="baseUrl">其他网关地址</Label>
                      <Input
                        autoComplete="url"
                        className="h-10 font-mono text-sm"
                        disabled={mutation.isPending}
                        id="baseUrl"
                        onChange={(event) => {
                          setBaseUrl(event.target.value)
                          mutation.reset()
                        }}
                        placeholder="https://gateway.example.com"
                        required
                        spellCheck={false}
                        type="url"
                        value={baseUrl}
                      />
                      <p className="text-xs leading-5 text-muted-foreground">请确认地址可信，且网关允许来自本站的跨域请求。</p>
                    </>
                  )
                : (
                    <Surface className="flex min-w-0 items-center gap-2.5 px-3 py-2.5" variant="recessed">
                      <Network className="size-4 shrink-0 text-muted-foreground" />
                      <span className="break-all font-mono text-[13px]">{window.location.origin}</span>
                    </Surface>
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
                mutation.reset()
              }}
              placeholder="tbk_…"
              required
              revealLabel="显示密钥"
              value={sk}
            />

            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="profile">档案名</Label>
              <Input
                autoComplete="off"
                className="h-10 font-mono text-sm"
                disabled={mutation.isPending}
                id="profile"
                onChange={(event) => {
                  setName(event.target.value)
                  mutation.reset()
                }}
                placeholder="default"
                value={name}
              />
              {replacing && (
                <p className="text-xs leading-5 text-warn" role="status">登录后会更新同名档案。换个名称可保留原连接。</p>
              )}
            </div>

            {error && (
              <Alert id="login-error" role="alert" tone="danger">
                {connectionErrorMessage(error)}
              </Alert>
            )}

            <Button
              className="mt-1 w-full gap-2 disabled:opacity-45"
              disabled={mutation.isPending || !sk.trim() || (remoteOpen && usesSameOrigin)}
              loading={mutation.isPending}
              size="lg"
              type="submit"
            >
              {mutation.isPending ? '正在验证…' : '进入工作台'}
              {!mutation.isPending && <ArrowRight />}
            </Button>
          </form>
        </Card>
        <div className="mt-4 flex items-start justify-center gap-2 px-2 text-muted-foreground" id="connection-note">
          {mutation.isPending ? <Spinner className="mt-0.5 shrink-0" size="xs" /> : <ShieldCheck className="mt-0.5 size-4 shrink-0" />}
          <p aria-live="polite" className="min-w-0 text-xs leading-5">
            {mutation.isPending
              ? (
                  <span className="break-all">
                    正在读取
                    {target}
                    /~help 验证权限…
                  </span>
                )
              : '密钥保存在当前浏览器中，请仅在可信设备上登录。'}
          </p>
        </div>
      </main>
    </div>
  )
}
