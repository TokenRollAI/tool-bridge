import type * as React from 'react'
import {
  composeRefs,
  Dialog as JuiceDialog,
  renderSlottedElement,
  useControllableState,
} from '@tokenroll/juice/primitives'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from 'react'
import { XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface OutsideHandlers {
  onInteractOutside?: (event: Event) => void
  onPointerDownOutside?: (event: Event) => void
}

interface DialogGuardContextValue {
  contentRef: React.RefObject<HTMLDivElement | null>
  handlersRef: React.RefObject<OutsideHandlers>
}

const DialogGuardContext = createContext<DialogGuardContextValue | null>(null)

const PORTALLED_FLOATING_SELECTOR = [
  '[data-slot="select-content"]',
  '[data-slot="dropdown-menu-content"]',
  '[data-slot="dropdown-menu-sub-content"]',
  '.j-select-content',
  '.j-menu-content',
  '.j-popover-content',
].join(', ')

function isInsidePortalledFloatingLayer(path: EventTarget[]): boolean {
  return path.some(node => node instanceof Element && node.matches(PORTALLED_FLOATING_SELECTOR))
}

function Dialog({
  defaultOpen = false,
  onOpenChange,
  open,
  ...props
}: React.ComponentProps<typeof JuiceDialog.Root>) {
  const contentRef = useRef<HTMLDivElement | null>(null)
  const handlersRef = useRef<OutsideHandlers>({})
  const blockNextCloseRef = useRef(false)
  const [currentOpen, setCurrentOpen] = useControllableState({
    defaultValue: defaultOpen,
    onChange: onOpenChange,
    value: open,
  })

  useEffect(() => {
    const onCaptureClick = (event: MouseEvent) => {
      const content = contentRef.current
      if (!content) {
        blockNextCloseRef.current = false
        return
      }
      const path = event.composedPath()
      if (path.includes(content)) {
        blockNextCloseRef.current = false
        return
      }
      if (isInsidePortalledFloatingLayer(path)) {
        blockNextCloseRef.current = true
        return
      }
      const { onInteractOutside, onPointerDownOutside } = handlersRef.current
      if (!onInteractOutside && !onPointerDownOutside) {
        blockNextCloseRef.current = false
        return
      }
      const guardEvent = new Event('pointerdownoutside', { cancelable: true })
      onPointerDownOutside?.(guardEvent)
      onInteractOutside?.(guardEvent)
      blockNextCloseRef.current = guardEvent.defaultPrevented
    }
    document.addEventListener('click', onCaptureClick, true)
    return () => document.removeEventListener('click', onCaptureClick, true)
  }, [])

  const handleOpenChange = useCallback((next: boolean) => {
    if (!next && blockNextCloseRef.current) {
      blockNextCloseRef.current = false
      return
    }
    blockNextCloseRef.current = false
    setCurrentOpen(next)
  }, [setCurrentOpen])

  const guard = useMemo<DialogGuardContextValue>(
    () => ({ contentRef, handlersRef }),
    [],
  )

  return (
    <DialogGuardContext.Provider value={guard}>
      <JuiceDialog.Root onOpenChange={handleOpenChange} open={currentOpen} {...props} />
    </DialogGuardContext.Provider>
  )
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof JuiceDialog.Trigger>) {
  return <JuiceDialog.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: React.ComponentProps<typeof JuiceDialog.Portal>) {
  return <JuiceDialog.Portal {...props} />
}

function DialogClose({ ...props }: React.ComponentProps<typeof JuiceDialog.Close>) {
  return <JuiceDialog.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof JuiceDialog.Overlay>) {
  return (
    <JuiceDialog.Overlay
      className={cn('bg-scrim backdrop-blur-[3px]', className)}
      data-slot="dialog-overlay"
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  onInteractOutside,
  onPointerDownOutside,
  ref,
  showCloseButton = true,
  ...props
}: React.ComponentProps<typeof JuiceDialog.Content> & {
  onInteractOutside?: (event: Event) => void
  onPointerDownOutside?: (event: Event) => void
  showCloseButton?: boolean
}) {
  const guard = useContext(DialogGuardContext)

  useEffect(() => {
    if (!guard) return
    guard.handlersRef.current = { onInteractOutside, onPointerDownOutside }
    return () => {
      guard.handlersRef.current = {}
    }
  }, [guard, onInteractOutside, onPointerDownOutside])

  return (
    <DialogPortal>
      <DialogOverlay />
      <JuiceDialog.Content
        className={cn(
          'tb-pop grid w-full max-h-[calc(100%_-_2rem)] max-w-[calc(100%_-_2rem)] gap-4 rounded-[20px] border border-border/60 p-6 outline-none sm:max-w-lg',
          className,
        )}
        data-slot="dialog-content"
        ref={guard ? composeRefs(guard.contentRef, ref) : ref}
        {...props}
      >
        {children}
        {showCloseButton && (
          <JuiceDialog.Close asChild>
            <Button
              aria-label="关闭"
              className="absolute top-4 right-4 size-8 rounded-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
              data-slot="dialog-close"
              size="icon-sm"
              variant="ghost"
            >
              <XIcon className="size-4" />
              <span className="sr-only">关闭</span>
            </Button>
          </JuiceDialog.Close>
        )}
      </JuiceDialog.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<typeof JuiceDialog.Header>) {
  return (
    <JuiceDialog.Header
      className={cn('flex flex-col gap-1.5 text-center sm:text-left', className)}
      data-slot="dialog-header"
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<typeof JuiceDialog.Footer> & {
  showCloseButton?: boolean
}) {
  return (
    <JuiceDialog.Footer
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      data-slot="dialog-footer"
      {...props}
    >
      {children}
      {showCloseButton && (
        <JuiceDialog.Close asChild>
          <Button variant="outline">关闭</Button>
        </JuiceDialog.Close>
      )}
    </JuiceDialog.Footer>
  )
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof JuiceDialog.Title>) {
  return (
    <JuiceDialog.Title
      className={cn('text-lg leading-tight font-semibold tracking-tight', className)}
      data-slot="dialog-title"
      {...props}
    />
  )
}

function DialogDescription({
  asChild = false,
  children,
  className,
  ...props
}: React.ComponentProps<typeof JuiceDialog.Description> & { asChild?: boolean }) {
  const classes = cn('j-dialog-description text-sm leading-relaxed text-muted-foreground', className)
  if (asChild && children) {
    return renderSlottedElement(
      children as React.ReactElement,
      { ...props, 'className': classes, 'data-slot': 'dialog-description' },
      undefined,
      { asChild: true },
    )
  }

  return (
    <JuiceDialog.Description
      className={classes}
      data-slot="dialog-description"
      {...props}
    >
      {children}
    </JuiceDialog.Description>
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
