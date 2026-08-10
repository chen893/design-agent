import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  Copy,
  Focus,
  Group,
  Maximize2,
  Minus,
  Plus,
  Redo2,
  Scan,
  Trash2,
  Undo2,
  Ungroup,
} from 'lucide-react'
import type { CanvasHistoryState } from '@design-agent/shared'
import { Button } from '../../shared/ui/button.js'

const CONTEXT_MENU_VIEWPORT_GUTTER_PX = 8

const ConfirmDialog = lazy(async () => {
  const module = await import('../../shared/ui/ConfirmDialog.js')
  return { default: module.ConfirmDialog }
})

interface SelectionActions {
  previewable: boolean
  duplicable: boolean
  groupable: boolean
  ungroupable: boolean
  archivable: boolean
  onPreview: () => void
  onDuplicate: () => void
  onGroup: () => void
  onUngroup: () => void
  onArchive: () => void
}

export function CanvasSelectionToolbar({
  count,
  busy,
  onFocus,
  ...actions
}: SelectionActions & {
  count: number
  busy: boolean
  onFocus: () => void
}) {
  return (
    <div
      className="absolute left-1/2 top-3 z-30 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center overflow-x-auto overscroll-contain border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-overlay)]"
      role="toolbar"
      aria-label="画布对象操作"
    >
      <span className="min-w-14 border-r border-[var(--color-border-base)] px-2 text-center text-[10px] tabular-nums text-[var(--color-text-faint)]">
        已选 {count}
      </span>
      <ToolbarButton label="交互预览" disabled={!actions.previewable || busy} onClick={actions.onPreview}>
        <Maximize2 size={14} />
      </ToolbarButton>
      <ToolbarButton label="聚焦选择 (⇧2)" disabled={busy} onClick={onFocus}>
        <Focus size={14} />
      </ToolbarButton>
      <ToolbarButton label="复制 (⌘D)" disabled={!actions.duplicable || busy} onClick={actions.onDuplicate}>
        <Copy size={14} />
      </ToolbarButton>
      <ToolbarButton label="编组 (⌘G)" disabled={!actions.groupable || busy} onClick={actions.onGroup}>
        <Group size={14} />
      </ToolbarButton>
      <ToolbarButton label="取消编组 (⇧⌘G)" disabled={!actions.ungroupable || busy} onClick={actions.onUngroup}>
        <Ungroup size={14} />
      </ToolbarButton>
      <ToolbarButton label="移出画布 (Delete)" disabled={!actions.archivable || busy} danger onClick={actions.onArchive}>
        <Trash2 size={14} />
      </ToolbarButton>
    </div>
  )
}

export function CanvasZoomToolbar({
  zoom,
  history,
  busy,
  onZoomIn,
  onZoomOut,
  onReset,
  onFitAll,
  onFocusSelection,
  onUndo,
  onRedo,
  canFocusSelection,
}: {
  zoom: number
  history: CanvasHistoryState
  busy: boolean
  onZoomIn: () => void
  onZoomOut: () => void
  onReset: () => void
  onFitAll: () => void
  onFocusSelection: () => void
  onUndo: () => void
  onRedo: () => void
  canFocusSelection: boolean
}) {
  return (
    <div
      className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 z-20 flex max-w-[calc(100%-32px)] items-center overflow-x-auto overscroll-contain border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-raised)]"
      role="group"
      aria-label="画布视图"
    >
      <ToolbarButton label="撤销 (⌘Z)" disabled={!history.canUndo || busy} onClick={onUndo}>
        <Undo2 size={14} />
      </ToolbarButton>
      <ToolbarButton label="重做 (⇧⌘Z)" disabled={!history.canRedo || busy} onClick={onRedo}>
        <Redo2 size={14} />
      </ToolbarButton>
      <span className="h-5 w-px bg-[var(--color-border-base)]" aria-hidden="true" />
      <ToolbarButton label="缩小" onClick={onZoomOut}><Minus size={14} /></ToolbarButton>
      <Button
        type="button"
        variant="ghost-muted"
        title="恢复 100%"
        onClick={onReset}
        className="h-9 min-w-14 rounded-none border-x border-[var(--color-border-base)] px-2 text-[11px] font-normal tabular-nums"
      >
        {Math.round(zoom * 100)}%
      </Button>
      <ToolbarButton label="放大" onClick={onZoomIn}><Plus size={14} /></ToolbarButton>
      <span className="h-5 w-px bg-[var(--color-border-base)]" aria-hidden="true" />
      <ToolbarButton label="适配全部 (⇧1)" onClick={onFitAll}><Scan size={14} /></ToolbarButton>
      <ToolbarButton label="聚焦选择 (⇧2)" disabled={!canFocusSelection} onClick={onFocusSelection}>
        <Focus size={14} />
      </ToolbarButton>
    </div>
  )
}

