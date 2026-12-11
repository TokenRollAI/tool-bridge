'use client'

import type * as React from 'react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Input as JuiceInput, useControllableState } from '@tokenroll/juice/primitives'
import { SearchIcon } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

interface RegisteredCommandItem {
  disabled: boolean
  onSelect?: (value: string) => void
  value: string
}

interface CommandContextValue {
  activeValue: string
  getItemId: (value: string) => string
  listId: string
  listRef: React.RefObject<HTMLDivElement | null>
  moveSelection: (direction: 'first' | 'last' | 'next' | 'prev') => void
  registerItem: (item: RegisteredCommandItem) => () => void
  search: string
  selectItem: (value: string) => void
  setSearch: (value: string) => void
  setSelectedValue: (value: string) => void
  shouldFilter: boolean
  triggerSelected: () => void
  visibleCount: number
}

const CommandContext = createContext<CommandContextValue | null>(null)

function useCommandContext(slot: string): CommandContextValue {
  const ctx = useContext(CommandContext)
  if (!ctx) throw new Error(`${slot} requires Command`)
  return ctx
}

function Command({
  children,
  className,
  onValueChange,
  shouldFilter = true,
  value: controlledValue,
  ...props
}: React.ComponentProps<'div'> & {
  onValueChange?: (value: string) => void
  shouldFilter?: boolean
  value?: string
}) {
  const baseId = useId()
  const listId = `${baseId}-list`
  const listRef = useRef<HTMLDivElement | null>(null)
  const itemsRef = useRef<Map<string, RegisteredCommandItem>>(new Map())
  const [search, setSearch] = useState('')
  const [itemsVersion, setItemsVersion] = useState(0)
  const [selectedValue, setSelectedValue] = useControllableState<string>({
    defaultValue: '',
    onChange: onValueChange,
    value: controlledValue,
  })

  const registerItem = useCallback((item: RegisteredCommandItem) => {
    itemsRef.current.set(item.value, item)
    setItemsVersion(version => version + 1)
    return () => {
      if (itemsRef.current.get(item.value) === item) {
        itemsRef.current.delete(item.value)
        setItemsVersion(version => version + 1)
      }
    }
  }, [])

  const getEnabledOrderedValues = useCallback(() => {
    const list = listRef.current
    if (list) {
      const domValues = Array.from(
        list.querySelectorAll<HTMLElement>('[data-slot="command-item"]:not([data-disabled="true"])'),
      )
        .map(el => el.dataset.value)
        .filter((val): val is string => Boolean(val && itemsRef.current.has(val)))
      if (domValues.length > 0) return domValues
    }
    return Array.from(itemsRef.current.values())
      .filter(item => !item.disabled)
      .map(item => item.value)
  }, [])

  const enabledValues = useMemo(() => {
    void itemsVersion
    return getEnabledOrderedValues()
  }, [getEnabledOrderedValues, itemsVersion])

  const activeValue = useMemo(() => {
    if (selectedValue && enabledValues.includes(selectedValue)) return selectedValue
    return enabledValues[0] ?? ''
  }, [enabledValues, selectedValue])

  const scrollActiveIntoView = useCallback((targetValue: string) => {
    const list = listRef.current
    if (!list || !targetValue) return
    const target = Array.from(list.querySelectorAll<HTMLElement>('[data-slot="command-item"]'))
      .find(el => el.dataset.value === targetValue)
    target?.scrollIntoView?.({ block: 'nearest' })
  }, [])

  const moveSelection = useCallback((direction: 'first' | 'last' | 'next' | 'prev') => {
    const ordered = getEnabledOrderedValues()
    if (ordered.length === 0) return
    const currentIndex = ordered.indexOf(activeValue)
    let nextValue: string | undefined
    if (direction === 'first') {
      nextValue = ordered[0]
    } else if (direction === 'last') {
      nextValue = ordered.at(-1)
    } else if (direction === 'next') {
      nextValue = ordered[(currentIndex + 1) % ordered.length]
    } else {
      nextValue = ordered[(currentIndex - 1 + ordered.length) % ordered.length]
    }
    if (nextValue) {
      setSelectedValue(nextValue)
      scrollActiveIntoView(nextValue)
    }
  }, [activeValue, getEnabledOrderedValues, scrollActiveIntoView, setSelectedValue])

  const selectItem = useCallback((targetValue: string) => {
    const entry = itemsRef.current.get(targetValue)
    if (!entry || entry.disabled) return
    entry.onSelect?.(targetValue)
  }, [])

  const triggerSelected = useCallback(() => {
    if (!activeValue) return
    selectItem(activeValue)
  }, [activeValue, selectItem])

  const getItemId = useCallback(
    (itemValue: string) => `${baseId}-item-${encodeURIComponent(itemValue)}`,
    [baseId],
  )

  const ctx = useMemo<CommandContextValue>(
    () => ({
      activeValue,
      getItemId,
      listId,
      listRef,
      moveSelection,
      registerItem,
      search,
      selectItem,
      setSearch,
      setSelectedValue,
      shouldFilter,
      triggerSelected,
      visibleCount: enabledValues.length,
    }),
    [
      activeValue,
      enabledValues.length,
      getItemId,
      listId,
      moveSelection,
      registerItem,
      search,
      selectItem,
      setSelectedValue,
      shouldFilter,
      triggerSelected,
    ],
  )

  return (
    <CommandContext.Provider value={ctx}>
      <div
        className={cn(
          'flex h-full w-full flex-col overflow-hidden rounded-[20px] bg-popover text-popover-foreground',
          className,
        )}
        data-slot="command"
        {...props}
      >
        {children}
      </div>
    </CommandContext.Provider>
  )
}

