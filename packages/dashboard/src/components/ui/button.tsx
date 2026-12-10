import type * as React from 'react'
import { Button as JuiceButton } from '@tokenroll/juice/primitives'
import {
  type ButtonSize,
  type ButtonVariant,
  buttonVariants,
  JUICE_SIZE_MAP,
  JUICE_VARIANT_MAP,
} from '@/components/ui/button-variants'
import { cn } from '@/lib/utils'

type ButtonProps = Omit<React.ComponentProps<'button'>, 'color'> & {
  asChild?: boolean
  leftIcon?: React.ReactNode
  loading?: boolean
  rightIcon?: React.ReactNode
  size?: ButtonSize
  variant?: ButtonVariant
}

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  type,
  ref,
  ...props
}: ButtonProps) {
  return (
    <JuiceButton
      asChild={asChild}
      className={cn(buttonVariants({ variant, size }), className)}
      data-size={size}
      data-slot="button"
      data-variant={JUICE_VARIANT_MAP[variant]}
      ref={ref}
      size={JUICE_SIZE_MAP[size]}
      sound={false}
      type={type}
      variant={JUICE_VARIANT_MAP[variant]}
      {...props}
    />
  )
}

export { Button }
