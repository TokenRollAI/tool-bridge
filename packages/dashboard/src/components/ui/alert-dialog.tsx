import type * as React from 'react'
import { AlertDialog as JuiceAlertDialog, renderSlottedElement } from '@tokenroll/juice/primitives'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

function AlertDialog({ ...props }: React.ComponentProps<typeof JuiceAlertDialog.Root>) {
  return <JuiceAlertDialog.Root {...props} />
}

function AlertDialogTrigger({
  ...props
}: React.ComponentProps<typeof JuiceAlertDialog.Trigger>) {
  return <JuiceAlertDialog.Trigger data-slot="alert-dialog-trigger" {...props} />
}

function AlertDialogPortal({ ...props }: React.ComponentProps<typeof JuiceAlertDialog.Portal>) {
  return <JuiceAlertDialog.Portal {...props} />
}

function AlertDialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof JuiceAlertDialog.Overlay>) {
  return (
    <JuiceAlertDialog.Overlay
      className={cn('bg-scrim backdrop-blur-[3px]', className)}
      data-slot="alert-dialog-overlay"
      {...props}
    />
  )
}

function AlertDialogContent({
  className,
  size = 'default',
  ...props
}: React.ComponentProps<typeof JuiceAlertDialog.Content> & {
  size?: 'default' | 'sm'
}) {
  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <JuiceAlertDialog.Content
        className={cn(
          'tb-pop group/alert-dialog-content grid w-full max-w-[calc(100%-2rem)] gap-4 rounded-[20px] border border-border/60 p-6 data-[size=sm]:max-w-xs data-[size=default]:sm:max-w-lg',
          className,
        )}
        data-size={size}
        data-slot="alert-dialog-content"
        {...props}
      />
    </AlertDialogPortal>
  )
}

function AlertDialogHeader({
  className,
  ...props
}: React.ComponentProps<typeof JuiceAlertDialog.Header>) {
  return (
    <JuiceAlertDialog.Header
      className={cn(
        'grid grid-rows-[auto_1fr] place-items-center gap-1.5 text-center has-data-[slot=alert-dialog-media]:grid-rows-[auto_auto_1fr] has-data-[slot=alert-dialog-media]:gap-x-6 sm:group-data-[size=default]/alert-dialog-content:place-items-start sm:group-data-[size=default]/alert-dialog-content:text-left sm:group-data-[size=default]/alert-dialog-content:has-data-[slot=alert-dialog-media]:grid-rows-[auto_1fr]',
        className,
      )}
      data-slot="alert-dialog-header"
      {...props}
    />
  )
}

function AlertDialogFooter({
  className,
  ...props
}: React.ComponentProps<typeof JuiceAlertDialog.Footer>) {
  return (
    <JuiceAlertDialog.Footer
      className={cn(
        'flex flex-col-reverse gap-2 group-data-[size=sm]/alert-dialog-content:grid group-data-[size=sm]/alert-dialog-content:grid-cols-2 sm:flex-row sm:justify-end',
        className,
      )}
      data-slot="alert-dialog-footer"
      {...props}
    />
  )
}

function AlertDialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof JuiceAlertDialog.Title>) {
  return (
    <JuiceAlertDialog.Title
      className={cn(
        'text-lg font-semibold tracking-tight sm:group-data-[size=default]/alert-dialog-content:group-has-data-[slot=alert-dialog-media]/alert-dialog-content:col-start-2',
        className,
      )}
      data-slot="alert-dialog-title"
      {...props}
    />
  )
}

function AlertDialogDescription({
  asChild = false,
  children,
  className,
  ...props
}: React.ComponentProps<typeof JuiceAlertDialog.Description> & { asChild?: boolean }) {
  const classes = cn('j-dialog-description text-sm leading-relaxed text-muted-foreground', className)
  if (asChild && children) {
    return renderSlottedElement(
      children as React.ReactElement,
      { ...props, 'className': classes, 'data-slot': 'alert-dialog-description' },
      undefined,
      { asChild: true },
    )
  }

  return (
    <JuiceAlertDialog.Description
      className={classes}
      data-slot="alert-dialog-description"
      {...props}
    >
      {children}
    </JuiceAlertDialog.Description>
  )
}

function AlertDialogMedia({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'mb-2 inline-flex size-16 items-center justify-center rounded-[12px] bg-muted sm:group-data-[size=default]/alert-dialog-content:row-span-2 *:[svg:not([class*=size-])]:size-8',
        className,
      )}
      data-slot="alert-dialog-media"
      {...props}
    />
  )
}

function AlertDialogAction({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  children,
  ...props
}: React.ComponentProps<typeof JuiceAlertDialog.Action>
  & Pick<React.ComponentProps<typeof Button>, 'size' | 'variant'>) {
  if (asChild) {
    return (
      <JuiceAlertDialog.Action asChild className={className} data-slot="alert-dialog-action" {...props}>
        {children}
      </JuiceAlertDialog.Action>
    )
  }

  return (
    <JuiceAlertDialog.Action asChild>
      <Button
        className={cn(className)}
        data-slot="alert-dialog-action"
        size={size}
        variant={variant}
        {...props}
      >
        {children}
      </Button>
    </JuiceAlertDialog.Action>
  )
}

function AlertDialogCancel({
  className,
  variant = 'outline',
  size = 'default',
  asChild = false,
  children,
  ...props
}: React.ComponentProps<typeof JuiceAlertDialog.Cancel>
  & Pick<React.ComponentProps<typeof Button>, 'size' | 'variant'>) {
  if (asChild) {
    return (
      <JuiceAlertDialog.Cancel asChild className={className} data-slot="alert-dialog-cancel" {...props}>
        {children}
      </JuiceAlertDialog.Cancel>
    )
  }

  return (
    <JuiceAlertDialog.Cancel asChild>
      <Button
        className={cn(className)}
        data-slot="alert-dialog-cancel"
        size={size}
        variant={variant}
        {...props}
      >
        {children}
      </Button>
    </JuiceAlertDialog.Cancel>
  )
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
}
