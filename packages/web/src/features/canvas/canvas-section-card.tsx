import {
  memo,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import { Group, Pencil } from 'lucide-react'
import { RUNTIME_PROTOCOL_LIMITS } from '@design-agent/shared'
import type { CanvasSection } from '../../types.js'
import { Button } from '../../shared/ui/button.js'

export const CanvasSectionCard = memo(function CanvasSectionCard({
  section,
  position,
  selected,
  renaming,
  onPointerDown,
  onContextMenu,
  onSelect,
  onRenameStart,
  onRenameCancel,
  onRename,
}: {
  section: CanvasSection
  position?: { x: number; y: number }
  selected: boolean
  renaming: boolean
  onPointerDown: (
    kind: 'frame' | 'section',
    id: string,
    event: PointerEvent,
  ) => void
  onContextMenu: (
    kind: 'frame' | 'section',
    id: string,
    event: MouseEvent,
  ) => void
  onSelect: (sectionId: string, additive: boolean) => void
  onRenameStart: (sectionId: string) => void
  onRenameCancel: () => void
  onRename: (section: CanvasSection, title: string) => void
}) {
  return (
    <div
      data-canvas-object="section"
      onContextMenu={(event) => onContextMenu('section', section.sectionId, event)}
      className={`absolute border bg-[var(--alpha-dark-2)] ${
        selected
          ? 'border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]/25'
          : 'border-dashed border-[var(--color-border-base)] hover:border-[var(--color-text-faint)]'
      }`}
      style={{
        left: position?.x ?? section.x,
        top: position?.y ?? section.y,
        width: section.width,
        height: section.height,
      }}
    >
      <button
        type="button"
        aria-pressed={selected}
        aria-label={`${section.title}${selected ? '，已选择' : ''}`}
        onPointerDown={(event) => onPointerDown('section', section.sectionId, event)}
        onKeyDown={(event) => {
          if (event.key !== ' ' && event.key !== 'Enter') return
          event.preventDefault()
          event.stopPropagation()
          onSelect(section.sectionId, event.shiftKey || event.metaKey || event.ctrlKey)
        }}
        className="absolute inset-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
      />
      <div className="absolute -top-8 left-0 z-10 flex h-7 max-w-full items-center gap-1.5">
        {renaming ? (
          <SectionTitleInput
            section={section}
            onCommit={(title) => onRename(section, title)}
            onCancel={onRenameCancel}
          />
        ) : (
          <>
            <Group size={12} className="shrink-0 text-[var(--color-text-faint)]" aria-hidden="true" />
            <span className="truncate text-[12px] font-medium text-[var(--color-text-muted)]">
              {section.title}
            </span>
            {selected ? (
              <Button
                type="button"
                variant="ghost-muted"
                title="重命名分组"
                aria-label="重命名分组"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation()
                  onRenameStart(section.sectionId)
                }}
                className="h-6 w-6 rounded-none px-0"
              >
                <Pencil size={11} aria-hidden="true" />
              </Button>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
})

function SectionTitleInput({
  section,
  onCommit,
  onCancel,
}: {
  section: CanvasSection
  onCommit: (title: string) => void
  onCancel: () => void
}) {
  const [title, setTitle] = useState(section.title)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) {
      inputRef.current?.focus({ preventScroll: true })
      inputRef.current?.select()
    }
  }, [])

  return (
    <input
      ref={inputRef}
      name="section-title"
      aria-label="分组名称"
      autoComplete="off"
      maxLength={RUNTIME_PROTOCOL_LIMITS.canvasTitleCharacters}
      value={title}
      onChange={(event) => setTitle(event.target.value)}
      onPointerDown={(event) => event.stopPropagation()}
      onBlur={() => onCommit(title)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter') onCommit(title)
        if (event.key === 'Escape') onCancel()
      }}
      className="h-7 w-48 border border-[var(--color-border-focus)] bg-[var(--color-bg-base)] px-2 text-[12px] text-[var(--color-text-base)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
    />
  )
}
