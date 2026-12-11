import {
  Blocks,
  BookMarked,
  Cpu,
  Database,
  Folder,
  Globe,
  type LucideIcon,
  Plug,
  Radio,
  Waypoints,
  Wrench,
} from 'lucide-react'
import type { NodeKind } from '@/lib/types'

/** 节点类型由图标形状区分。 */
export const KIND_ICON: Record<NodeKind, LucideIcon> = {
  topic: Radio,
  directory: Folder,
  builtin: Blocks,
  mcp: Plug,
  http: Globe,
  remote: Waypoints,
  context: Database,
  skillhub: BookMarked,
  device: Cpu,
  tool: Wrench,
}

/** 克制的语义图标底槽色，用于在能力网格和快速入口中建立扫视辨识度。 */
export const KIND_WELL_CLASS: Record<NodeKind, string> = {
  builtin: 'bg-[var(--juice-w6)] text-muted-foreground',
  context: 'bg-ok-soft/75 text-ok',
  device: 'bg-warn-soft/75 text-warn',
  directory: 'bg-[var(--juice-w6)] text-muted-foreground',
  http: 'bg-info-soft/75 text-info',
  mcp: 'bg-signal-soft/80 text-signal',
  remote: 'bg-info-soft/70 text-info',
  skillhub: 'bg-warn-soft/70 text-warn',
  tool: 'bg-signal-soft/75 text-signal',
  topic: 'bg-ok-soft/70 text-ok',
}
