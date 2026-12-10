import { cva } from 'class-variance-authority'

export const badgeVariants = cva(
  'j-badge inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden border border-transparent whitespace-nowrap tabular-nums transition-[color,background-color,box-shadow] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring [&>svg]:pointer-events-none [&>svg]:size-3',
  {
    variants: {
      variant: {
        default: 'bg-[var(--juice-w6)] text-[var(--juice-soft)] [a&]:hover:bg-[var(--juice-w12)]',
        secondary: 'bg-[var(--juice-w6)] text-[var(--juice-soft)] [a&]:hover:bg-[var(--juice-w12)]',
        destructive:
          'bg-destructive-soft text-destructive [a&]:hover:underline',
        outline:
          'border-border bg-transparent text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground',
        ghost: 'bg-transparent text-muted-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground',
        link: 'bg-transparent text-foreground underline-offset-4 [a&]:hover:underline',
        signal: 'bg-signal-soft text-signal',
        ok: 'bg-ok-soft text-ok',
        warn: 'bg-warn-soft text-warn',
        info: 'bg-info-soft text-info',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)
