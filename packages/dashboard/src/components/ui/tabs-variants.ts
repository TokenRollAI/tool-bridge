import { cva } from 'class-variance-authority'

export const tabsListVariants = cva(
  'group/tabs-list inline-flex w-fit items-center justify-center rounded-[11px] p-[3px] text-muted-foreground group-data-[orientation=horizontal]/tabs:h-9 group-data-[orientation=vertical]/tabs:h-fit group-data-[orientation=vertical]/tabs:flex-col data-[variant=line]:rounded-none',
  {
    variants: {
      variant: {
        default: 'bg-[var(--juice-w6)] shadow-[var(--juice-well-inset)]',
        line: 'gap-1 bg-transparent p-0 shadow-none',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)
