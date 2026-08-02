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
    const title = reason === 'watchdog'
      ? '长时间无进展已停止'
      : reason === 'tool_loop'
        ? '工具连续失败，已停止'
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
  onCompose,
}: {
  session: ChatSession | null
  onDismiss?: () => void
  onRetry?: () => void
  onCompose?: () => void
}) {
  const banner = bannerForSession(session)
  if (!banner || !banner.tone) return null
  const needsAdjustedInput = session?.endedReason === 'tool_loop'
  const action = needsAdjustedInput ? onCompose : onRetry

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
        {banner.tone === 'danger' && action ? (
          <button
            type="button"
            onClick={action}
            className="text-[12px] text-[var(--color-text-base)] underline-offset-2 hover:underline"
          >
            {needsAdjustedInput ? '输入调整' : '继续完成'}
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
