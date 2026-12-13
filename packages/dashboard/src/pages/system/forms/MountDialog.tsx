import { type ReactNode, type SetStateAction, useMemo, useState } from 'react'
import { Alert } from '@tokenroll/juice/primitives'
import { Loader2, Plus } from 'lucide-react'
import type { MountCompletion } from '@/components/add-tool/MountCompletion'
import type { RegistryNode } from '@/lib/types'
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import {
  useIntegrationCatalog,
  useInvalidate,
  useOAuthAuthorize,
  usePluginList,
  useSecretList,
} from '@/lib/queries'
import { type SchemaField, SchemaFields } from '@/components/SchemaFields'
import { FormSection } from '@/components/FormSection'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'
import {
  buildRegistryMountCalls,
  catalogPluginsForMount,
  credentialPlanFor,
  existingManagedAuthRef,
  exportOptionsFor,
  INITIAL_REGISTRY_MOUNT_FORM,
  type MountKind,
  type RegistryMountFormState,
} from './registryConfig'
import { useMountOrchestrator, useOAuthFollowUp } from './mountOrchestration'
import { HttpNameSuggestion } from './HttpNameSuggestion'
import { RegistryKindFields } from './RegistryKindFields'

// RJSF matches oneOf branches by compiling AJV code even on edits. Static enums
// keep the same closed option set without requiring unsafe-eval in the Dashboard.
const MOUNT_KIND_LABELS: Record<MountKind, string> = {
  mcp: 'mcp — MCP server',
  http: 'http — HTTP endpoint',
  context: 'context — 存储 namespace',
  skillhub: 'skillhub — Agent 技能目录',
  remote: 'remote — 联邦 HTBP 服务',
  tool: 'tool — plugin 工具源',
}
const MOUNT_KINDS = Object.keys(MOUNT_KIND_LABELS)
const MOUNT_IDENTITY_FIELDS: SchemaField[] = [
  {
    key: 'kind',
    label: 'kind',
    required: true,
    schema: { type: 'string', enum: MOUNT_KINDS },
    ui: {
      'ui:classNames': 'font-mono text-xs',
      'ui:enumNames': Object.values(MOUNT_KIND_LABELS),
      'ui:widget': 'select',
    },
  },
  {
    key: 'path',
    label: 'path',
    required: true,
    ui: { 'ui:classNames': 'font-mono text-sm', 'ui:placeholder': 'docs/context7' },
  },
  { key: 'description', label: '描述', required: true },
]

