import type * as React from 'react'
import { Skeleton as JuiceSkeleton } from '@tokenroll/juice/primitives'
import { cn } from '@/lib/utils'

function Skeleton({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <JuiceSkeleton
      className={cn('rounded-[8px]', className)}
      data-slot="skeleton"
      {...props}
    />
  )
}

export { Skeleton }
