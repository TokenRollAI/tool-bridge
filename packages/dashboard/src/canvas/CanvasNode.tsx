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
import { KIND_ICON } from '@/components/kind-icon'
import { OnlineDot } from '@/components/KindBadge'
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
 * 画布节点卡片：用途说明始终可见，展开/详情/新增/删除均可就地操作。
 * 尺寸与 treeGraph 的 NODE_WIDTH/HEIGHT 对齐，dagre 才能算准布局。
 */
function TreeCanvasNode({ data, selected }: NodeProps) {
  const node = data as InteractiveFlowNodeData
  const Icon = KIND_ICON[node.kind] ?? KIND_ICON.directory
  const expandable = node.childCount > 0 || node.truncated
  const pathLabel = node.path === '' ? '能力总树' : node.path

  return (
    <div
      aria-label={`${pathLabel}，${node.description || '无描述'}`}
      className={cn(
        'group relative flex overflow-hidden rounded-[14px] border bg-card text-left shadow-[var(--juice-shadow-slab)] transition-[border-color,box-shadow]',
        selected ? 'border-signal ring-2 ring-signal/35' : 'border-border/90 hover:border-edge-strong',
      )}
      style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
    >
      <Handle
        className="!size-1.5 !border-0 !bg-edge-strong"
        isConnectable={false}
        position={Position.Left}
        type="target"
      />

      <div className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2">
        <span className={cn('grid size-8 shrink-0 place-items-center rounded-[8px] bg-[var(--juice-w6)] text-muted-foreground transition-colors', selected && 'bg-signal-soft text-signal')}>
          <Icon className="size-4" strokeWidth={1.75} />
        </span>

        <div className="min-w-0 flex-1 self-stretch">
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
            className="mt-1 truncate text-[10px] leading-4 text-muted-foreground"
            title={node.description || '该节点没有提供说明'}
          >
            {node.description || '该节点没有提供说明'}
          </p>

          <div className="mt-1 flex items-center gap-2 font-mono text-[9px] text-ink-3">
            <span>{node.virtualRoot ? 'ROOT' : node.kind}</span>
            {expandable && (
              <span className="tabular-nums">
                {node.childCount}
                {' 子节点'}
                {node.truncated ? '+' : ''}
              </span>
            )}
          </div>
        </div>

        <div className="nodrag nowheel grid shrink-0 grid-cols-3 gap-0.5 pl-1">
          {expandable && (
            <button
              aria-expanded={node.expanded}
              aria-label={node.expanded ? `折叠 ${pathLabel}` : `展开 ${pathLabel}`}
              className="grid size-6 place-items-center rounded-[6px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              data-expand-toggle
              disabled={node.loading}
              onClick={event => runAction(event, node, 'toggle')}
              title={node.expanded ? '折叠子树' : '展开子树'}
              type="button"
            >
              {node.loading
                ? <Loader2 className="size-3.5 animate-spin text-foreground" />
                : (
                    <ChevronRight
                      className={cn('size-3.5 transition-transform', node.expanded && 'rotate-90')}
                    />
                  )}
            </button>
          )}
          <button
            aria-label={`查看 ${pathLabel} 详情`}
            className="grid size-6 place-items-center rounded-[6px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            onClick={event => runAction(event, node, 'inspect')}
            title="查看详情"
            type="button"
          >
            <Info className="size-3.5" />
          </button>
          {node.canLoadCommands && (
            <button
              aria-expanded={node.commandsOpen === true}
              aria-label={node.commandsOpen ? `隐藏 ${pathLabel} 的命令` : `显示 ${pathLabel} 的命令`}
              className={cn(
                'grid size-6 place-items-center rounded-[6px] text-muted-foreground transition-colors',
                'hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                node.commandsOpen && 'bg-signal-soft text-signal',
                node.commandError && 'text-destructive',
              )}
              disabled={node.commandLoading}
              onClick={event => runAction(event, node, 'commands')}
              title={node.commandError ? '命令加载失败，点击重试' : node.commandsOpen ? '隐藏命令' : '显示命令'}
              type="button"
            >
              {node.commandLoading
                ? <Loader2 className="size-3.5 animate-spin" />
                : node.commandError
                  ? <CircleAlert className="size-3.5" />
                  : <TerminalSquare className="size-3.5" />}
            </button>
          )}
          {node.canMountChild && (
            <button
              aria-label={`在 ${pathLabel} 下挂载节点`}
              className="grid size-6 place-items-center rounded-[6px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              onClick={event => runAction(event, node, 'add')}
              title="挂载子节点"
              type="button"
            >
              <Plus className="size-3.5" />
            </button>
          )}
          {node.canUnmountSelf && (
            <button
              aria-label={`卸载 ${pathLabel}`}
              className="grid size-6 place-items-center rounded-[6px] text-muted-foreground transition-colors hover:bg-destructive-soft hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              onClick={event => runAction(event, node, 'delete')}
              title="卸载节点"
              type="button"
            >
              <Trash2 className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      <Handle
        className="!size-1.5 !border-0 !bg-edge-strong"
        isConnectable={false}
        position={Position.Right}
        type="source"
      />
    </div>
  )
}

/** 命令叶是前端投影，不暴露真实节点的挂载/卸载动作。 */
function CommandCanvasNode({ node }: { node: InteractiveFlowNodeData }) {
  const isOverflow = node.role === 'commandOverflow'
  const action = isOverflow ? 'openCommands' : 'invoke'
  const pathLabel = node.commandPath ?? `${node.path}/~commands`

  return (
    <div
      aria-label={`${pathLabel}，${node.description}`}
      className="group relative flex overflow-hidden rounded-[14px] border border-border/90 bg-card text-left shadow-[var(--juice-shadow-slab)] transition-colors hover:border-edge-strong"
      style={{ width: COMMAND_NODE_WIDTH, height: COMMAND_NODE_HEIGHT }}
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

        <button
          aria-label={isOverflow ? `查看 ${node.path} 的完整命令目录` : `调用 ${node.commandName}`}
          className="nodrag nowheel grid size-7 shrink-0 place-items-center rounded-[6px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          onClick={event => runAction(event, node, action)}
          title={isOverflow ? '查看完整命令目录' : '打开调用面板'}
          type="button"
        >
          <ArrowUpRight className="size-4" />
        </button>
      </div>
    </div>
  )
}

function CanvasNodeImpl(props: NodeProps) {
  const node = props.data as InteractiveFlowNodeData
  return node.role === 'tree'
    ? <TreeCanvasNode {...props} />
    : <CommandCanvasNode node={node} />
}

export const CanvasNode = memo(CanvasNodeImpl)
