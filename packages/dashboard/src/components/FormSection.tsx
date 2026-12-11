import type { ReactNode } from 'react'
import { Card } from '@/components/ui/card'

export function FormSection({
  index,
  title,
  description,
  children,
}: {
  children: ReactNode
  description: string
  index: string
  title: string
}) {
  return (
    <Card as="section" className="overflow-hidden rounded-[16px]" variant="slab">
      <div className="flex items-start gap-3 border-b border-border/70 bg-[var(--juice-w4)] px-4 py-3.5 sm:px-5">
        <span className="grid size-7 shrink-0 place-items-center rounded-[8px] bg-card font-mono text-[11px] font-medium tabular-nums text-foreground shadow-[var(--juice-shadow-pill)]">
          {index}
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold tracking-tight">{title}</h3>
          <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{description}</p>
        </div>
      </div>
      <div className="grid gap-4 p-4 sm:p-5">{children}</div>
    </Card>
  )
}
