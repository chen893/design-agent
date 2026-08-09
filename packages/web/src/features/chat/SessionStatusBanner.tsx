import type { ChatSession } from '../../types'

type BannerTone = 'neutral' | 'warning' | 'danger' | null

function bannerForSession(session: ChatSession | null): {
  tone: BannerTone
  title: string
  detail?: string
} | null {
  if (!session || session.activity === 'running') return null
  const result = session.lastResult
  if (!result || result.outcome === 'ok') return null

  const rawMessage = result.message?.trim()
  const detailOr = (title: string, fallback?: string) => {
    const detail = rawMessage || fallback
    return !detail || detail === title ? undefined : detail
  }

  if (result.reason === 'user_stop') {
    return { tone: 'neutral', title: '已停止' }
  }
  if (
    result.reason === 'shutdown'
    || result.reason === 'superseded'
    || result.reason === 'interrupted'
  ) {
    return {
      tone: 'warning',
      title: '运行被中断',
      detail: detailOr('运行被中断', '任务尚未完成'),
    }
  }
  if (result.reason === 'tool_loop') {
    return {
      tone: 'danger',
      title: rawMessage || '同一工具操作连续失败，本轮已停止',
    }
  }
  if (result.outcome === 'error') {
    const title = result.reason === 'watchdog'
      ? '长时间无进展已停止'
      : '执行失败'
    return {
      tone: 'danger',
      title,
      detail: detailOr(title),
    }
  }
  return null
}

const TONE_CLASS: Record<Exclude<BannerTone, null>, string> = {
  neutral: 'text-[var(--color-text-muted)]',
  warning: 'text-[var(--color-text-base)]',
  danger: 'text-[var(--color-state-danger-fg)]',
}

export function SessionStatusBanner({
  session,
  onDismiss,
  onRetry,
}: {
  session: ChatSession | null
  onDismiss?: () => void
  onRetry?: () => void
}) {
  const banner = bannerForSession(session)
  if (!banner?.tone) return null
  const action = session?.recovery ? onRetry : undefined

  return (
    <div
      role="status"
      className={`mx-4 mt-2 flex items-center gap-3 border-b border-[var(--color-border-muted)] px-1 pb-2 text-[13px] ${TONE_CLASS[banner.tone]}`}
    >
      <div className="min-w-0 flex-1">
        <p className="font-medium">{banner.title}</p>
        {banner.detail ? (
          <p className="mt-0.5 truncate text-[12px] opacity-70">{banner.detail}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-3">
        {action ? (
          <button
            type="button"
            onClick={action}
            className="text-[12px] text-[var(--color-text-base)] underline-offset-2 hover:underline"
          >
            继续完成
          </button>
        ) : null}
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            className="text-[12px] opacity-60 hover:opacity-100"
            aria-label="关闭提示"
          >
            关闭
          </button>
        ) : null}
      </div>
    </div>
  )
}
