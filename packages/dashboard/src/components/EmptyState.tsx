import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { EmptyState as JuiceEmptyState } from '@tokenroll/juice/primitives'
import { cn } from '@/lib/utils'

/** 空态统一形制:基于 Juice EmptyState 组合的硬件面板 + 图标 + 引导文案(可带操作)。 */
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  tone = 'neutral',
  className,
}: {
  action?: ReactNode
  children?: ReactNode
  className?: string
  icon: LucideIcon
  title: string
  /** 错误态使用 danger，避免与“当前没有数据”混淆。 */
  tone?: 'neutral' | 'danger'
}) {
  return (
    <JuiceEmptyState
      actions={action}
      className={cn(
        'tb-well items-start justify-items-start p-5 text-left',
        '[&_.j-empty-state-icon]:size-8 [&_.j-empty-state-icon]:rounded-[8px] [&_.j-empty-state-icon]:bg-card [&_.j-empty-state-icon]:text-muted-foreground [&_.j-empty-state-icon]:shadow-[var(--juice-shadow-pill)]',
        '[&_.j-empty-state-title]:mt-1 [&_.j-empty-state-title]:text-sm [&_.j-empty-state-title]:font-medium [&_.j-empty-state-title]:text-foreground',
        '[&_.j-empty-state-actions]:mt-2 [&_.j-empty-state-actions]:justify-start',
        tone === 'danger'
        && 'border-l-2 border-destructive bg-destructive-soft/45 [&_.j-empty-state-icon]:bg-destructive-soft [&_.j-empty-state-icon]:text-destructive [&_.j-empty-state-icon]:shadow-none',
        className,
      )}
      icon={<Icon className="size-4" strokeWidth={1.75} />}
      role={tone === 'danger' ? 'alert' : undefined}
      title={title}
      tone={tone}
    >
      {children && (
        <div className="max-w-md text-sm leading-6 text-muted-foreground">{children}</div>
      )}
    </JuiceEmptyState>
  )
}
