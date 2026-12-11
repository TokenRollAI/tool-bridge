'use client'

import type * as React from 'react'
import {
  type FloatingPlacement,
  DropdownMenu as JuiceDropdownMenu,
} from '@tokenroll/juice/primitives'
import { CheckIcon, ChevronRightIcon, CircleIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

function resolveMenuPlacement(
  side: 'bottom' | 'left' | 'right' | 'top',
  align: 'center' | 'end' | 'start',
): FloatingPlacement {
  return (align === 'center' ? side : `${side}-${align}`) as FloatingPlacement
}

function DropdownMenu({ ...props }: React.ComponentProps<typeof JuiceDropdownMenu.Root>) {
  return <JuiceDropdownMenu.Root {...props} />
}

function DropdownMenuPortal({
  ...props
}: React.ComponentProps<typeof JuiceDropdownMenu.Portal>) {
  return <JuiceDropdownMenu.Portal {...props} />
}

function DropdownMenuTrigger({
  ...props
}: React.ComponentProps<typeof JuiceDropdownMenu.Trigger>) {
  return <JuiceDropdownMenu.Trigger data-slot="dropdown-menu-trigger" {...props} />
}

function DropdownMenuContent({
  align = 'start',
  className,
  placement,
  side = 'bottom',
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof JuiceDropdownMenu.Content> & {
  align?: 'center' | 'end' | 'start'
  side?: 'bottom' | 'left' | 'right' | 'top'
}) {
  return (
    <JuiceDropdownMenu.Portal>
      <JuiceDropdownMenu.Content
        className={cn(
          'tb-pop min-w-[8rem] overflow-x-hidden overflow-y-auto rounded-[16px] border border-border/60 p-1.5',
          className,
        )}
        data-slot="dropdown-menu-content"
        placement={placement ?? resolveMenuPlacement(side, align)}
        sideOffset={sideOffset}
        {...props}
      />
    </JuiceDropdownMenu.Portal>
  )
}

function DropdownMenuGroup({ ...props }: React.ComponentProps<typeof JuiceDropdownMenu.Group>) {
  return <JuiceDropdownMenu.Group data-slot="dropdown-menu-group" {...props} />
}

function DropdownMenuItem({
  className,
  inset,
  variant = 'default',
  ...props
}: React.ComponentProps<typeof JuiceDropdownMenu.Item> & {
  inset?: boolean
  variant?: 'default' | 'destructive'
}) {
  return (
    <JuiceDropdownMenu.Item
      className={cn(
        'relative flex w-full cursor-default items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-sm outline-hidden select-none transition-colors focus:bg-accent focus:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 data-[inset]:pl-8 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive-soft data-[variant=destructive]:focus:text-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4 [&_svg:not([class*=text-])]:text-muted-foreground data-[variant=destructive]:*:[svg]:text-destructive!',
        className,
      )}
      data-inset={inset || undefined}
      data-slot="dropdown-menu-item"
      data-variant={variant}
      tone={variant === 'destructive' ? 'danger' : 'neutral'}
      {...props}
    />
  )
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  ...props
}: React.ComponentProps<typeof JuiceDropdownMenu.CheckboxItem>) {
  return (
    <JuiceDropdownMenu.CheckboxItem
      checked={checked}
      className={cn(
        'relative flex w-full cursor-default items-center gap-2 rounded-[10px] py-1.5 pr-2.5 pl-8 text-sm outline-hidden select-none transition-colors focus:bg-accent focus:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4',
        className,
      )}
      data-slot="dropdown-menu-checkbox-item"
      {...props}
    >
      <span className="pointer-events-none absolute left-2.5 flex size-3.5 items-center justify-center">
        <JuiceDropdownMenu.ItemIndicator>
          <CheckIcon className="size-3.5 text-signal" />
        </JuiceDropdownMenu.ItemIndicator>
      </span>
      {children}
    </JuiceDropdownMenu.CheckboxItem>
  )
}

function DropdownMenuRadioGroup({
  ...props
}: React.ComponentProps<typeof JuiceDropdownMenu.RadioGroup>) {
  return <JuiceDropdownMenu.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
}

function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof JuiceDropdownMenu.RadioItem>) {
  return (
    <JuiceDropdownMenu.RadioItem
      className={cn(
        'relative flex w-full cursor-default items-center gap-2 rounded-[10px] py-1.5 pr-2.5 pl-8 text-sm outline-hidden select-none transition-colors focus:bg-accent focus:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4',
        className,
      )}
      data-slot="dropdown-menu-radio-item"
      {...props}
    >
      <span className="pointer-events-none absolute left-2.5 flex size-3.5 items-center justify-center">
        <JuiceDropdownMenu.ItemIndicator>
          <CircleIcon className="size-2 fill-current text-signal" />
        </JuiceDropdownMenu.ItemIndicator>
      </span>
      {children}
    </JuiceDropdownMenu.RadioItem>
  )
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof JuiceDropdownMenu.Label> & {
  inset?: boolean
}) {
  return (
    <JuiceDropdownMenu.Label
      className={cn('px-2.5 py-1.5 text-xs font-medium text-muted-foreground data-[inset]:pl-8', className)}
      data-inset={inset || undefined}
      data-slot="dropdown-menu-label"
      {...props}
    />
  )
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof JuiceDropdownMenu.Separator>) {
  return (
    <JuiceDropdownMenu.Separator
      className={cn('-mx-1 my-1 h-px bg-border', className)}
      data-slot="dropdown-menu-separator"
      {...props}
    />
  )
}

function DropdownMenuShortcut({
  className,
  ...props
}: React.ComponentProps<typeof JuiceDropdownMenu.Shortcut>) {
  return (
    <JuiceDropdownMenu.Shortcut
      className={cn('ml-auto font-mono text-[11px] tracking-widest text-muted-foreground', className)}
      data-slot="dropdown-menu-shortcut"
      {...props}
    />
  )
}

function DropdownMenuSub({ ...props }: React.ComponentProps<typeof JuiceDropdownMenu.Sub>) {
  return <JuiceDropdownMenu.Sub {...props} />
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: React.ComponentProps<typeof JuiceDropdownMenu.SubTrigger> & {
  inset?: boolean
}) {
  return (
    <JuiceDropdownMenu.SubTrigger
      className={cn(
        'flex w-full cursor-default items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-sm outline-hidden select-none transition-colors focus:bg-accent focus:text-accent-foreground data-[inset]:pl-8 data-[state=open]:bg-accent data-[state=open]:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4 [&_svg:not([class*=text-])]:text-muted-foreground',
        className,
      )}
      data-inset={inset || undefined}
      data-slot="dropdown-menu-sub-trigger"
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto size-4" />
    </JuiceDropdownMenu.SubTrigger>
  )
}

function DropdownMenuSubContent({
  className,
  ...props
}: React.ComponentProps<typeof JuiceDropdownMenu.SubContent>) {
  return (
    <JuiceDropdownMenu.Portal>
      <JuiceDropdownMenu.SubContent
        className={cn(
          'tb-pop min-w-[8rem] overflow-hidden rounded-[16px] border border-border/60 p-1.5',
          className,
        )}
        data-slot="dropdown-menu-sub-content"
        {...props}
      />
    </JuiceDropdownMenu.Portal>
  )
}

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
}
