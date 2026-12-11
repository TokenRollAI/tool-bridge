'use client'

import type { VariantProps } from 'class-variance-authority'
import type * as React from 'react'
import { Tabs as JuiceTabs } from '@tokenroll/juice/primitives'
import { tabsListVariants } from '@/components/ui/tabs-variants'
import { cn } from '@/lib/utils'

function Tabs({
  className,
  orientation = 'horizontal',
  ...props
}: React.ComponentProps<typeof JuiceTabs.Root>) {
  return (
    <JuiceTabs.Root
      className={cn('group/tabs flex gap-2 data-[orientation=horizontal]:flex-col', className)}
      data-orientation={orientation}
      data-slot="tabs"
      orientation={orientation}
      {...props}
    />
  )
}

function TabsList({
  className,
  variant = 'default',
  ...props
}: React.ComponentProps<typeof JuiceTabs.List> & VariantProps<typeof tabsListVariants>) {
  return (
    <JuiceTabs.List
      className={cn(tabsListVariants({ variant }), className)}
      data-slot="tabs-list"
      data-variant={variant}
      {...props}
    />
  )
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof JuiceTabs.Trigger>) {
  return (
    <JuiceTabs.Trigger
      className={cn(
        'relative inline-flex h-[calc(100%-1px)] flex-1 touch-manipulation items-center justify-center gap-1.5 rounded-[8px] border border-transparent px-2.5 py-1 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors group-data-[orientation=vertical]/tabs:w-full group-data-[orientation=vertical]/tabs:justify-start hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 data-[active=true]:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4',
        'group-data-[variant=default]/tabs-list:[&_.j-morph-pill]:bg-card group-data-[variant=default]/tabs-list:[&_.j-morph-pill]:shadow-[var(--juice-shadow-pill)]',
        'group-data-[variant=line]/tabs-list:rounded-none group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:px-3 group-data-[variant=line]/tabs-list:[&_.j-morph-pill]:!inset-x-0 group-data-[variant=line]/tabs-list:[&_.j-morph-pill]:!top-auto group-data-[variant=line]/tabs-list:[&_.j-morph-pill]:!bottom-0 group-data-[variant=line]/tabs-list:[&_.j-morph-pill]:h-[2px] group-data-[variant=line]/tabs-list:[&_.j-morph-pill]:rounded-full group-data-[variant=line]/tabs-list:[&_.j-morph-pill]:bg-[var(--juice-control-active)] group-data-[variant=line]/tabs-list:[&_.j-morph-pill]:shadow-none',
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
