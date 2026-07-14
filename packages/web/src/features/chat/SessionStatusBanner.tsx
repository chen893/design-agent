import type { ChatSession, EndedReason } from '../../types'
import { isFailureEndedReason } from '../../types'

type BannerTone = 'neutral' | 'warning' | 'danger' | null

function bannerForSession(session: ChatSession | null): {
  tone: BannerTone
  title: string
  detail?: string
} | null {
  if (!session || session.status === 'running') return null
  const reason = session.endedReason as EndedReason | undefined
  if (!reason || reason === 'success') return null

  const rawDetail = session.endedMessage?.trim()
  const detailOr = (title: string, fallback?: string) => {
    const d = rawDetail || fallback
    if (!d || d === title) return undefined
    return d
  }

  if (reason === 'user_stop') {
    // 标题已足够；避免「已停止」+「已停止执行」叠文
    return { tone: 'neutral', title: '已停止' }
  }
  if (reason === 'shutdown') {
    return {
      tone: 'warning',
      title: '运行被中断',
      detail: detailOr('运行被中断', '服务关闭时任务未完成'),
    }
  }
  if (reason === 'zombie_healed') {
    return {
      tone: 'warning',
      title: '上次异常中断',
      detail: detailOr('上次异常中断', '服务重启后已恢复为空闲'),
    }
  }
  if (isFailureEndedReason(reason)) {
    const title = reason === 'watchdog' ? '长时间无进展已停止' : '执行失败'
    return {
      tone: 'danger',
      title,
      detail: detailOr(title),
    }
  }
  return null
}

const TONE_CLASS: Record<Exclude<BannerTone, null>, string> = {
  neutral: 'border-[var(--alpha-dark-8)] bg-[var(--alpha-dark-2)] text-[var(--color-text-secondary)]',
  warning: 'border-[var(--color-state-warning-border,var(--alpha-dark-8))] bg-[var(--alpha-dark-2)] text-[var(--color-text-primary)]',
  danger: 'border-[var(--color-state-danger-fg)]/30 bg-[var(--color-state-danger-fg)]/8 text-[var(--color-state-danger-fg)]',
}

export function SessionStatusBanner({
  session,
  onDismiss,
  onRetryFocus,
}: {
  session: ChatSession | null
  onDismiss?: () => void
  onRetryFocus?: () => void
}) {
  const banner = bannerForSession(session)
  if (!banner || !banner.tone) return null

  return (
    <div
      role="status"
      className={`mx-4 mt-3 flex items-start gap-3 rounded-lg border px-3 py-2 text-sm ${TONE_CLASS[banner.tone]}`}
    >
      <div className="min-w-0 flex-1">
        <p className="font-medium">{banner.title}</p>
        {banner.detail ? (
          <p className="mt-0.5 truncate text-xs opacity-80">{banner.detail}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {banner.tone === 'danger' && onRetryFocus ? (
          <button
            type="button"
            onClick={onRetryFocus}
            className="text-xs underline-offset-2 hover:underline"
          >
            继续对话
          </button>
        ) : null}
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            className="text-xs opacity-70 hover:opacity-100"
            aria-label="关闭提示"
          >
            关闭
          </button>
        ) : null}
      </div>
    </div>
  )
}
