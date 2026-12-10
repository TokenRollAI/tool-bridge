import type { ButtonSize as JuiceButtonSize, ButtonVariant as JuiceButtonVariant } from '@tokenroll/juice/primitives'
import { cva } from 'class-variance-authority'

export type ButtonVariant = 'default' | 'destructive' | 'outline' | 'secondary' | 'ghost' | 'link' | 'signal'
export type ButtonSize = 'default' | 'xs' | 'sm' | 'lg' | 'icon' | 'icon-xs' | 'icon-sm' | 'icon-lg'

export const JUICE_VARIANT_MAP: Record<ButtonVariant, JuiceButtonVariant> = {
  default: 'primary',
  destructive: 'danger',
  outline: 'outline',
  secondary: 'secondary',
  ghost: 'ghost',
  link: 'link',
  signal: 'signal',
}

export const JUICE_SIZE_MAP: Record<ButtonSize, JuiceButtonSize> = {
  'default': 'md',
  'xs': 'xs',
  'sm': 'sm',
  'lg': 'lg',
  'icon': 'icon',
  'icon-xs': 'icon-xs',
  'icon-sm': 'icon-sm',
  'icon-lg': 'icon-lg',
}

export const buttonVariants = cva(
  'touch-manipulation [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: '',
        destructive: '',
        outline: '',
        secondary: '',
        ghost: '',
        link: '',
        signal: '',
      },
      size: {
        'default': '[&_svg:not([class*=size-])]:size-4',
        'xs': '[&_svg:not([class*=size-])]:size-3',
        'sm': '[&_svg:not([class*=size-])]:size-3.5',
        'lg': '[&_svg:not([class*=size-])]:size-4',
        'icon': '[&_svg:not([class*=size-])]:size-4',
        'icon-xs': '[&_svg:not([class*=size-])]:size-3',
        'icon-sm': '[&_svg:not([class*=size-])]:size-[15px]',
        'icon-lg': '[&_svg:not([class*=size-])]:size-4',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)
