import type { ReactNode } from 'react'

interface Props {
  title: string
  description?: string
  action?: ReactNode
}

/** Centered empty-state placeholder with optional CTA. */
export function EmptyState({ title, description, action }: Props) {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-8 text-center">
      <div className="text-[18px] font-semibold tracking-[-0.02em] text-[var(--color-text-base)]">
        {title}
      </div>
      {description && (
        <div className="max-w-sm text-[14px] leading-relaxed text-[var(--color-text-faint)]">
          {description}
        </div>
      )}
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}