function CommandDialog({
  title = 'Command Palette',
  description = 'Search for a command to run...',
  children,
  className,
  showCloseButton = true,
  shouldFilter = true,
  commandValue,
  onCommandValueChange,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof Dialog> & {
  className?: string
  commandValue?: string
  description?: string
  onCloseAutoFocus?: (event: Event) => void
  onCommandValueChange?: (value: string) => void
  shouldFilter?: boolean
  showCloseButton?: boolean
  title?: string
}) {
  return (
    <Dialog {...props}>
      <DialogContent
        className={cn('overflow-hidden p-0', className)}
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={showCloseButton}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Command
          className="**:data-[slot=command-input-wrapper]:h-13"
          onValueChange={onCommandValueChange}
          shouldFilter={shouldFilter}
          value={commandValue}
        >
          {children}
        </Command>
      </DialogContent>
    </Dialog>
  )
}

function CommandInput({
  className,
  onChange,
  onKeyDown,
  onValueChange,
  value,
  ...props
}: Omit<React.ComponentProps<typeof JuiceInput>, 'size'> & {
  onValueChange?: (value: string) => void
  value?: string
}) {
  const ctx = useCommandContext('CommandInput')
  const resolvedValue = value ?? ctx.search

  return (
    <div
      className="flex h-12 items-center gap-2.5 border-b border-border/80 px-4 focus-within:border-ring/60"
      data-slot="command-input-wrapper"
    >
      <SearchIcon className="size-4.5 shrink-0 text-muted-foreground" />
      <JuiceInput
        aria-activedescendant={ctx.activeValue ? ctx.getItemId(ctx.activeValue) : undefined}
        aria-autocomplete="list"
        aria-controls={ctx.listId}
        aria-expanded="true"
        autoComplete="off"
        className={cn(
          'flex h-11 w-full rounded-none border-0 bg-transparent px-0 py-3 text-sm shadow-none outline-hidden placeholder:text-muted-foreground/80 focus-visible:bg-transparent focus-visible:shadow-none disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
        data-slot="command-input"
        onChange={(event) => {
          const next = event.target.value
          ctx.setSearch(next)
          onValueChange?.(next)
          onChange?.(event)
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event)
          if (event.defaultPrevented || event.nativeEvent.isComposing) return
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            ctx.moveSelection('next')
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            ctx.moveSelection('prev')
          } else if (event.key === 'Home') {
            event.preventDefault()
            ctx.moveSelection('first')
          } else if (event.key === 'End') {
            event.preventDefault()
            ctx.moveSelection('last')
          } else if (event.key === 'Enter') {
            event.preventDefault()
            ctx.triggerSelected()
          }
        }}
        role="combobox"
        spellCheck={false}
        value={resolvedValue}
        {...props}
      />
    </div>
  )
}

function CommandList({ className, ...props }: React.ComponentProps<'div'>) {
  const ctx = useCommandContext('CommandList')
  return (
    <div
      className={cn('max-h-[320px] scroll-py-1.5 overflow-x-hidden overflow-y-auto', className)}
      data-slot="command-list"
      id={ctx.listId}
      ref={ctx.listRef}
      role="listbox"
      {...props}
    />
  )
}

function CommandEmpty({ className, ...props }: React.ComponentProps<'div'>) {
  const ctx = useCommandContext('CommandEmpty')
  if (ctx.visibleCount > 0) return null
  return (
    <div
      className={cn('py-8 text-center text-sm text-muted-foreground', className)}
      data-slot="command-empty"
      role="presentation"
      {...props}
    />
  )
}

function CommandGroup({
  children,
  className,
  heading,
  ...props
}: React.ComponentProps<'div'> & {
  heading?: React.ReactNode
}) {
  const headingId = useId()
  return (
    <div
      aria-labelledby={heading ? headingId : undefined}
      className={cn('overflow-hidden p-1 text-foreground', className)}
      data-slot="command-group"
      role="group"
      {...props}
    >
      {heading && (
        <div
          className="px-2.5 py-1.5 text-[11px] font-medium tracking-wide text-muted-foreground"
          data-slot="command-group-heading"
          id={headingId}
        >
          {heading}
        </div>
      )}
      {children}
    </div>
  )
}

function CommandSeparator({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      className={cn('mx-1 my-1 h-px bg-border/80', className)}
      data-slot="command-separator"
      role="separator"
      {...props}
    />
  )
}

function CommandItem({
  children,
  className,
  disabled = false,
  onClick,
  onPointerMove,
  onSelect,
  value,
  ...props
}: Omit<React.ComponentProps<'div'>, 'onSelect'> & {
  disabled?: boolean
  onSelect?: (value: string) => void
  value: string
}) {
  const ctx = useCommandContext('CommandItem')
  const { registerItem } = ctx
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect

  const matchesFilter = !ctx.shouldFilter
    || !ctx.search.trim()
    || value.toLowerCase().includes(ctx.search.trim().toLowerCase())

  useEffect(() => {
    if (!matchesFilter) return
    return registerItem({
      disabled,
      onSelect: val => onSelectRef.current?.(val),
      value,
    })
  }, [disabled, matchesFilter, registerItem, value])

  if (!matchesFilter) return null

  const isSelected = !disabled && ctx.activeValue === value

  return (
    <div
      aria-disabled={disabled || undefined}
      aria-selected={isSelected}
      className={cn(
        'relative flex cursor-default items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-sm outline-hidden select-none transition-colors data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4 [&_svg:not([class*=text-])]:text-muted-foreground',
        className,
      )}
      data-disabled={disabled ? 'true' : undefined}
      data-selected={isSelected ? 'true' : undefined}
      data-slot="command-item"
      data-value={value}
      id={ctx.getItemId(value)}
      onClick={(event) => {
        onClick?.(event)
        if (!disabled && !event.defaultPrevented) {
          ctx.selectItem(value)
        }
      }}
      onPointerMove={(event) => {
        onPointerMove?.(event)
        if (!disabled && ctx.activeValue !== value) {
          ctx.setSelectedValue(value)
        }
      }}
      role="option"
      {...props}
    >
      {children}
    </div>
  )
}

function CommandShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      className={cn('ml-auto font-mono text-[11px] tracking-widest text-muted-foreground', className)}
      data-slot="command-shortcut"
      {...props}
    />
  )
}

export {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
}
