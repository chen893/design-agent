import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '../lib/cn.js'

export const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--radius-md)] text-[13px] font-medium leading-5 tracking-normal transition-[background,box-shadow,color,opacity] duration-200 ease-out select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        neutral: 'bg-[var(--color-bg-button)] text-[var(--color-text-base)] shadow-[var(--elevation-button)] hover:bg-[var(--color-bg-layer-2)]',
        contrast: 'bg-[var(--color-bg-contrast)] text-[var(--color-text-contrast)] shadow-[var(--elevation-button-contrast)] hover:shadow-[var(--elevation-button-contrast-hover)]',
        accent: 'bg-[var(--color-accent)] text-[var(--color-accent-fg)] shadow-[var(--elevation-accent)] hover:bg-[var(--color-accent-hover)] hover:shadow-[var(--elevation-accent-hover)]',
        destructive: 'bg-[var(--color-state-danger-fg)] text-white shadow-[var(--elevation-button-contrast)] hover:opacity-90',
        outline: 'bg-transparent text-[var(--color-text-base)] shadow-[inset_0_0_0_0.5px_var(--color-border-muted)] hover:bg-[var(--alpha-dark-4)]',
        ghost: 'bg-transparent text-[var(--color-text-base)] hover:bg-[var(--alpha-dark-4)]',
        'ghost-muted': 'bg-transparent text-[var(--color-text-muted)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]',
      },
      size: {
        small: 'h-6 rounded-[var(--radius-sm)] px-2.5',
        normal: 'h-7 px-3',
        large: 'h-9 rounded-[var(--radius-lg)] px-4',
        icon: 'size-7 p-0',
      },
    },
    defaultVariants: {
      variant: 'neutral',
      size: 'normal',
    },
  },
)

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & {
  asChild?: boolean
}) {
  const Component = asChild ? Slot : 'button'
  return (
    <Component
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}
