'use client'

import type * as React from 'react'
import { Tabs as JuiceTabs, type TabsVariant } from '@tokenroll/juice/primitives'
import { cn } from '@/lib/utils'

function toJuiceVariant(variant?: 'default' | TabsVariant): TabsVariant | undefined {
  if (variant === 'line') return 'line'
  if (variant === 'pill' || variant === 'default') return 'pill'
  return undefined
}

function Tabs({
  className,
  orientation = 'horizontal',
  variant,
  ...props
}: Omit<React.ComponentProps<typeof JuiceTabs.Root>, 'variant'> & {
  variant?: 'default' | TabsVariant
}) {
  return (
    <JuiceTabs.Root
      className={cn('group/tabs flex gap-2 data-[orientation=horizontal]:flex-col', className)}
      data-orientation={orientation}
      data-slot="tabs"
      orientation={orientation}
      variant={toJuiceVariant(variant)}
      {...props}
    />
  )
}

function TabsList({
  className,
  variant,
  ...props
}: Omit<React.ComponentProps<typeof JuiceTabs.List>, 'variant'> & {
  variant?: 'default' | TabsVariant
}) {
  return (
    <JuiceTabs.List
      className={cn('group/tabs-list', className)}
      data-slot="tabs-list"
      variant={toJuiceVariant(variant)}
      {...props}
    />
  )
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof JuiceTabs.Trigger>) {
  return (
    <JuiceTabs.Trigger
      className={cn(
        'touch-manipulation [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4',
        className,
      )}
      data-slot="tabs-trigger"
      {...props}
    />
  )
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof JuiceTabs.Panel>) {
  return (
    <JuiceTabs.Panel
      className={cn('flex-1 outline-none', className)}
      data-slot="tabs-content"
      {...props}
    />
  )
}

export { Tabs, TabsContent, TabsList, TabsTrigger }
