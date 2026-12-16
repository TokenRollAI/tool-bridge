import type { ReactNode } from 'react'
import { PageHeader as JuicePageHeader, type PageHeaderProps as JuicePageHeaderProps } from '@tokenroll/juice/primitives'
import { cn } from '@/lib/utils'

/** 页面定位与动作的统一入口：直接委托 Juice PageHeader 原语。 */
export function PageHeader({
  eyebrow: _eyebrow,
  className,
  ...props
}: JuicePageHeaderProps & {
  /** 兼容保留字段；Juice PageHeader 使用 breadcrumbs / badge / titleMeta。 */
  eyebrow?: ReactNode
}) {
  void _eyebrow
  return <JuicePageHeader className={cn('tb-page-heading', className)} {...props} />
}