export function MountDialog({
  existingNodes = [],
  existingPaths,
  hasUnloadedPaths = false,
  defaultPath,
  defaultKind,
  trigger,
  open: controlledOpen,
  onOpenChange,
  onComplete,
}: {
  /** 打开时预选的 kind(向导按来源分流时用);缺省 mcp。 */
  defaultKind?: MountKind
  defaultPath?: string
  existingNodes?: RegistryNode[]
  existingPaths: string[]
  hasUnloadedPaths?: boolean
  onComplete?: (result: MountCompletion) => void
  onOpenChange?: (open: boolean) => void
  open?: boolean
  /** null 表示仅由受控 open 打开，不渲染触发按钮。 */
  trigger?: ReactNode | null
}) {
  const orchestrator = useMountOrchestrator()
  const oauthFollowUp = useOAuthFollowUp()
  const oauth = useOAuthAuthorize()
  const [finishing, setFinishing] = useState(false)
  const invalidate = useInvalidate()
  const plugins = usePluginList()
  const catalog = useIntegrationCatalog()
  const secrets = useSecretList()
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const [form, setForm] = useState<RegistryMountFormState>(() => ({
    ...INITIAL_REGISTRY_MOUNT_FORM,
    ...(defaultKind !== undefined ? { kind: defaultKind } : {}),
    path: defaultPath ?? '',
  }))
  // A fresh preview requires fresh consent. No serialized form values (including secrets) in keys.
  const [previewRevision, setPreviewRevision] = useState(0)
  const editForm = (next: SetStateAction<RegistryMountFormState>) => {
    setPreviewRevision(revision => revision + 1)
    setForm(next)
  }
  const [err, setErr] = useState<string | null>(null)
  const normalizedPath = form.path.trim()
  const existingNode = existingNodes.find(node => node.path === normalizedPath)
  const isReplacement = existingNode !== undefined || existingPaths.includes(normalizedPath)
  const mayReplaceUnloaded = normalizedPath !== '' && !isReplacement && hasUnloadedPaths
  const pluginItems = useMemo(() => {
    const byId = new Map(catalogPluginsForMount(catalog.data ?? []).map(item => [item.id, item]))
    // 显式注册的同名 external plugin 覆盖内置项,与网关 `https:` 契约优先级一致。
    for (const item of plugins.data?.items ?? []) byId.set(item.id, item)
    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
  }, [catalog.data, plugins.data?.items])
  const toolExportOptions = exportOptionsFor(pluginItems, form.toolProvider, 'tools/v1')
  const contextExportOptions = exportOptionsFor(pluginItems, form.provider, 'context/v1')
  const toolBuiltin = pluginItems
    .find(item => item.id === form.toolProvider)
    ?.endpoint.startsWith('binding:') === true
  const contextBuiltin = pluginItems
    .find(item => item.id === form.provider)
    ?.endpoint.startsWith('binding:') === true
  const managedFallback = existingManagedAuthRef(existingNode, form, {
    context: contextExportOptions,
    tool: toolExportOptions,
  })

  const submit = async () => {
    let calls: ReturnType<typeof buildRegistryMountCalls>
    try {
      calls = buildRegistryMountCalls(
        form,
        { context: contextExportOptions, tool: toolExportOptions },
        { contextBuiltin, existing: existingNode, toolBuiltin },
      )
    } catch (buildError) {
      setErr((buildError as Error).message)
      return
    }

    // 替换/轮换已有槽时不允许失败回滚删除凭证 —— 原节点可能仍引用同名 secret;
    // "新建才可删"的完整判据在 useMountOrchestrator 里(唯一一份)。
    const result = await orchestrator.execute(calls, { allowRollback: !isReplacement })
    if (!result.ok) {
      setErr(result.error.message)
      return
    }

    const mounted = calls.mount.path
    toast.success(
      isReplacement
        ? `已替换挂载 ${mounted}`
        : mayReplaceUnloaded
          ? `已写入挂载 ${mounted}`
          : `已挂载 ${mounted}`,
    )
    invalidate()
    const needsOAuth = form.kind === 'mcp'
      ? form.mcpAuthMode === 'oauth'
      : form.kind === 'tool'
        && credentialPlanFor(toolExportOptions, form.toolExport).kind === 'oauth'
    if (onComplete) {
      const completion: MountCompletion = {
        authorization: needsOAuth ? 'pending' : 'not-required',
        path: mounted,
      }
      if (needsOAuth) {
        setFinishing(true)
        try {
          const auth = await oauth.mutateAsync(mounted)
          completion.authorization = auth.status === 'authorized' ? 'authorized' : 'pending'
          completion.authorizationUrl = auth.status === 'authorized' ? null : auth.authorizationUrl ?? null
        } catch {
          // Registry 已写入；授权 follow-up 失败绝不触发凭证回滚。
          completion.authorization = 'failed'
        } finally {
          setFinishing(false)
        }
      }
      onComplete(completion)
    } else if (needsOAuth) {
      oauthFollowUp.start(mounted, 'tb tool auth')
    }
    if (controlledOpen === undefined) setInternalOpen(false)
    onOpenChange?.(false)
    setErr(null)
    setForm({ ...INITIAL_REGISTRY_MOUNT_FORM, path: '' })
  }

  const changeOpen = (next: boolean) => {
    if (orchestrator.isPending || finishing) return
    if (controlledOpen === undefined) setInternalOpen(next)
    onOpenChange?.(next)
    if (next) {
      setErr(null)
      if (defaultPath !== undefined || defaultKind !== undefined) {
        setForm(current => ({
          ...current,
          ...(defaultKind !== undefined ? { kind: defaultKind } : {}),
          ...(defaultPath !== undefined ? { path: defaultPath } : {}),
        }))
      }
    }
  }

  return (
    <Sheet onOpenChange={changeOpen} open={open} side="right">
      {trigger !== null && (
        <SheetTrigger asChild>
          {trigger ?? (
            <Button size="sm">
              <Plus />
              挂载节点
            </Button>
          )}
        </SheetTrigger>
      )}
      <SheetContent
        className="w-full max-w-full bg-panel sm:max-w-3xl"
        showCloseButton={!orchestrator.isPending && !finishing}
        side="right"
      >
        <SheetHeader className="bg-card sm:px-7">
          <SheetTitle className="pr-8 text-lg">
            {isReplacement ? '替换现有节点' : '挂载节点'}
          </SheetTitle>
          <SheetDescription>
            配置工具的类型、路径与连接方式。同一路径已存在时，将替换原有连接配置。
          </SheetDescription>
        </SheetHeader>

        <SheetBody className="sm:px-7 sm:py-6">
          <div className="grid gap-5">
            <FormSection
              description="确定节点在能力树中的位置、类型与面向使用者的说明。"
              index="01"
              title="基础身份"
            >
              <SchemaFields
                disabled={orchestrator.isPending || finishing}
                fields={MOUNT_IDENTITY_FIELDS}
                idPrefix="mount-identity"
                onChange={next => editForm(current => ({
                  ...current,
                  kind: MOUNT_KINDS.includes(next.kind as MountKind)
                    ? next.kind as MountKind
                    : current.kind,
                  path: typeof next.path === 'string' ? next.path : '',
                  description: typeof next.description === 'string' ? next.description : '',
                }))}
                value={form as unknown as Record<string, unknown>}
              />

              {(isReplacement || mayReplaceUnloaded) && (
                <Alert tone="warn">
                  <p className="text-xs leading-5">
                    <strong className="font-medium">
                      {isReplacement ? '这个 path 已存在。' : '列表还有未加载页，该 path 可能已经存在。'}
                    </strong>
                    {' '}
                    继续写入会整体替换同 path 的 kind、描述、连接配置与虚拟化设置。
                  </p>
                </Alert>
              )}

            </FormSection>

            <RegistryKindFields
              fetchNextPlugins={() => void plugins.fetchNextPage()}
              hasExistingManagedCredential={managedFallback !== undefined}
              hasNextPlugins={plugins.hasNextPage}
              isFetchingNextPlugins={plugins.isFetchingNextPage}
              nameSuggestion={form.kind === 'http' && open && !orchestrator.isPending && !finishing && (
                <HttpNameSuggestion
                  key={previewRevision}
                  onAdopt={(name) => {
                    editForm(current => current.path.trim() ? current : { ...current, path: name })
                    document.getElementById('mount-identity_path')?.focus()
                  }}
                  path={form.path}
                  toolsJson={form.toolsJson}
                />
              )}
              onChange={editForm}
              pluginItems={pluginItems}
              secretNames={(secrets.data?.items ?? []).map(item => item.name)}
              state={form}
            />

            {err && (
              <Alert role="alert" tone="danger">
                {err}
              </Alert>
            )}
          </div>
        </SheetBody>

        <SheetFooter className="bg-card sm:px-7">
          <Button disabled={orchestrator.isPending || finishing} onClick={() => void submit()}>
            {(orchestrator.isPending || finishing) && <Loader2 className="animate-spin" />}
            {finishing
              ? '正在发起授权'
              : orchestrator.isPending
                ? '正在写入'
                : isReplacement || mayReplaceUnloaded
                  ? `确认写入 ${form.path.trim() || form.kind}`
                  : `挂载 ${form.path.trim() || form.kind}`}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
