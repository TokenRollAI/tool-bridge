import type * as React from 'react'
import {
  Card as JuiceCard,
  Surface as JuiceSurface,
  type SurfaceProps,
} from '@tokenroll/juice/primitives'
import { cn } from '@/lib/utils'

function Surface({
  className,
  padding = 'none',
  variant = 'slab',
  ...props
}: SurfaceProps) {
  return (
    <JuiceSurface
      className={cn(className)}
      data-slot="surface"
      padding={padding}
      variant={variant}
      {...props}
    />
  )
}

function Card({
  className,
  padding = 'none',
  variant = 'slab',
  ...props
}: React.ComponentProps<typeof JuiceCard.Root>) {
  return (
    <JuiceCard.Root
      className={cn(className)}
      data-slot="card"
      padding={padding}
      variant={variant}
      {...props}
    />
  )
}

function CardHeader({ className, ...props }: React.ComponentProps<typeof JuiceCard.Header>) {
  return <JuiceCard.Header className={cn(className)} data-slot="card-header" {...props} />
}

function CardTitle({ className, ...props }: React.ComponentProps<typeof JuiceCard.Title>) {
  return <JuiceCard.Title className={cn(className)} data-slot="card-title" {...props} />
}

function CardDescription({
  className,
  ...props
}: React.ComponentProps<typeof JuiceCard.Description>) {
  return <JuiceCard.Description className={cn(className)} data-slot="card-description" {...props} />
}

function CardBody({ className, ...props }: React.ComponentProps<typeof JuiceCard.Body>) {
  return <JuiceCard.Body className={cn(className)} data-slot="card-body" {...props} />
}

function CardFooter({ className, ...props }: React.ComponentProps<typeof JuiceCard.Footer>) {
  return <JuiceCard.Footer className={cn(className)} data-slot="card-footer" {...props} />
}

export {
  Card,
  CardBody,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Surface,
}
