import { useNavigate, useParams, useSearchParams } from 'react-router'
import { Breadcrumbs } from '@tokenroll/juice/primitives'
import { useCallback, useMemo, useState } from 'react'
import { GitBranch } from 'lucide-react'
import { MountDialog } from '@/pages/system/forms/MountDialog'
import { decodeTreePath, encodeTreePath } from '@/lib/path'
import { ConfirmAction } from '@/components/ConfirmAction'
import { useInvalidate, useInvoke } from '@/lib/queries'
import { Surface } from '@/components/ui/card'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/utils'
import { type CanvasActionTarget, TreeCanvas } from './TreeCanvas'
import { NodeInspector } from './NodeInspector'

function parentPath(path: string): string {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
}

/** 以 `/` 为总根的可点击路径，使用 Juice Breadcrumbs（原生处理根 `/` 去重）。 */
function CanvasBreadcrumb({
  selectedPath,
  onNavigate,
}: {
  onNavigate: (path: string) => void
  selectedPath: string | null
}) {
  const items = useMemo(() => {
    const parts = selectedPath?.split('/').filter(Boolean) ?? []
    return [
      {
        current: selectedPath === '' || selectedPath === null,
        label: '/',
        onClick: () => onNavigate(''),
      },
      ...parts.map((part, index) => {
        const path = parts.slice(0, index + 1).join('/')
        return {
          current: path === selectedPath,
          label: part,
          onClick: () => onNavigate(path),
        }
      }),
    ]
  }, [onNavigate, selectedPath])

  return (
    <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto font-mono text-[11px]">
      <GitBranch className="size-3.5 shrink-0 text-signal" />
      <Breadcrumbs
        ariaLabel="当前能力树路径"
        className="text-[11px]"
        items={items}
      />
    </div>
  )
}

/**
 * 画布主页：`/` 总根 + 可展开子树 + 右侧 Inspector。
 * 选中态仍由 URL 驱动，快捷挂载/卸载只复用既有 registry 数据面。
 */
export function CanvasPage() {
  const { '*': splat } = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const invoke = useInvoke()
  const invalidate = useInvalidate()
  const [mountTarget, setMountTarget] = useState<CanvasActionTarget | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CanvasActionTarget | null>(null)
  const selectedPath = splat === undefined ? null : decodeTreePath(splat).replace(/\/+$/, '')
  const selectedTool = searchParams.get('tool') ?? undefined
  const openCommandDirectory = searchParams.get('tab') === 'invoke'

  const select = useCallback(
    (path: string) => navigate(`/nodes/${encodeTreePath(path)}`),
    [navigate],
  )
  const close = useCallback(() => navigate('/canvas'), [navigate])
  const openCommand = useCallback(
    (path: string, commandName: string) => {
      navigate(`/nodes/${encodeTreePath(path)}?tool=${encodeURIComponent(commandName)}`)
    },
    [navigate],
  )
  const openCommands = useCallback(
    (path: string) => navigate(`/nodes/${encodeTreePath(path)}?tab=invoke`),
    [navigate],
  )
  const onUnmounted = useCallback(
    (path: string) => {
      const parent = parentPath(path)
      navigate(parent === '' ? '/canvas' : `/nodes/${encodeTreePath(parent)}`)
    },
    [navigate],
  )

  const quickUnmount = async () => {
    const target = deleteTarget
    if (!target) return
    try {
      await invoke.mutateAsync({
        commandPath: 'system/registry/delete',
        args: { path: target.path },
      })
      toast.success(`已卸载 ${target.path}`)
      await invalidate()
      if (
        selectedPath === target.path
        || selectedPath?.startsWith(`${target.path}/`) === true
      ) {
        onUnmounted(target.path)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '卸载节点失败')
      throw error
    }
  }

  const open = selectedPath !== null

  return (
    <div className="relative flex h-full min-h-0 bg-background">
      <div className={cn('relative h-full min-w-0 flex-1', open && 'hidden lg:block')}>
        <TreeCanvas
          onAddChild={setMountTarget}
          onDelete={setDeleteTarget}
          onOpenCommand={openCommand}
          onOpenCommands={openCommands}
          onSelect={select}
          selectedPath={selectedPath}
        />

        <Surface
          className="tb-pop absolute top-3 left-3 z-10 flex max-w-[calc(100%-5.5rem)] items-center gap-2 rounded-[12px] border border-border/70 px-2.5 py-1.5"
          variant="glass"
        >
          <CanvasBreadcrumb onNavigate={select} selectedPath={selectedPath} />
        </Surface>
      </div>

      {open && (
        <Surface
          as="aside"
          className={cn(
            'flex h-full w-full flex-col rounded-none border-0 border-l border-border/80 bg-panel',
            'lg:w-[420px] lg:shrink-0',
          )}
          variant="flat"
        >
          <NodeInspector
            initialTool={selectedTool}
            initialView={openCommandDirectory ? 'invoke' : undefined}
            key={`${selectedPath}:${selectedTool ?? ''}:${openCommandDirectory ? 'invoke' : ''}`}
            onClose={close}
            onUnmounted={onUnmounted}
            path={selectedPath}
          />
        </Surface>
      )}

      {mountTarget && (
        <MountDialog
          defaultPath={mountTarget.path === '' ? '' : `${mountTarget.path}/`}
          existingPaths={mountTarget.childPaths}
          hasUnloadedPaths={mountTarget.hasUnloadedPaths}
          key={mountTarget.path}
          onOpenChange={next => !next && setMountTarget(null)}
          open
          trigger={null}
        />
      )}

      <ConfirmAction
        actionLabel="确认卸载"
        description={(
          <div className="grid gap-2">
            <p>{deleteTarget?.description || '该节点没有提供说明。'}</p>
            <p>卸载后该子树不可见；空的中间目录将被回收。</p>
          </div>
        )}
        onConfirm={quickUnmount}
        onOpenChange={next => !next && setDeleteTarget(null)}
        open={deleteTarget !== null}
        title={`卸载 ${deleteTarget?.path ?? '节点'}?`}
      />
    </div>
  )
}
