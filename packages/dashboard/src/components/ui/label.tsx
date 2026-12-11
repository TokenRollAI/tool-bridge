import type * as React from 'react'
import { Label as JuiceLabel } from '@tokenroll/juice/primitives'
import { cn } from '@/lib/utils'

function Label({ className, ...props }: React.ComponentProps<typeof JuiceLabel>) {
  return (
    <JuiceLabel
      className={cn(
        'flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50',
        className,
      )}
      data-slot="label"
      {...props}
    />
  )
}

export { Label }
