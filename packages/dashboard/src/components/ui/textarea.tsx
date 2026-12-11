import type * as React from 'react'
import { Textarea as JuiceTextarea } from '@tokenroll/juice/primitives'
import { cn } from '@/lib/utils'

type TextareaProps = Omit<React.ComponentProps<'textarea'>, 'defaultValue' | 'value'> & {
  defaultValue?: string
  value?: string
}

function Textarea({ className, onChange, ...props }: TextareaProps) {
  return (
    <JuiceTextarea
      className={cn(
        'min-h-16 w-full text-base text-foreground placeholder:text-muted-foreground/80 md:text-sm',
        className,
      )}
      data-slot="textarea"
      onNativeChange={onChange}
      {...props}
    />
  )
}

export { Textarea }
