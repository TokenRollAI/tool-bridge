import type * as React from 'react'
import { cn } from '@/lib/utils'

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      className={cn(
        'flex field-sizing-content min-h-16 w-full rounded-[10px] border border-border/80 bg-[var(--juice-w4)] px-3 py-2 text-base text-foreground shadow-[var(--juice-well-inset)] transition-[background-color,border-color,box-shadow] outline-none placeholder:text-muted-foreground/80 hover:border-edge-strong focus-visible:border-ring focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 md:text-sm dark:aria-invalid:ring-destructive/30',
        className,
      )}
      data-slot="textarea"
      {...props}
    />
  )
}

export { Textarea }
