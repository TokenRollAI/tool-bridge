'use client'

import type * as React from 'react'
import {
  Select as JuiceSelect,
  type SelectRootProps,
  useControllableState,
} from '@tokenroll/juice/primitives'
import {
  Children,
  createContext,
  isValidElement,
  type ReactNode,
  useContext,
  useMemo,
} from 'react'
import { cn } from '@/lib/utils'

interface SelectLabelContextValue {
  labels: Map<string, ReactNode>
  value: string | undefined
}

const SelectLabelContext = createContext<SelectLabelContextValue | null>(null)

function SelectItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof JuiceSelect.Item>) {
  return (
    <JuiceSelect.Item
      className={cn(
        'relative flex w-full cursor-default items-center justify-between gap-2 rounded-[10px] px-2.5 py-1.5 text-sm outline-hidden select-none transition-colors hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4 [&_.j-select-check]:text-signal',
        className,
      )}
      data-slot="select-item"
      {...props}
    >
      {children}
    </JuiceSelect.Item>
  )
}

function collectSelectLabels(node: ReactNode, map: Map<string, ReactNode>): void {
  Children.forEach(node, (child) => {
    if (!isValidElement<{ children?: ReactNode, textValue?: string, value?: string }>(child)) return
    if (child.type === SelectItem && typeof child.props.value === 'string') {
      map.set(child.props.value, child.props.textValue ?? child.props.children)
      return
    }
    if (child.props.children !== undefined) {
      collectSelectLabels(child.props.children, map)
    }
  })
}

function Select({
  children,
  defaultValue,
  onValueChange,
  value,
  ...props
}: SelectRootProps) {
  const [currentValue, setCurrentValue] = useControllableState<string | undefined>({
    defaultValue,
    onChange: (next) => {
      if (next !== undefined) onValueChange?.(next)
    },
    value,
  })

  const labels = useMemo(() => {
    const map = new Map<string, ReactNode>()
    collectSelectLabels(children, map)
    return map
  }, [children])

  const labelCtx = useMemo<SelectLabelContextValue>(
    () => ({ labels, value: currentValue }),
    [currentValue, labels],
  )

  return (
    <SelectLabelContext.Provider value={labelCtx}>
      <JuiceSelect.Root
        onValueChange={setCurrentValue}
        value={currentValue}
        {...props}
      >
        {children}
      </JuiceSelect.Root>
    </SelectLabelContext.Provider>
  )
}

function SelectGroup({ ...props }: React.ComponentProps<typeof JuiceSelect.Group>) {
  return <JuiceSelect.Group data-slot="select-group" {...props} />
}

function SelectValue({
  children,
  ...props
}: React.ComponentProps<typeof JuiceSelect.Value>) {
  const ctx = useContext(SelectLabelContext)
  const preloaded = ctx?.value !== undefined ? ctx.labels.get(ctx.value) : undefined
  return (
    <JuiceSelect.Value data-slot="select-value" {...props}>
      {children ?? preloaded}
    </JuiceSelect.Value>
  )
}

function SelectTrigger({
  className,
  size = 'default',
  children,
  ...props
}: React.ComponentProps<typeof JuiceSelect.Trigger> & {
  size?: 'default' | 'sm'
}) {
  return (
    <JuiceSelect.Trigger
      className={cn(
        'flex w-fit touch-manipulation items-center justify-between gap-2 rounded-[10px] border border-border/80 bg-[var(--juice-w4)] px-3 py-2 text-sm whitespace-nowrap text-foreground shadow-[var(--juice-well-inset)] transition-[background-color,border-color,box-shadow] outline-none hover:border-edge-strong focus-visible:border-ring focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 data-[size=default]:h-9 data-[size=sm]:h-8 dark:aria-invalid:ring-destructive/30 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4',
        className,
      )}
      data-slot="select-trigger"
      size={size}
      {...props}
    >
      {children}
    </JuiceSelect.Trigger>
  )
}

function SelectContent({
  align = 'start',
  children,
  className,
  position: _position,
  side = 'bottom',
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof JuiceSelect.Content> & {
  position?: 'item-aligned' | 'popper'
}) {
  void _position
  return (
    <JuiceSelect.Portal>
      <JuiceSelect.Content
        align={align}
        className={cn(
          'tb-pop min-w-[8rem] overflow-x-hidden overflow-y-auto rounded-[16px] border border-border/60 p-1.5',
          className,
        )}
        data-slot="select-content"
        side={side}
        sideOffset={sideOffset}
        {...props}
      >
        {children}
      </JuiceSelect.Content>
    </JuiceSelect.Portal>
  )
}

function SelectLabel({ className, ...props }: React.ComponentProps<typeof JuiceSelect.Label>) {
  return (
    <JuiceSelect.Label
      className={cn('px-2.5 py-1.5 text-xs font-medium text-muted-foreground', className)}
      data-slot="select-label"
      {...props}
    />
  )
}

function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof JuiceSelect.Separator>) {
  return (
    <JuiceSelect.Separator
      className={cn('pointer-events-none -mx-1 my-1 h-px bg-border', className)}
      data-slot="select-separator"
      {...props}
    />
  )
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}
