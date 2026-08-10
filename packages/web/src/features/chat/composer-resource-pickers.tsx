import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Loader2, Palette, Plus, Sparkles, X } from 'lucide-react'
import type { DesignLibrary, DesignSkillInfo } from '../../types.js'
import {
  resolveActiveDesignSkill,
  storedDesignSkillId,
} from '../skills/designSkillSelection.js'

interface MenuPosition {
  bottom: number
  left: number
}

function LibraryPreviewPane({
  libraries,
  hoveredId,
  warmIds,
  onWarm,
  menuPosition,
  visible,
}: {
  libraries: DesignLibrary[]
  hoveredId?: string
  warmIds: string[]
  onWarm: (id: string) => void
  menuPosition: MenuPosition | null
  visible: boolean
}) {
  const [loadedIds, setLoadedIds] = useState(() => new Set<string>())
  const [stickyId, setStickyId] = useState<string | undefined>()
  const hoveredLibrary = libraries.find((library) => library.id === hoveredId)
  const showPane = Boolean(visible && hoveredLibrary?.thumbnailUrl && menuPosition)

  useEffect(() => {
    if (hoveredId) onWarm(hoveredId)
  }, [hoveredId, onWarm])

  useEffect(() => {
    if (hoveredId && loadedIds.has(hoveredId)) setStickyId(hoveredId)
  }, [hoveredId, loadedIds])

  const markLoaded = useCallback((id: string) => {
    setLoadedIds((current) => {
      if (current.has(id)) return current
      const next = new Set(current)
      next.add(id)
      return next
    })
  }, [])

  const waiting = Boolean(
    hoveredId && hoveredLibrary?.thumbnailUrl && !loadedIds.has(hoveredId),
  )
  const displayId = (
    hoveredId && loadedIds.has(hoveredId) ? hoveredId : stickyId
  ) ?? hoveredId

  if (warmIds.length === 0) return null

  return createPortal(
    <div
      className={showPane
        ? 'pointer-events-none fixed z-[70] h-[260px] w-[420px] overflow-hidden rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-layer-1)] shadow-[var(--elevation-floating)]'
        : 'pointer-events-none fixed z-0 h-[260px] w-[420px] overflow-hidden opacity-0'}
      style={showPane && menuPosition
        ? { bottom: menuPosition.bottom, left: menuPosition.left + 200 }
        : { left: -10000, top: 0 }}
      aria-hidden="true"
    >
      {warmIds.map((id) => {
        const library = libraries.find((candidate) => candidate.id === id)
        if (!library?.thumbnailUrl) return null
        const active = showPane && id === displayId
        return (
          <iframe
            key={id}
            src={library.thumbnailUrl}
            title={library.name}
            tabIndex={-1}
            sandbox="allow-scripts"
            onLoad={() => markLoaded(id)}
            className="absolute left-0 top-0 origin-top-left border-0"
            style={{
              width: 840,
              height: 520,
              transform: 'scale(0.5)',
              opacity: active && loadedIds.has(id) ? 1 : 0,
              zIndex: active ? 1 : 0,
            }}
          />
        )
      })}

      {showPane && waiting && (
        <div className="absolute inset-0 z-[2] flex flex-col items-center justify-center gap-2 bg-[var(--color-bg-layer-1)]/85 backdrop-blur-[2px]">
          <Loader2 size={18} className="animate-spin text-[var(--color-text-faint)]" />
          <span className="text-[11px] text-[var(--color-text-faint)]">预览加载中…</span>
        </div>
      )}
    </div>,
    document.body,
  )
}

function DesignSkillOption({
  skill,
  selected,
  onSelect,
}: {
  skill: DesignSkillInfo
  selected: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      aria-disabled={!skill.selectable}
      disabled={!skill.selectable}
      onClick={onSelect}
      className={`flex w-full flex-col gap-0.5 rounded-[var(--radius-sm)] px-2 py-1.5 text-left ${
        selected
          ? 'bg-[var(--alpha-dark-4)] text-[var(--color-text-base)]'
          : 'text-[var(--color-text-muted)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]'
      }`}
    >
      <span className="flex items-center justify-between gap-2 text-[12px] font-medium">
        <span className="truncate">{skill.label || skill.name}</span>
        {selected && <Check size={12} className="shrink-0" aria-hidden="true" />}
      </span>
      {skill.summary && (
        <span className="line-clamp-2 text-[11px] leading-snug text-[var(--color-text-faint)]">
          {skill.summary}
        </span>
      )}
    </button>
  )
}

