import { useEffect, useState } from 'react'
import { CheckCircle2, AlertCircle, Info, X, ChevronDown, ChevronUp, Copy, Check } from 'lucide-react'

interface Props {
  type: 'error' | 'success' | 'info'
  message: string
  detail?: string
  onClose: () => void
}

export function Toast({ type, message, detail, onClose }: Props) {
  const [visible, setVisible] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => setVisible(true), 10)
    return () => clearTimeout(t)
  }, [])

  // 自动关闭时间：错误时延长到 10s，让用户有足够时间查看
  // 展开详情时暂停自动关闭，让用户阅读详情
  useEffect(() => {
    if (expanded) return  // 展开时不自动关闭
    const t = setTimeout(onClose, type === 'error' ? 10000 : 4000)
    return () => clearTimeout(t)
  }, [type, onClose, expanded])

  // 复制错误日志（详情）到剪贴板，方便用户反馈/排查
  const handleCopyDetail = async () => {
    const text = detail || ''
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // 兜底：临时 textarea + execCommand（部分浏览器/非安全上下文不支持 Clipboard API）
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      try { document.execCommand('copy') } catch {}
      document.body.removeChild(ta)
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const config = {
    error: { icon: AlertCircle, color: 'var(--color-state-danger-fg)', bg: 'var(--color-state-danger-bg)' },
    success: { icon: CheckCircle2, color: 'var(--color-state-success-fg)', bg: 'var(--color-state-success-bg)' },
    info: { icon: Info, color: 'var(--color-state-info-fg)', bg: 'var(--color-state-info-bg)' },
  }[type]

  const Icon = config.icon
  const hasDetail = detail && detail.trim().length > 0 && detail !== message

  return (
    <div
      role="status"
      aria-live="polite"
      data-component="toast"
      className={`fixed bottom-6 right-6 z-50 flex items-start gap-3 rounded-[var(--radius-xl)] border border-[var(--color-border-base)] px-4 py-3 shadow-[var(--elevation-floating)] transition-[transform,opacity] ${
        visible ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'
      }`}
      style={{ backgroundColor: config.bg, minWidth: '300px', maxWidth: '480px' }}
    >
      <Icon size={16} className="mt-0.5 shrink-0" style={{ color: config.color }} aria-hidden="true" />
      <div className="flex-1 min-w-0">
        <div className="text-[13px] leading-relaxed break-words" style={{ color: config.color }}>
          {message}
        </div>
        {hasDetail && (
          <div className="mt-1">
            <div className="flex items-center gap-3">
              <button
                onClick={() => setExpanded(!expanded)}
                className="flex items-center gap-1 text-[12px] opacity-70 hover:opacity-100"
                style={{ color: config.color }}
                aria-expanded={expanded}
                aria-controls="toast-detail"
              >
                {expanded ? <ChevronUp size={11} aria-hidden="true" /> : <ChevronDown size={11} aria-hidden="true" />}
                {expanded ? '收起详情' : '查看详情'}
              </button>
              <button
                onClick={handleCopyDetail}
                className="flex items-center gap-1 text-[12px] opacity-70 hover:opacity-100"
                style={{ color: config.color }}
                aria-label="复制错误日志"
              >
                {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                {copied ? '已复制' : '复制日志'}
              </button>
            </div>
            {expanded && (
              <pre
                id="toast-detail"
                className="mt-1 max-h-48 overflow-auto rounded-md bg-[var(--alpha-dark-4)] p-2 text-[11px] leading-relaxed whitespace-pre-wrap break-all"
                style={{ color: config.color }}
              >
                {detail}
              </pre>
            )}
          </div>
        )}
      </div>
      <button
        onClick={onClose}
        className="rounded p-0.5 opacity-50 transition-opacity hover:opacity-100 shrink-0"
        style={{ color: config.color }}
        aria-label="关闭通知"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  )
}
