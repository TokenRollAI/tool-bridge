import type * as React from 'react'
import { Sheet as JuiceSheet } from '@tokenroll/juice/primitives'
import { XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

function Sheet({ ...props }: React.ComponentProps<typeof JuiceSheet.Root>) {
  return <JuiceSheet.Root {...props} />
}

function SheetTrigger({ ...props }: React.ComponentProps<typeof JuiceSheet.Trigger>) {
  return <JuiceSheet.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetPortal({ ...props }: React.ComponentProps<typeof JuiceSheet.Portal>) {
  return <JuiceSheet.Portal {...props} />
}

function SheetClose({ ...props }: React.ComponentProps<typeof JuiceSheet.Close>) {
  return <JuiceSheet.Close data-slot="sheet-close" {...props} />
}

function SheetOverlay({
  className,
  ...props
}: React.ComponentProps<typeof JuiceSheet.Overlay>) {
  return (
    <JuiceSheet.Overlay
      className={cn('bg-scrim backdrop-blur-[3px]', className)}
      data-slot="sheet-overlay"
      {...props}
    />
  )
}

function SheetContent({
  children,
  className,
  showCloseButton = true,
  side = 'right',
  ...props
}: React.ComponentProps<typeof JuiceSheet.Content> & {
  showCloseButton?: boolean
}) {
  return (
    <SheetPortal>
      <SheetOverlay />
      <JuiceSheet.Content
        className={cn(
          'tb-pop flex flex-col gap-0 border-border/60 p-0 outline-none',
          side === 'right' && 'w-full max-w-xl border-l',
          side === 'left' && 'w-full max-w-sm border-r',
          className,
        )}
        data-slot="sheet-content"
        side={side}
        {...props}
      >
        {children}
        {showCloseButton && (
          <JuiceSheet.Close asChild>
            <Button
              aria-label="关闭"
              className="absolute top-3.5 right-3.5 z-10 size-8 rounded-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
              data-slot="sheet-close"
              size="icon-sm"
              variant="ghost"
            >
              <XIcon className="size-4" />
              <span className="sr-only">关闭</span>
            </Button>
          </JuiceSheet.Close>
        )}
      </JuiceSheet.Content>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<typeof JuiceSheet.Header>) {
  return (
    <JuiceSheet.Header
      className={cn('shrink-0 border-b border-border/70 px-6 py-4 pr-12 text-left', className)}
      data-slot="sheet-header"
      {...props}
    />
  )
}

function SheetBody({ className, ...props }: React.ComponentProps<typeof JuiceSheet.Body>) {
  return (
    <JuiceSheet.Body
      className={cn('min-h-0 flex-1 overflow-y-auto px-6 py-5', className)}
      data-slot="sheet-body"
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<typeof JuiceSheet.Footer>) {
  return (
    <JuiceSheet.Footer
      className={cn('flex shrink-0 flex-col-reverse gap-2 border-t border-border/70 px-6 py-4 sm:flex-row sm:justify-end', className)}
      data-slot="sheet-footer"
      {...props}
    />
  )
}

function SheetTitle({ className, ...props }: React.ComponentProps<typeof JuiceSheet.Title>) {
  return (
    <JuiceSheet.Title
      className={cn('text-lg leading-tight font-semibold tracking-tight', className)}
      data-slot="sheet-title"
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof JuiceSheet.Description>) {
  return (
    <JuiceSheet.Description
      className={cn('text-sm leading-relaxed text-muted-foreground', className)}
      data-slot="sheet-description"
      {...props}
    />
  )
}

export {
  Sheet,
  SheetBody,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetOverlay,
  SheetPortal,
  SheetTitle,
  SheetTrigger,
}
