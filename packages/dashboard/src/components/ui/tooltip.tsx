'use client'

import type * as React from 'react'
import {
  Tooltip as JuiceTooltip,
  TooltipContent as JuiceTooltipContent,
  TooltipProvider as JuiceTooltipProvider,
  TooltipTrigger as JuiceTooltipTrigger,
} from '@tokenroll/juice/primitives'
import { cn } from '@/lib/utils'

function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof JuiceTooltipProvider>) {
  return (
    <JuiceTooltipProvider
      delayDuration={delayDuration}
      {...props}
    />
  )
}

function Tooltip({ ...props }: React.ComponentProps<typeof JuiceTooltip.Root>) {
  return <JuiceTooltip.Root {...props} />
}

function TooltipTrigger({ ...props }: React.ComponentProps<typeof JuiceTooltipTrigger>) {
  return <JuiceTooltipTrigger data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  className,
  sideOffset = 6,
  children,
  ...props
}: React.ComponentProps<typeof JuiceTooltipContent>) {
  return (
    <JuiceTooltipContent
      className={cn(
        'w-fit rounded-[8px] bg-foreground px-2.5 py-1.5 text-xs font-medium text-balance text-background shadow-[var(--juice-shadow-pop)]',
        className,
      )}
      data-slot="tooltip-content"
      sideOffset={sideOffset}
      {...props}
    >
      {children}
    </JuiceTooltipContent>
  )
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
