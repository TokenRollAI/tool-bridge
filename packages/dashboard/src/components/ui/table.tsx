import type * as React from 'react'
import { Table as JuiceTable } from '@tokenroll/juice/primitives'
import { cn } from '@/lib/utils'

function Table({ className, ...props }: React.ComponentProps<typeof JuiceTable.Root>) {
  return (
    <div className="relative w-full overflow-x-auto" data-slot="table-container">
      <JuiceTable.Root
        className={cn('w-full caption-bottom text-sm tabular-nums', className)}
        data-slot="table"
        {...props}
      />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<typeof JuiceTable.Header>) {
  return (
    <JuiceTable.Header
      className={cn(
        'sticky top-0 z-10 bg-card/95 backdrop-blur-sm [&_tr]:border-b [&_tr]:border-border/80',
        className,
      )}
      data-slot="table-header"
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<typeof JuiceTable.Body>) {
  return (
    <JuiceTable.Body
      className={cn('[&_tr:last-child]:border-0', className)}
      data-slot="table-body"
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<typeof JuiceTable.Footer>) {
  return (
    <JuiceTable.Footer
      className={cn('border-t bg-[var(--juice-w4)] font-medium [&>tr]:last:border-b-0', className)}
      data-slot="table-footer"
      {...props}
    />
  )
}

function TableRow({ className, ...props }: React.ComponentProps<typeof JuiceTable.Row>) {
  return (
    <JuiceTable.Row
      className={cn(
        'border-b border-border/60 transition-colors hover:bg-[var(--juice-w4)] focus-within:bg-[var(--juice-w4)] has-aria-expanded:bg-[var(--juice-w6)] data-[state=selected]:bg-[var(--juice-w6)]',
        className,
      )}
      data-slot="table-row"
      {...props}
    />
  )
}

function TableHead({ className, ...props }: React.ComponentProps<typeof JuiceTable.Head>) {
  return (
    <JuiceTable.Head
      className={cn(
        'h-10 px-4 text-left align-middle font-mono text-[10.5px] font-medium tracking-[0.06em] whitespace-nowrap text-muted-foreground uppercase [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]',
        className,
      )}
      data-slot="table-head"
      {...props}
    />
  )
}

function TableCell({ className, ...props }: React.ComponentProps<typeof JuiceTable.Cell>) {
  return (
    <JuiceTable.Cell
      className={cn(
        'px-4 py-3 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]',
        className,
      )}
      data-slot="table-cell"
      {...props}
    />
  )
}

function TableCaption({ className, ...props }: React.ComponentProps<typeof JuiceTable.Caption>) {
  return (
    <JuiceTable.Caption
      className={cn('mt-4 text-sm text-muted-foreground', className)}
      data-slot="table-caption"
      {...props}
    />
  )
}

export { Table, TableBody, TableCaption, TableCell, TableFooter, TableHead, TableHeader, TableRow }
