import { ArrowRight, Blocks, ChevronRight, Plus } from 'lucide-react'
import { type ReactNode, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { MountDialog } from '@/pages/system/forms/MountDialog'
import { useIntegrationCatalog } from '@/lib/queries'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { type MountCompletion, MountCompletionActions, MountCompletionSummary } from './MountCompletion'
import { ADD_SOURCES, type AddSource, availablePresets } from './addToolSources'
import { CatalogConfigStep } from './CatalogConfigStep'

type WizardStep = 'source' | 'catalog-config'

function WizardBody({
  defaultPath,
  onClose,
}: {
  defaultPath?: string
  onClose: () => void
}) {
  const [step, setStep] = useState<WizardStep>('source')
  const navigate = useNavigate()
  const catalog = useIntegrationCatalog()
  const [selectedProvider, setSelectedProvider] = useState<string>('')
  const [completion, setCompletion] = useState<MountCompletion | null>(null)

  const catalogIds = useMemo(
    () => new Set((catalog.data ?? []).map(item => item.id)),
    [catalog.data],
  )
  const presets = useMemo(() => availablePresets(catalogIds), [catalogIds])

  const pickSource = (source: AddSource) => {
    if (source.kind === 'catalog') {
      setSelectedProvider('')
      setStep('catalog-config')
      return
    }
    if (source.kind === 'plugin') {
      onClose()
      navigate('/manage/plugins')
    }
    // 其余自定义 kind 由卡片内嵌的 MountDialog trigger 直接打开(见下方渲染)。
  }

  const openPreset = (provider: string) => {
    setSelectedProvider(provider)
    setStep('catalog-config')
  }

  if (completion) {
    return (
      <>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-6">
          <MountCompletionSummary result={completion} />
        </div>
        <MountCompletionActions onDone={onClose} result={completion} />
      </>
    )
  }

  if (step === 'catalog-config') {
    return (
      <CatalogConfigStep
        catalog={catalog.data ?? []}
        defaultPath={defaultPath}
        initialProvider={selectedProvider}
        onBack={() => setStep('source')}
        onDone={onClose}
      />
    )
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
      {presets.length > 0 && (
        <section className="mb-6">
          <div className="mb-3 flex items-center gap-2">
            <Blocks className="size-4 text-signal" />
            <h3 className="text-sm font-semibold tracking-tight">常用集成</h3>
            <span className="text-xs text-muted-foreground">一键预填，填好凭证即可</span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {presets.map(preset => (
              <Button
                className="tb-slab group h-auto w-full justify-start rounded-[14px] px-3.5 py-3 text-left font-normal hover:bg-[var(--juice-w4)] [&_.j-btn-content]:w-full [&_.j-btn-content]:min-w-0 [&_.j-btn-content]:gap-3"
                key={preset.provider}
                onClick={() => openPreset(preset.provider)}
                variant="ghost"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{preset.label}</span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {preset.blurb}
                  </span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
              </Button>
            ))}
          </div>
        </section>
      )}

      <section>
        <h3 className="mb-3 text-sm font-semibold tracking-tight">选择来源</h3>
        <div className="grid gap-2">
          {ADD_SOURCES.map((source) => {
            const Icon = source.icon
            const card = (
              <span className="tb-slab group flex w-full touch-manipulation items-center gap-3.5 rounded-[14px] px-4 py-3 text-left transition-colors hover:bg-[var(--juice-w4)]">
                <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-[var(--juice-w6)] text-muted-foreground transition-colors group-hover:text-foreground">
                  <Icon className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="text-sm font-medium text-foreground">{source.title}</span>
                    {source.kind === 'catalog' && (
                      <Badge variant="signal">推荐</Badge>
                    )}
                  </span>
                  <span className="mt-0.5 block text-xs leading-4.5 text-muted-foreground">
                    {source.blurb}
                  </span>
                </span>
                <ArrowRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
              </span>
            )
            // 自定义 kind 直接用 MountDialog 的 trigger(预选 kind);catalog/plugin 走 pickSource。
            if (source.mountKind) {
              return (
                <MountDialog
                  defaultKind={source.mountKind}
                  {...(defaultPath !== undefined ? { defaultPath } : {})}
                  existingPaths={[]}
                  key={source.kind}
                  onComplete={setCompletion}
                  trigger={<Button className="h-auto w-full rounded-[14px] p-0 text-left font-normal whitespace-normal hover:bg-transparent [&_.j-btn-content]:w-full" variant="ghost">{card}</Button>}
                />
              )
            }
            return (
              <Button className="h-auto w-full rounded-[14px] p-0 text-left font-normal whitespace-normal hover:bg-transparent [&_.j-btn-content]:w-full" key={source.kind} onClick={() => pickSource(source)} variant="ghost">
                {card}
              </Button>
            )
          })}
        </div>
      </section>
    </div>
  )
}

/**
 * 统一「添加工具」向导 —— 把原本散在集成目录 / 节点注册 / Plugin 三页的入口收敛成一处:
 * 选来源 → 配置 → 挂载并预检(可见分步 + 失败诊断 + 可见回滚)。
 *
 * - 内置集成(catalog):向导内一站式完成,复用 buildIntegrationCalls + 可见步骤 runner。
 * - 自定义 kind(mcp/http/context/skillhub/remote):交给既有 MountDialog(逻辑已测)。
 * - 自定义 plugin:引导到 Plugin 注册页(契约校验后再回来挂)。
 */
export function AddToolWizard({
  trigger,
  defaultPath,
  open: controlledOpen,
  onOpenChange,
}: {
  defaultPath?: string
  onOpenChange?: (open: boolean) => void
  open?: boolean
  trigger?: ReactNode | null
}) {
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const [sessionId, setSessionId] = useState(0)
  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) setSessionId(current => current + 1)
  }
  const changeOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next)
    onOpenChange?.(next)
  }
  const close = () => changeOpen(false)

  return (
    <Dialog onOpenChange={changeOpen} open={open}>
      {trigger !== null && (
        <DialogTrigger asChild>
          {trigger ?? (
            <Button size="sm">
              <Plus />
              添加工具
            </Button>
          )}
        </DialogTrigger>
      )}
      <DialogContent
        className="top-0 right-0 bottom-0 left-auto flex h-auto max-h-none w-full max-w-full flex-col gap-0 rounded-none border-y-0 border-r-0 bg-panel p-0 sm:max-w-2xl"
        showCloseButton
        side="right"
      >
        <DialogHeader className="shrink-0 border-b border-border/80 bg-card px-5 py-4 sm:px-6">
          <DialogTitle className="text-lg">添加工具</DialogTitle>
          <DialogDescription>
            选择工具来源，完成连接配置，然后查看可以使用的工具。
          </DialogDescription>
        </DialogHeader>

        <WizardBody defaultPath={defaultPath} key={sessionId} onClose={close} />
      </DialogContent>
    </Dialog>
  )
}
