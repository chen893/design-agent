import { useEffect, useRef } from 'react'
import { Loader2 } from 'lucide-react'

export type ConfirmDialogProps = {
  open: boolean
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  /** 危险操作：确认按钮用危险色 */
  danger?: boolean
  confirming?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/** 应用内确认弹窗（替代 window.confirm） */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  confirming = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const confirmBtnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const timer = setTimeout(() => confirmBtnRef.current?.focus(), 0)
    return () => clearTimeout(timer)
  }, [open])

  if (!open) return null

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape' && !confirming) {
      e.preventDefault()
      onCancel()
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-desc"
      onKeyDown={handleKeyDown}
    >
      <div
        className="absolute inset-0 bg-[var(--alpha-dark-40)] backdrop-blur-sm"
        onClick={confirming ? undefined : onCancel}
        aria-hidden="true"
        data-component="dialog-overlay"
      />
      <div
        ref={dialogRef}
        tabIndex={-1}
        data-component="dialog"
        className="relative w-full max-w-sm overflow-hidden outline-none"
      >
        <div className="px-5 pt-5 pb-2">
          <h2 id="confirm-dialog-title" className="text-[15px] font-semibold text-[var(--color-text-base)]">
            {title}
          </h2>
          <p id="confirm-dialog-desc" className="mt-2 text-[13px] leading-relaxed text-[var(--color-text-muted)]">
            {message}
          </p>
        </div>
        <div className="flex items-center justify-end gap-2 px-5 py-4">
          <button
            type="button"
            onClick={onCancel}
            disabled={confirming}
            className="rounded-md px-3 py-1.5 text-[13px] font-medium text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg-layer-2)] hover:text-[var(--color-text-base)] disabled:opacity-40"
          >
            {cancelLabel}
          </button>
          <button
            ref={confirmBtnRef}
            type="button"
            onClick={onConfirm}
            disabled={confirming}
            className={`inline-flex items-center gap-1.5 rounded-[var(--radius-md)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--color-text-inverse)] shadow-[var(--elevation-button-contrast)] transition-[background,box-shadow] duration-200 ease-out hover:shadow-[var(--elevation-button-contrast-hover)] disabled:opacity-50 ${
              danger
                ? 'bg-[var(--color-state-danger-fg)]'
                : 'bg-[var(--color-bg-accent)]'
            }`}
          >
            {confirming && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
