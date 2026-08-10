import { useRef } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from './button.js'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './dialog.js'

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
  const confirmBtnRef = useRef<HTMLButtonElement>(null)

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !confirming) onCancel()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="max-w-sm overflow-hidden"
        onEscapeKeyDown={(event) => {
          if (confirming) event.preventDefault()
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          confirmBtnRef.current?.focus()
        }}
      >
        <DialogHeader className="px-5 pt-5 pb-2">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="mt-2">{message}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="px-5 py-4">
          <Button
            type="button"
            variant="ghost-muted"
            onClick={onCancel}
            disabled={confirming}
          >
            {cancelLabel}
          </Button>
          <Button
            ref={confirmBtnRef}
            type="button"
            variant={danger ? 'destructive' : 'contrast'}
            onClick={onConfirm}
            disabled={confirming}
            className="px-3.5"
          >
            {confirming && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
