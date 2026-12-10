import { Spinner } from '@tokenroll/juice/primitives'
import { ArrowLeft, Rocket } from 'lucide-react'
import { useState } from 'react'
import type { CatalogListItem } from '@/lib/types'
import {
  buildIntegrationCalls,
  defaultMountPath,
  INITIAL_INTEGRATION_FORM,
  type IntegrationFormState,
  integrationPlan,
} from '@/pages/system/forms/integrationPlan'
import { CatalogIntegrationFields } from '@/pages/system/forms/CatalogIntegrationFields'
import { Button } from '@/components/ui/button'
import { useSecretList } from '@/lib/queries'
import { MountCompletionActions, MountCompletionSummary } from './MountCompletion'
import { INTEGRATION_PRESETS } from './addToolSources'
import { MountStepsView } from './MountStepsView'
import { useMountRunner } from './useMountRunner'

/** 挂载编排的结果视图:步骤时间线 + 成功/失败收尾。 */
function MountRunView({
  runner,
  onRetry,
  onDone,
}: {
  onDone: () => void
  onRetry: () => void
  runner: ReturnType<typeof useMountRunner>
}) {
  const { state } = runner
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
        {state.succeeded
          ? (
              <div className="mb-5">
                <MountCompletionSummary result={{
                  authorization: state.authorization,
                  authorizationUrl: state.authorizationUrl,
                  path: state.mountedPath ?? '',
                }}
                />
              </div>
            )
          : state.running
            ? (
                <p className="mb-5 flex items-center gap-2 text-sm text-muted-foreground">
                  <Spinner size="xs" />
                  正在挂载并预检…
                </p>
              )
            : (
                <p className="mb-5 text-sm text-muted-foreground">挂载未完成 —— 见下方失败步骤。</p>
              )}

        <MountStepsView steps={state.steps} />
      </div>

      {state.succeeded
        ? (
            <MountCompletionActions
              onDone={onDone}
              result={{
                authorization: state.authorization,
                path: state.mountedPath ?? '',
              }}
            />
          )
        : !state.running && (
            <div className="flex gap-2 border-t border-border/80 bg-card px-5 py-4 sm:px-6">
              <Button className="flex-1" onClick={onRetry} variant="outline">返回修改</Button>
              <Button className="flex-1" onClick={onDone} variant="ghost">关闭</Button>
            </div>
          )}
    </>
  )
}

/**
 * 内置集成的配置步骤:选 provider(或从预设进来已预选)→ 填凭证/配置 → 挂载并预检。
 * 挂载走 useMountRunner:可见分步 + 失败诊断 + 可见回滚。复用 buildIntegrationCalls
 * (测试锁定的 wire payload)与 ManagedCredentialFields。
 */
export function CatalogConfigStep({
  catalog,
  initialProvider,
  defaultPath,
  onBack,
  onDone,
}: {
  catalog: CatalogListItem[]
  defaultPath?: string
  initialProvider: string
  onBack: () => void
  onDone: () => void
}) {
  const secrets = useSecretList()
  const runner = useMountRunner()
  const [buildErr, setBuildErr] = useState<string | null>(null)

  const preset = INTEGRATION_PRESETS.find(p => p.provider === initialProvider)
  const [form, setForm] = useState<IntegrationFormState>(() => {
    if (initialProvider === '') return { ...INITIAL_INTEGRATION_FORM, path: defaultPath ?? '' }
    const entry = catalog.find(i => i.id === initialProvider)
    const exportId = entry?.exports.length === 1 ? entry.exports[0]! : ''
    return {
      ...INITIAL_INTEGRATION_FORM,
      provider: initialProvider,
      path: preset?.path ?? defaultPath ?? defaultMountPath(entry),
      exportId,
      config: preset?.config ?? {},
      mode: integrationPlan(entry, exportId).kind === 'none' ? 'none' : 'inline',
    }
  })

  const entry = catalog.find(item => item.id === form.provider)

  const submit = () => {
    setBuildErr(null)
    let calls: ReturnType<typeof buildIntegrationCalls>
    try {
      calls = buildIntegrationCalls(form, entry)
    } catch (error) {
      setBuildErr((error as Error).message)
      return
    }
    void runner.run(calls)
  }

  // 挂载编排进行中或已出结果:展示可见步骤视图。
  if (runner.state.steps.length > 0) {
    return (
      <MountRunView onDone={onDone} onRetry={runner.reset} runner={runner} />
    )
  }

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
        <button
          className="mb-4 inline-flex items-center gap-1.5 rounded-[8px] px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          onClick={onBack}
          type="button"
        >
          <ArrowLeft className="size-3.5" />
          返回来源
        </button>

        <div className="grid gap-5">
          <CatalogIntegrationFields
            catalog={catalog}
            collapseSelection
            form={form}
            idPrefix="wizard"
            onChange={setForm}
            secretNames={(secrets.data?.items ?? []).map(item => item.name)}
          />

          {buildErr && (
            <p
              className="rounded-[10px] border border-destructive/30 bg-destructive-soft px-3.5 py-2.5 text-xs text-destructive"
              role="alert"
            >
              {buildErr}
            </p>
          )}
        </div>
      </div>

      <div className="border-t border-border/80 bg-card px-5 py-4 sm:px-6">
        <Button className="w-full" disabled={form.provider === ''} onClick={submit}>
          <Rocket />
          挂载并预检
          {form.provider && ` ${form.provider}`}
        </Button>
      </div>
    </>
  )
}
