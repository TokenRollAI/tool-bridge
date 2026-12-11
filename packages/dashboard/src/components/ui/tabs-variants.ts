import { cva } from 'class-variance-authority'

export const tabsListVariants = cva(
  'group/tabs-list',
  {
    variants: {
      variant: {
        default: '',
        line: '',
        pill: '',
      },
    },
    defaultVariants: {
      variant: 'pill',
    },
  },
)
