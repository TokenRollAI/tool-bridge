import {
  ArrowUpRight,
  ChevronRight,
  CircleAlert,
  Info,
  Loader2,
  Plus,
  TerminalSquare,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { Handle, type NodeProps, Position } from '@xyflow/react'
import { memo, type MouseEvent } from 'react'
import { KIND_ICON, KIND_WELL_CLASS } from '@/components/kind-icon'
import { OnlineDot } from '@/components/KindBadge'
import { Button } from '@/components/ui/button'
import { Surface } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import {
  COMMAND_NODE_HEIGHT,
  COMMAND_NODE_WIDTH,
  type FlowNodeData,
  NODE_HEIGHT,
  NODE_WIDTH,
} from './treeGraph'

export type CanvasNodeAction
  = | 'add'
    | 'commands'
    | 'delete'
    | 'inspect'
    | 'invoke'
    | 'openCommands'
    | 'toggle'

type InteractiveFlowNodeData = FlowNodeData & {
  commandError?: boolean
  commandLoading?: boolean
  commandsOpen?: boolean
  loading?: boolean
  onAction?: (action: CanvasNodeAction) => void
}

/** 节点内按钮不触发卡片的“打开详情”，动作统一交还 TreeCanvas 编排。 */
function runAction(
  event: MouseEvent<HTMLButtonElement>,
  node: InteractiveFlowNodeData,
  action: CanvasNodeAction,
) {
  event.stopPropagation()
  node.onAction?.(action)
}

/**
 * 画布节点卡片：用途说明始终可见，展开/详情/命令/新增/删除均保持单行排布不换行。
 * 尺寸与 treeGraph 的 NODE_WIDTH/HEIGHT 对齐，dagre 才能算准布局。
 */
function TreeCanvasNode({ data, selected }: NodeProps) {
  const node = data as InteractiveFlowNodeData
  const Icon = KIND_ICON[node.kind] ?? KIND_ICON.directory
  const wellClass = KIND_WELL_CLASS[node.kind] ?? KIND_WELL_CLASS.directory
  const expandable = node.childCount > 0 || node.truncated
  const pathLabel = node.path === '' ? '能力总树' : node.path

  return (
    <Surface
      aria-label={`${pathLabel}，${node.description || '无描述'}`}
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-[14px] border text-left transition-[border-color,box-shadow]',
        selected ? 'border-signal ring-2 ring-signal/35' : 'border-border/90 hover:border-edge-strong',
      )}
      style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
      variant="slab"
    >
      <Handle
        className="!size-1.5 !border-0 !bg-edge-strong"
        isConnectable={false}
        position={Position.Left}
        type="target"
      />

      <div className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 pt-2 pb-1">
        <span className={cn('grid size-7 shrink-0 place-items-center rounded-[8px] transition-colors', selected ? 'bg-signal-soft text-signal' : wellClass)}>
          <Icon className="size-3.5" strokeWidth={1.75} />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate font-mono text-[13px] leading-tight font-medium text-foreground">
              {node.label}
            </span>
            {node.remoteScope && node.kind === 'remote' && (
              <span className="shrink-0 rounded-[4px] bg-[var(--juice-w6)] px-1 py-0.5 font-mono text-[8px] leading-none text-muted-foreground">
                REMOTE
              </span>
            )}
            <OnlineDot state={node.presence?.state} />
          </div>

          <p
            className="mt-0.5 truncate text-[10.5px] leading-4 text-muted-foreground"
            title={node.description || '该节点没有提供说明'}
          >
            {node.description || '该节点没有提供说明'}
          </p>
        </div>

        {expandable && (
          <Button
            aria-expanded={node.expanded}
            aria-label={node.expanded ? `折叠 ${pathLabel}` : `展开 ${pathLabel}`}
            className="nodrag nowheel size-6 shrink-0 rounded-[6px] p-0 text-muted-foreground hover:bg-accent hover:text-foreground"
            data-expand-toggle
            disabled={node.loading}
            onClick={event => runAction(event, node, 'toggle')}
            size="icon-xs"
            title={node.expanded ? '折叠子树' : '展开子树'}
            variant="ghost"
          >
            {node.loading
              ? <Loader2 className="size-3.5 animate-spin text-foreground" />
              : (
                  <ChevronRight
                    className={cn('size-3.5 transition-transform', node.expanded && 'rotate-90')}
                  />
                )}
          </Button>
        )}
      </div>

      <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-t border-border/50 bg-[var(--juice-w4)] px-2.5">
        <div className="flex min-w-0 items-center gap-1.5 truncate font-mono text-[9.5px] text-ink-3">
          <span className="truncate">{node.virtualRoot ? 'ROOT' : node.kind}</span>
          {expandable && (
            <span className="shrink-0 tabular-nums">
              {node.childCount}
              {' 子节点'}
              {node.truncated ? '+' : ''}
            </span>
          )}
        </div>

        <div className="nodrag nowheel flex shrink-0 items-center gap-0.5">
          <Button
            aria-label={`查看 ${pathLabel} 详情`}
            className="size-5 rounded-[5px] p-0 text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={event => runAction(event, node, 'inspect')}
            size="icon-xs"
            title="查看详情"
            variant="ghost"
          >
            <Info className="size-3" />
          </Button>
          {node.canLoadCommands && (
            <Button
              aria-expanded={node.commandsOpen === true}
              aria-label={node.commandsOpen ? `隐藏 ${pathLabel} 的命令` : `显示 ${pathLabel} 的命令`}
              className={cn(
                'size-5 rounded-[5px] p-0 text-muted-foreground hover:bg-accent hover:text-foreground',
                node.commandsOpen && 'bg-signal-soft text-signal',
                node.commandError && 'text-destructive',
              )}
              disabled={node.commandLoading}
              onClick={event => runAction(event, node, 'commands')}
              size="icon-xs"
              title={node.commandError ? '命令加载失败，点击重试' : node.commandsOpen ? '隐藏命令' : '显示命令'}
              variant="ghost"
            >
              {node.commandLoading
                ? <Loader2 className="size-3 animate-spin" />
                : node.commandError
                  ? <CircleAlert className="size-3" />
                  : <TerminalSquare className="size-3" />}
            </Button>
          )}
          {node.canMountChild && (
            <Button
              aria-label={`在 ${pathLabel} 下挂载节点`}
              className="size-5 rounded-[5px] p-0 text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={event => runAction(event, node, 'add')}
              size="icon-xs"
              title="挂载子节点"
              variant="ghost"
            >
              <Plus className="size-3" />
            </Button>
          )}
          {node.canUnmountSelf && (
            <Button
              aria-label={`卸载 ${pathLabel}`}
              className="size-5 rounded-[5px] p-0 text-muted-foreground hover:bg-destructive-soft hover:text-destructive"
              onClick={event => runAction(event, node, 'delete')}
              size="icon-xs"
              title="卸载节点"
              variant="ghost"
            >
              <Trash2 className="size-3" />
            </Button>
          )}
        </div>
      </div>

      <Handle
        className="!size-1.5 !border-0 !bg-edge-strong"
        isConnectable={false}
        position={Position.Right}
        type="source"
      />
    </Surface>
  )
}

