import { useEffect, useState } from 'react'
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react'
import type { ActiveRunStatus } from '../../types'
import { describeRunStatus, type RuntimeConnection } from './run-status-presentation'

export function RunStatusBar({
  runStatus,
  runtimeConnection,
}: {
  runStatus: ActiveRunStatus | null
  runtimeConnection: RuntimeConnection
}) {
  const [now, setNow] = useState(Date.now)
  const needsClock = runStatus?.status.phase === 'retrying'
    || runStatus?.status.phase === 'stalled'

  useEffect(() => {
    if (!needsClock) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [needsClock, runStatus?.updatedAt])

  const presentation = describeRunStatus({ runStatus, runtimeConnection, now })
  if (!presentation) return null

  const warning = presentation.tone === 'warning'
  const reconnecting = runtimeConnection === 'reconnecting'
  const Icon = warning ? (reconnecting ? RefreshCw : AlertTriangle) : Loader2
  return (
    <div
      role="status"
      aria-live={warning ? 'polite' : 'off'}
      className={`flex min-h-8 shrink-0 items-center gap-2 border-b px-4 py-1.5 text-[11px] sm:px-6 ${
        warning
          ? 'border-[var(--color-state-warning-fg)]/15 bg-[var(--color-state-warning-bg)] text-[var(--color-state-warning-fg)]'
          : 'border-[var(--color-border-muted)] bg-[var(--color-bg-layer-1)] text-[var(--color-text-muted)]'
      }`}
    >
      <Icon
        size={13}
        className={warning && !reconnecting ? '' : 'animate-spin motion-reduce:animate-none'}
        aria-hidden="true"
      />
      <span className="shrink-0 font-medium">{presentation.label}</span>
      {presentation.detail ? (
        <span className="min-w-0 truncate opacity-80">{presentation.detail}</span>
      ) : null}
    </div>
  )
}
