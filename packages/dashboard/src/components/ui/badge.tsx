import type { VariantProps } from 'class-variance-authority'
import type * as React from 'react'
import {
  type BadgeTone,
  Badge as JuiceBadge,
  type BadgeVariant as JuiceBadgeVariant,
  renderSlottedElement,
} from '@tokenroll/juice/primitives'
import { badgeVariants } from '@/components/ui/badge-variants'
import { cn } from '@/lib/utils'

type DashboardBadgeVariant = NonNullable<VariantProps<typeof badgeVariants>['variant']>

const JUICE_TONE_MAP: Record<DashboardBadgeVariant, BadgeTone> = {
  default: 'neutral',
  secondary: 'neutral',
  destructive: 'danger',
  outline: 'neutral',
  ghost: 'neutral',
  link: 'neutral',
  signal: 'signal',
  ok: 'ok',
  warn: 'warn',
  info: 'info',
}

const JUICE_VARIANT_MAP: Record<DashboardBadgeVariant, JuiceBadgeVariant> = {
  default: 'soft',
  secondary: 'soft',
  destructive: 'soft',
  outline: 'outline',
  ghost: 'soft',
  link: 'soft',
  signal: 'soft',
  ok: 'soft',
  warn: 'soft',
  info: 'soft',
}

function Badge({
  asChild = false,
  children,
  className,
  variant = 'default',
  ...props
}: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const resolvedVariant: DashboardBadgeVariant = variant ?? 'default'
  const classes = cn(badgeVariants({ variant: resolvedVariant }), className)

  if (asChild && children) {
    return renderSlottedElement(
      children as React.ReactElement,
      {
        ...props,
        'className': classes,
        'data-slot': 'badge',
        'data-tone': JUICE_TONE_MAP[resolvedVariant],
        'data-variant': resolvedVariant,
      },
      undefined,
      { asChild: true },
    )
  }

  return (
    <JuiceBadge
      className={classes}
      data-slot="badge"
      data-variant={resolvedVariant}
      tone={JUICE_TONE_MAP[resolvedVariant]}
      variant={JUICE_VARIANT_MAP[resolvedVariant]}
      {...props}
    >
      {children}
    </JuiceBadge>
  )
}

export { Badge }