/** 命令叶是前端投影，不暴露真实节点的挂载/卸载动作。 */
function CommandCanvasNode({ node }: { node: InteractiveFlowNodeData }) {
  const isOverflow = node.role === 'commandOverflow'
  const action = isOverflow ? 'openCommands' : 'invoke'
  const pathLabel = node.commandPath ?? `${node.path}/~commands`

  return (
    <Surface
      aria-label={`${pathLabel}，${node.description}`}
      className="group relative flex overflow-hidden rounded-[14px] border border-border/90 text-left transition-colors hover:border-edge-strong"
      style={{ width: COMMAND_NODE_WIDTH, height: COMMAND_NODE_HEIGHT }}
      variant="slab"
    >
      <Handle
        className="!size-1.5 !border-0 !bg-edge-strong"
        isConnectable={false}
        position={Position.Left}
        type="target"
      />

      <div className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2">
        <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-[var(--juice-w6)] text-muted-foreground">
          {isOverflow ? <ArrowUpRight className="size-4" /> : <TerminalSquare className="size-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-[12px] leading-tight font-medium text-foreground">{node.label}</p>
          <p className="mt-1 truncate text-[10px] leading-4 text-muted-foreground" title={node.description}>
            {node.description}
          </p>
          <div className="mt-1 flex items-center gap-1.5 font-mono text-[9px] text-ink-3">
            {isOverflow
              ? <span>完整目录</span>
              : (
                  <>
                    <span className="uppercase text-foreground">{node.commandScope}</span>
                    {node.commandEffect && <span>{node.commandEffect}</span>}
                    {node.commandConfirm && (
                      <span className="inline-flex items-center gap-0.5 text-warn">
                        <TriangleAlert className="size-2.5" />
                        confirm
                      </span>
                    )}
                  </>
                )}
          </div>
        </div>

        <Button
          aria-label={isOverflow ? `查看 ${node.path} 的完整命令目录` : `调用 ${node.commandName}`}
          className="nodrag nowheel size-7 shrink-0 rounded-[6px] p-0 text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={event => runAction(event, node, action)}
          size="icon-xs"
          title={isOverflow ? '查看完整命令目录' : '打开调用面板'}
          variant="ghost"
        >
          <ArrowUpRight className="size-4" />
        </Button>
      </div>
    </Surface>
  )
}

function CanvasNodeImpl(props: NodeProps) {
  const node = props.data as InteractiveFlowNodeData
  return node.role === 'tree'
    ? <TreeCanvasNode {...props} />
    : <CommandCanvasNode node={node} />
}

export const CanvasNode = memo(CanvasNodeImpl)
