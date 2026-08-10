import type { ComponentProps } from 'react'
import { cn } from '../lib/cn.js'

export function Input({ className, type = 'text', ...props }: ComponentProps<'input'>) {
  return (
    <input
      data-slot="input"
      type={type}
      className={cn(
        'h-8 w-full min-w-0 rounded-[var(--radius-md)] border border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-2.5 text-[13px] tracking-normal text-[var(--color-text-base)] shadow-[var(--elevation-button)] outline-none transition-[border-color,box-shadow] placeholder:text-[var(--color-text-faint)] focus-visible:border-[var(--color-border-focus)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]/20 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}