export function DesignSkillChip({
  skills,
  selectedId,
  onSelect,
  onCreate,
}: {
  skills: DesignSkillInfo[]
  selectedId?: string
  onSelect: (id: string | undefined) => void
  onCreate?: () => void
}) {
  const active = resolveActiveDesignSkill(skills, selectedId)
  const activeId = active?.id
  const isDefault = active?.isDefault ?? true
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [menuPosition, setMenuPosition] = useState<MenuPosition | null>(null)

  const builtins = useMemo(
    () => skills.filter((skill) => skill.source === 'builtin'),
    [skills],
  )
  const users = useMemo(
    () => skills.filter((skill) => skill.source === 'user'),
    [skills],
  )
  const triggerLabel = isDefault
    ? '设计 Skill'
    : (active?.label || active?.version || active?.name || '设计 Skill')

  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    setMenuPosition({
      bottom: window.innerHeight - rect.top + 8,
      left: rect.left,
    })
  }, [])

  useLayoutEffect(() => {
    if (!open) {
      setMenuPosition(null)
      return
    }
    updateMenuPosition()
    window.addEventListener('resize', updateMenuPosition)
    window.addEventListener('scroll', updateMenuPosition, true)
    return () => {
      window.removeEventListener('resize', updateMenuPosition)
      window.removeEventListener('scroll', updateMenuPosition, true)
    }
  }, [open, updateMenuPosition])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (triggerRef.current?.contains(target)) return
      if (document.getElementById('design-skill-menu')?.contains(target)) return
      setOpen(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  function pick(id: string) {
    const skill = skills.find((candidate) => candidate.id === id)
    if (!skill?.selectable) return
    onSelect(storedDesignSkillId(skill))
    setOpen(false)
  }

  const menu = open && menuPosition
    ? createPortal(
      <div
        id="design-skill-menu"
        role="listbox"
        aria-label="设计 Skill"
        className="fixed z-[80] max-h-72 w-[min(18rem,calc(100vw-1.5rem))] overflow-y-auto rounded-[var(--radius-md)] bg-[var(--color-bg-layer-1)] p-1 shadow-[var(--elevation-floating)]"
        style={{ bottom: menuPosition.bottom, left: menuPosition.left }}
      >
        {builtins.length > 0 && (
          <div className="px-2 pt-1.5 pb-1 text-[10px] font-medium tracking-wide text-[var(--color-text-faint)]">
            内置
          </div>
        )}
        {builtins.map((skill) => (
          <DesignSkillOption
            key={skill.id}
            skill={skill}
            selected={skill.id === activeId}
            onSelect={() => pick(skill.id)}
          />
        ))}
        {users.length > 0 && (
          <>
            <div data-component="divider" className="my-1" />
            <div className="px-2 pt-1 pb-1 text-[10px] font-medium tracking-wide text-[var(--color-text-faint)]">
              自定义
            </div>
            {users.map((skill) => (
              <DesignSkillOption
                key={skill.id}
                skill={skill}
                selected={skill.id === activeId}
                onSelect={() => pick(skill.id)}
              />
            ))}
          </>
        )}
        {onCreate && (
          <>
            <div data-component="divider" className="my-1" />
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                onCreate()
              }}
              className="flex w-full items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-[12px] text-[var(--color-text-base)] hover:bg-[var(--alpha-dark-4)]"
            >
              <Plus size={12} aria-hidden="true" />
              创建自定义 Skill…
            </button>
          </>
        )}
      </div>,
      document.body,
    )
    : null

  return (
    <div className="relative flex items-center gap-0.5">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors ${
          isDefault
            ? 'text-[var(--color-text-faint)] hover:bg-[var(--color-bg-layer-2)] hover:text-[var(--color-text-base)]'
            : 'bg-[var(--color-bg-layer-2)] text-[var(--color-text-base)]'
        }`}
        title="选择设计 Skill"
        aria-label="选择设计 Skill"
      >
        <Sparkles size={12} aria-hidden="true" />
        <span className="hide-on-mobile max-w-[9rem] truncate">{triggerLabel}</span>
        <ChevronDown size={10} aria-hidden="true" />
      </button>
      {!isDefault && (
        <button
          type="button"
          onClick={() => onSelect(undefined)}
          className="flex h-5 w-5 items-center justify-center rounded text-[var(--color-text-faint)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]"
          aria-label="清除设计 Skill（恢复默认）"
          title="清除，恢复默认"
        >
          <X size={10} aria-hidden="true" />
        </button>
      )}
      {menu}
    </div>
  )
}

export function ResourcePackPicker({
  libraries,
  selectedLibrary,
  open,
  onToggle,
  onSelect,
}: {
  libraries: DesignLibrary[]
  selectedLibrary?: string
  open: boolean
  onToggle: () => void
  onSelect: (id: string | undefined) => void
}) {
  const [hoveredId, setHoveredId] = useState<string | undefined>()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [menuPosition, setMenuPosition] = useState<MenuPosition | null>(null)
  const [warmIds, setWarmIds] = useState<string[]>([])
  const selected = libraries.find((library) => library.id === selectedLibrary)

  const warm = useCallback((id: string) => {
    setWarmIds((current) => {
      if (current[0] === id) return current
      if (current.includes(id)) return [id, ...current.filter((item) => item !== id)]
      return [id, ...current]
    })
  }, [])

  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    setMenuPosition({
      bottom: window.innerHeight - rect.top + 8,
      left: rect.left,
    })
  }, [])

  useLayoutEffect(() => {
    if (!open) {
      setMenuPosition(null)
      setHoveredId(undefined)
      return
    }
    updateMenuPosition()
    window.addEventListener('resize', updateMenuPosition)
    window.addEventListener('scroll', updateMenuPosition, true)
    return () => {
      window.removeEventListener('resize', updateMenuPosition)
      window.removeEventListener('scroll', updateMenuPosition, true)
    }
  }, [open, updateMenuPosition])

  useEffect(() => {
    if (!open) return
    const ids = libraries
      .filter((library) => library.thumbnailUrl)
      .map((library) => library.id)
    if (ids.length === 0) return
    let index = 0
    let timer = 0
    const tick = () => {
      if (index >= ids.length) return
      const id = ids[index++]!
      setWarmIds((current) => current.includes(id) ? current : [...current, id])
      timer = window.setTimeout(tick, 140)
    }
    timer = window.setTimeout(tick, 40)
    return () => window.clearTimeout(timer)
  }, [libraries, open])

  return (
    <div className="relative flex items-center gap-0.5">
      <button
        ref={triggerRef}
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors ${
          selected
            ? 'bg-[var(--color-bg-layer-2)] text-[var(--color-text-base)]'
            : 'text-[var(--color-text-faint)] hover:bg-[var(--color-bg-layer-2)] hover:text-[var(--color-text-base)]'
        }`}
        title="选择设计系统"
        aria-label="选择设计系统"
      >
        <Palette size={12} aria-hidden="true" />
        <span className="hide-on-mobile max-w-[7rem] truncate">
          {selected ? selected.name : '设计系统'}
        </span>
        <ChevronDown size={10} aria-hidden="true" />
      </button>
      {selected && (
        <button
          type="button"
          onClick={() => onSelect(undefined)}
          className="flex h-5 w-5 items-center justify-center rounded text-[var(--color-text-faint)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]"
          aria-label={`清除设计系统 ${selected.name}`}
          title="清除设计系统"
        >
          <X size={10} aria-hidden="true" />
        </button>
      )}

      <LibraryPreviewPane
        libraries={libraries}
        hoveredId={hoveredId}
        warmIds={warmIds}
        onWarm={warm}
        menuPosition={menuPosition}
        visible={open}
      />

      {open && menuPosition && createPortal(
        <>
          <div className="fixed inset-0 z-[60]" onClick={onToggle} aria-hidden="true" />
          <div
            className="fixed z-[70]"
            style={{ bottom: menuPosition.bottom, left: menuPosition.left }}
            onMouseLeave={() => setHoveredId(undefined)}
          >
            <div
              className="max-h-72 w-48 overflow-y-auto overscroll-contain rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-floating)]"
              role="listbox"
              aria-label="设计系统列表"
            >
              <button
                type="button"
                onClick={() => onSelect(undefined)}
                onMouseEnter={() => setHoveredId(undefined)}
                onFocus={() => setHoveredId(undefined)}
                className={`flex w-full items-center justify-between px-3 py-2 text-left text-[12px] hover:bg-[var(--alpha-dark-4)] ${
                  !selectedLibrary
                    ? 'text-[var(--color-text-accent)]'
                    : 'text-[var(--color-text-muted)]'
                }`}
              >
                <span>不使用设计系统</span>
                {!selectedLibrary && <Check size={12} aria-hidden="true" />}
              </button>
              {libraries.length === 0 ? (
                <div className="border-t border-[var(--color-border-muted)] px-3 py-3 text-center text-[11px] text-[var(--color-text-faint)]">
                  暂无设计系统
                </div>
              ) : libraries.map((library) => (
                <button
                  key={library.id}
                  type="button"
                  onClick={() => onSelect(library.id)}
                  onMouseEnter={() => setHoveredId(library.id)}
                  onFocus={() => setHoveredId(library.id)}
                  className={`flex w-full items-center gap-2 border-t border-[var(--color-border-muted)] px-3 py-2 text-left hover:bg-[var(--alpha-dark-4)] ${
                    library.id === selectedLibrary ? 'bg-[var(--color-bg-layer-2)]' : ''
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--color-text-base)]">
                    {library.name}
                  </span>
                  {library.id === selectedLibrary && (
                    <Check
                      size={12}
                      className="shrink-0 text-[var(--color-text-muted)]"
                      aria-hidden="true"
                    />
                  )}
                </button>
              ))}
            </div>
          </div>
        </>,
        document.body,
      )}
    </div>
  )
}