export function CanvasContextMenu({
  position,
  onClose,
  ...actions
}: SelectionActions & {
  position: { x: number; y: number }
  onClose: () => void
}) {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [renderPosition, setRenderPosition] = useState(position)

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const rect = menu.getBoundingClientRect()
    setRenderPosition({
      x: clampMenuAxis(position.x, window.innerWidth - rect.width),
      y: clampMenuAxis(position.y, window.innerHeight - rect.height),
    })
  }, [position])

  useEffect(() => {
    const firstItem = menuItems(menuRef.current)[0]
    requestAnimationFrame(() => firstItem?.focus({ preventScroll: true }))
  }, [])

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="画布对象菜单"
      className="fixed z-50 w-44 border border-[var(--color-border-base)] bg-[var(--color-bg-base)] p-1 shadow-[var(--elevation-overlay)]"
      style={{ left: renderPosition.x, top: renderPosition.y }}
      onKeyDown={(event) => {
        const items = menuItems(event.currentTarget)
        const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement)
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
          return
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || items.length === 0) return
        event.preventDefault()
        event.stopPropagation()
        const nextIndex = event.key === 'Home' ? 0
          : event.key === 'End' ? items.length - 1
            : event.key === 'ArrowDown' ? (currentIndex + 1 + items.length) % items.length
              : (currentIndex - 1 + items.length) % items.length
        items[nextIndex]?.focus({ preventScroll: true })
      }}
    >
      <ContextItem label="交互预览" shortcut="Enter" disabled={!actions.previewable} onClick={actions.onPreview}>
        <Maximize2 size={13} />
      </ContextItem>
      <ContextItem label="复制" shortcut="⌘D" disabled={!actions.duplicable} onClick={actions.onDuplicate}>
        <Copy size={13} />
      </ContextItem>
      <ContextItem label="编组" shortcut="⌘G" disabled={!actions.groupable} onClick={actions.onGroup}>
        <Group size={13} />
      </ContextItem>
      <ContextItem label="取消编组" shortcut="⇧⌘G" disabled={!actions.ungroupable} onClick={actions.onUngroup}>
        <Ungroup size={13} />
      </ContextItem>
      <div className="my-1 h-px bg-[var(--color-border-base)]" />
      <ContextItem label="移出画布" shortcut="⌫" disabled={!actions.archivable} danger onClick={actions.onArchive}>
        <Trash2 size={13} />
      </ContextItem>
    </div>,
    document.body,
  )
}

export function CanvasDeleteDialog({
  open,
  count,
  onCancel,
  onConfirm,
}: {
  open: boolean
  count: number
  onCancel: () => void
  onConfirm: () => void
}) {
  if (!open) return null
  return (
    <Suspense fallback={null}>
      <ConfirmDialog
        open
        title={`将 ${count} 个对象移出画布？`}
        message="设计稿快照不会被覆盖，可使用撤销恢复此次操作。"
        confirmLabel="移出画布"
        danger
        onCancel={onCancel}
        onConfirm={onConfirm}
      />
    </Suspense>
  )
}

function ContextItem({
  label,
  shortcut,
  disabled,
  danger = false,
  onClick,
  children,
}: {
  label: string
  shortcut: string
  disabled: boolean
  danger?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Button
      type="button"
      role="menuitem"
      variant="ghost-muted"
      disabled={disabled}
      onClick={onClick}
      className={`h-8 w-full justify-start rounded-none px-2 text-left text-[12px] font-normal ${
        danger ? 'text-[var(--color-state-danger-fg)] hover:text-[var(--color-state-danger-fg)]' : ''
      }`}
    >
      <span aria-hidden="true">{children}</span>
      <span className="flex-1">{label}</span>
      <span className="text-[10px] text-[var(--color-text-faint)]">{shortcut}</span>
    </Button>
  )
}

function ToolbarButton({
  label,
  disabled = false,
  danger = false,
  onClick,
  children,
}: {
  label: string
  disabled?: boolean
  danger?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Button
      type="button"
      variant="ghost-muted"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`h-9 w-9 rounded-none px-0 ${
        danger ? 'text-[var(--color-state-danger-fg)] hover:text-[var(--color-state-danger-fg)]' : ''
      }`}
    >
      <span aria-hidden="true">{children}</span>
    </Button>
  )
}

function clampMenuAxis(value: number, viewportMaximum: number): number {
  return Math.max(
    CONTEXT_MENU_VIEWPORT_GUTTER_PX,
    Math.min(value, viewportMaximum - CONTEXT_MENU_VIEWPORT_GUTTER_PX),
  )
}

function menuItems(root: HTMLElement | null): HTMLButtonElement[] {
  if (!root) return []
  return [...root.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')]
}
