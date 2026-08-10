import { useEffect, useRef, useState } from 'react'
import { Brain, ChevronDown, ChevronRight, Loader2 } from 'lucide-react'
import { AsyncMarkdownBody } from '../AsyncMarkdownBody.js'

/**
 * 思考块：默认折叠；流式时 shimmer「思考中…」；结束后「思考了 Ns」。
 * 优先用 part 上持久化的 startedAt/endedAt（刷新后仍可读）；否则用本地计时。
 */
export function ThinkingBlock({
  text,
  streaming,
  startedAt,
  endedAt,
}: {
  text: string
  streaming?: boolean
  startedAt?: number
  endedAt?: number
}) {
  const [open, setOpen] = useState(false)
  const isThinking = streaming === true
  const startRef = useRef<number | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [liveElapsedSec, setLiveElapsedSec] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!isThinking) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [isThinking])

  useEffect(() => {
    if (isThinking) {
      if (startRef.current === null) {
        startRef.current = startedAt ?? Date.now()
      }
      setLiveElapsedSec(null)
    } else if (startRef.current !== null) {
      const end = endedAt ?? Date.now()
      setLiveElapsedSec(Math.max(1, Math.round((end - startRef.current) / 1000)))
      startRef.current = null
    }
  }, [isThinking, startedAt, endedAt])

  // 展开且仍在流式时，跟滚到底部
  useEffect(() => {
    if (!open || !isThinking) return
    const el = bodyRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [open, isThinking, text])

  const persistedSec =
    startedAt != null && endedAt != null && endedAt >= startedAt
      ? Math.max(1, Math.round((endedAt - startedAt) / 1000))
      : null

  const liveRunningSec =
    isThinking && startRef.current != null
      ? Math.max(1, Math.round((now - startRef.current) / 1000))
      : null

  // 持久化耗时优先；本地计时次之。不足 2s 的假 1s 不展示（整块下发时常见）
  const displaySec = isThinking
    ? liveRunningSec
    : (persistedSec ?? liveElapsedSec)

  const label = isThinking
    ? (displaySec != null && displaySec >= 2 ? `思考中… ${displaySec}s` : '思考中…')
    : displaySec != null && displaySec >= 2
      ? `思考了 ${displaySec}s`
      : '已思考'

  return (
    <div className="thinking-block" data-component="thinking-block">
      <button
        type="button"
        className="thinking-toggle"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <span
          className={`thinking-status${isThinking ? ' is-running' : open ? ' is-active' : ''}`}
          aria-hidden
        >
          {isThinking
            ? <Loader2 size={12} className="animate-spin" />
            : <Brain size={12} />}
        </span>
        <span className={`thinking-label${isThinking ? ' shimmer-text' : ''}`}>
          {label}
        </span>
        <span className="thinking-chev" aria-hidden>
          {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        </span>
      </button>
      <div
        className={`accordion-collapsible${open ? ' open' : ''}`}
        aria-hidden={!open}
      >
        <div className="accordion-collapsible-inner">
          <div ref={bodyRef} className="thinking-body">
            <AsyncMarkdownBody text={text} />
            {isThinking && open && <span className="stream-caret" aria-hidden />}
          </div>
        </div>
      </div>
    </div>
  )
}
