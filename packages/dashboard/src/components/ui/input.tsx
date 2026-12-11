import { Input as JuiceInput, type InputProps as JuiceInputProps } from '@tokenroll/juice/primitives'
import { cn } from '@/lib/utils'

function Input({ className, type, ...props }: JuiceInputProps) {
  return (
    <JuiceInput
      className={cn(
        'h-9 w-full min-w-0 rounded-[10px] border border-border/80 bg-[var(--juice-w4)] px-3 py-1 text-base text-foreground shadow-[var(--juice-well-inset)] transition-[background-color,border-color,box-shadow] outline-none selection:bg-[color-mix(in_oklab,var(--juice-signal)_24%,transparent)] file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground/80 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
        'hover:border-edge-strong focus-visible:border-ring focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-ring/25',
        'aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/30',
        className,
      )}
      data-slot="input"
      type={type}
      {...props}
    />
  )
}

export { Input }
