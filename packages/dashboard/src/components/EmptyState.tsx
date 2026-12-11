import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { type EmptyStateVariant, EmptyState as JuiceEmptyState } from '@tokenroll/juice/primitives'
import { cn } from '@/lib/utils'

/** 空态统一形制：直接委托 Juice EmptyState，支持 card 与 inline（避免卡片嵌套双边框）。 */
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  tone = 'neutral',
  variant = 'card',
  className,
}: {
  action?: ReactNode
  children?: ReactNode
  className?: string
  icon: LucideIcon
  title: string
  /** 错误态使用 danger，避免与“当前没有数据”混淆。 */
  tone?: 'neutral' | 'danger'
  /** 置于 Card / Surface 内部时传 inline，消除双层边框。 */
  variant?: EmptyStateVariant
}) {
  return (
    <JuiceEmptyState
      actions={action}
      className={cn(
        variant === 'card'
          ? 'items-start justify-items-start p-5 text-left'
          : 'items-start justify-items-start px-5 py-6 text-left',
        '[&_.j-empty-state-icon]:size-8 [&_.j-empty-state-icon]:rounded-[8px]',
        '[&_.j-empty-state-title]:mt-1 [&_.j-empty-state-title]:text-sm [&_.j-empty-state-title]:font-medium [&_.j-empty-state-title]:text-foreground',
        '[&_.j-empty-state-actions]:mt-2 [&_.j-empty-state-actions]:justify-start',
        tone === 'danger' && 'border-l-2 border-destructive',
        className,
      )}
      icon={<Icon className="size-4" strokeWidth={1.75} />}
      role={tone === 'danger' ? 'alert' : undefined}
      title={title}
      tone={tone}
      variant={variant}
    >
      {children && (
        <div className="max-w-md text-sm leading-6 text-muted-foreground">{children}</div>
      )}
    </JuiceEmptyState>
  )
}
