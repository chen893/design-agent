import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle,
  Copy,
  FileCode,
  Focus,
  Group,
  Loader2,
  Maximize2,
  Minus,
  Pencil,
  Plus,
  Redo2,
  Scan,
  Trash2,
  Undo2,
  Ungroup,
} from 'lucide-react'
import {
  CANVAS_LAYOUT,
  RUNTIME_PROTOCOL_LIMITS,
  type CanvasHistoryState,
  type CanvasMutationCommand,
  type CanvasObjectPosition,
  type CanvasObjectRef,
  type CanvasOperationResult,
} from '@design-agent/shared'
import type { CanvasFrame, CanvasSection } from '../../types'
import { DEVICE_SIZES, toPreviewDevice } from '../../device'
import { activateBodyModal, trapModalTab } from '../../shared/ui/modalFocus'
import {
  canvasContentBounds,
  frameRect,
  intersects,
  latestFrameBatch,
  rectFromPoints,
  sectionRect,
  selectionBounds,
  type CanvasRect,
} from './canvasGeometry'
import { usePanZoom } from './usePanZoom'

interface Props {
  frames: CanvasFrame[]
  sections: CanvasSection[]
  versionLabels: ReadonlyMap<string, string>
  selectedFrameIds: ReadonlySet<string>
  selectedSectionIds: ReadonlySet<string>
  reloadKey: number
  history: CanvasHistoryState
  backgrounded: boolean
  multiSelect: boolean
  focusMode: boolean
  onSelectionChange: (frameIds: ReadonlySet<string>) => void
  onSectionSelectionChange: (sectionIds: ReadonlySet<string>) => void
  onOpenFrame: (frameId: string) => void
  onCommand: (command: CanvasMutationCommand) => Promise<CanvasOperationResult>
  onHistory: (action: 'undo' | 'redo') => Promise<CanvasOperationResult>
}

interface ObjectDrag {
  pointerId: number
  startClientX: number
  startClientY: number
  frameStarts: Map<string, { x: number; y: number }>
  sectionStarts: Map<string, { x: number; y: number }>
  framePositions: Map<string, { x: number; y: number }>
  sectionPositions: Map<string, { x: number; y: number }>
  commandObjects: CanvasObjectRef[]
  toggleOnClick?: { kind: 'frame' | 'section'; id: string }
  moved: boolean
}

interface Marquee {
  pointerId: number
  start: { x: number; y: number }
  current: { x: number; y: number }
  baseFrameIds: ReadonlySet<string>
}

interface ContextMenuState {
  x: number
  y: number
}

const DRAG_THRESHOLD_PX = 3
const CONTEXT_MENU_VIEWPORT_GUTTER_PX = 8
const NEW_BATCH_FOCUS_MAX_ZOOM = 0.8
const FOCUS_MODE_MAX_ZOOM = 0.9
const USER_FOCUS_MAX_ZOOM = 1

export function CanvasBoard({
  frames,
  sections,
  versionLabels,
  selectedFrameIds,
  selectedSectionIds,
  reloadKey,
  history,
  backgrounded,
  multiSelect,
  focusMode,
  onSelectionChange,
  onSectionSelectionChange,
  onOpenFrame,
  onCommand,
  onHistory,
}: Props) {
  const panZoom = usePanZoom()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const objectDragRef = useRef<ObjectDrag | null>(null)
  const marqueeRef = useRef<Marquee | null>(null)
  const previousFrameIdsRef = useRef<Set<string>>(new Set())
  const focusedGenerationIdsRef = useRef<Set<string>>(new Set())
  const previousFocusModeRef = useRef(focusMode)
  const [spacePressed, setSpacePressed] = useState(false)
  const [marqueeRect, setMarqueeRect] = useState<CanvasRect | null>(null)
  const [localFramePositions, setLocalFramePositions] = useState<Map<string, { x: number; y: number }>>(new Map())
  const [localSectionPositions, setLocalSectionPositions] = useState<Map<string, { x: number; y: number }>>(new Map())
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [renamingSectionId, setRenamingSectionId] = useState<string | null>(null)
  const contentBounds = useMemo(() => canvasContentBounds(frames, sections), [frames, sections])
  const selectedBounds = useMemo(() => selectionBounds(
    frames,
    sections,
    selectedFrameIds,
    selectedSectionIds,
  ), [frames, sections, selectedFrameIds, selectedSectionIds])

  const selectedObjects = useMemo(() => selectionObjectRefs(
    frames,
    sections,
    selectedFrameIds,
    selectedSectionIds,
  ), [frames, sections, selectedFrameIds, selectedSectionIds])
  const selectedFrames = useMemo(
    () => frames.filter((frame) => selectedFrameIds.has(frame.frameId)),
    [frames, selectedFrameIds],
  )
  const selectedSections = useMemo(
    () => sections.filter((section) => selectedSectionIds.has(section.sectionId)),
    [sections, selectedSectionIds],
  )
  const selectedSectionMembers = useMemo(
    () => frames.filter((frame) => (
      frame.sectionId && selectedSectionIds.has(frame.sectionId) && frame.status !== 'archived'
    )),
    [frames, selectedSectionIds],
  )
  const duplicable = selectedObjects.length > 0
    && [...selectedFrames, ...selectedSectionMembers].every((frame) => frame.status === 'done')
  const archivable = selectedObjects.length > 0
    && [...selectedFrames, ...selectedSectionMembers].every((frame) => frame.status !== 'generating')
  const previewableFrame = selectedFrames.length === 1
    && selectedSectionIds.size === 0
    && selectedFrames[0]?.status === 'done'
    ? selectedFrames[0]
    : null

  useEffect(() => {
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePressed(false)
    }
    const onBlur = () => setSpacePressed(false)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  useEffect(() => {
    const previous = previousFrameIdsRef.current
    const added = frames.filter((frame) => !previous.has(frame.frameId))
    previousFrameIdsRef.current = new Set(frames.map((frame) => frame.frameId))
    if (frames.length === 0 || panZoom.hasUserInteracted()) return
    const candidates = previous.size === 0 ? latestFrameBatch(frames) : added
    const target = candidates.find((frame) => (
      !frame.generationId || !focusedGenerationIdsRef.current.has(frame.generationId)
    ))
    if (!target) return
    if (target.generationId) focusedGenerationIdsRef.current.add(target.generationId)
    requestAnimationFrame(() => panZoom.focusRect(frameRect(target), NEW_BATCH_FOCUS_MAX_ZOOM))
  }, [frames, panZoom.focusRect, panZoom.hasUserInteracted])

  useEffect(() => {
    if (previousFocusModeRef.current === focusMode) return
    previousFocusModeRef.current = focusMode
    const target = selectedBounds
      ?? (latestFrameBatch(frames)[0] ? frameRect(latestFrameBatch(frames)[0]!) : null)
      ?? contentBounds
    if (!target) return
    requestAnimationFrame(() => panZoom.focusRect(target, FOCUS_MODE_MAX_ZOOM))
  }, [contentBounds, focusMode, frames, panZoom.focusRect, selectedBounds])

  const performCommand = useCallback(async (command: CanvasMutationCommand) => {
    if (busy) return null
    setBusy(true)
    setContextMenu(null)
    try {
      const result = await onCommand(command)
      if (command.type === 'duplicate') {
        onSelectionChange(new Set(result.frameIds))
        onSectionSelectionChange(new Set(result.sectionIds))
      } else if (command.type === 'archive') {
        onSelectionChange(new Set())
        onSectionSelectionChange(new Set())
      } else if (command.type === 'group') {
        onSelectionChange(new Set())
        onSectionSelectionChange(new Set(result.sectionIds))
      } else if (command.type === 'ungroup') {
        onSelectionChange(new Set(result.frameIds))
        onSectionSelectionChange(new Set())
      }
      return result
    } catch {
      return null
    } finally {
      setBusy(false)
    }
  }, [busy, onCommand, onSectionSelectionChange, onSelectionChange])

  const performHistory = useCallback(async (action: 'undo' | 'redo') => {
    if (busy) return
    setBusy(true)
    setContextMenu(null)
    try {
      await onHistory(action)
      onSelectionChange(new Set())
      onSectionSelectionChange(new Set())
    } catch {
      // The App-level handler presents the server error.
    } finally {
      setBusy(false)
    }
  }, [busy, onHistory, onSectionSelectionChange, onSelectionChange])

  const duplicateSelection = useCallback(() => {
    if (!duplicable) return
    void performCommand({ type: 'duplicate', objects: selectedObjects })
  }, [duplicable, performCommand, selectedObjects])

  const groupSelection = useCallback(() => {
    if (selectedFrames.length < 2 || selectedSectionIds.size > 0) return
    void performCommand({
      type: 'group',
      frames: selectedFrames.map((frame) => frameObjectRef(frame)),
    })
  }, [performCommand, selectedFrames, selectedSectionIds.size])

  const ungroupSelection = useCallback(() => {
    if (selectedSections.length === 0) return
    void performCommand({
      type: 'ungroup',
      sections: selectedSections.map((section) => sectionObjectRef(section)),
    })
  }, [performCommand, selectedSections])

  const focusSelection = useCallback(() => {
    if (!selectedBounds) return
    panZoom.markUserInteraction()
    panZoom.focusRect(selectedBounds, USER_FOCUS_MAX_ZOOM)
  }, [panZoom, selectedBounds])

  const fitAll = useCallback(() => {
    if (!contentBounds) return
    panZoom.markUserInteraction()
    panZoom.focusRect(contentBounds, USER_FOCUS_MAX_ZOOM)
  }, [contentBounds, panZoom])

  const startObjectDrag = useCallback((
    kind: 'frame' | 'section',
    id: string,
    event: React.PointerEvent,
  ) => {
    if (event.button !== 0 || spacePressed || busy) return
    event.preventDefault()
    event.stopPropagation()
    panZoom.markUserInteraction()
    rootRef.current?.focus({ preventScroll: true })
    setContextMenu(null)
    const modifierAdditive = event.shiftKey || event.metaKey || event.ctrlKey
    const additive = modifierAdditive || multiSelect
    let nextFrameIds = new Set(selectedFrameIds)
    let nextSectionIds = new Set(selectedSectionIds)
    let toggleOnClick: ObjectDrag['toggleOnClick']
    if (kind === 'frame') {
      if (modifierAdditive) {
        if (nextFrameIds.has(id)) nextFrameIds.delete(id)
        else nextFrameIds.add(id)
      } else if (multiSelect) {
        if (nextFrameIds.has(id)) toggleOnClick = { kind, id }
        else nextFrameIds.add(id)
      } else if (!nextFrameIds.has(id)) {
        nextFrameIds = new Set([id])
        nextSectionIds = new Set()
      }
    } else if (modifierAdditive) {
      if (nextSectionIds.has(id)) nextSectionIds.delete(id)
      else nextSectionIds.add(id)
    } else if (multiSelect) {
      if (nextSectionIds.has(id)) toggleOnClick = { kind, id }
      else nextSectionIds.add(id)
    } else if (!nextSectionIds.has(id)) {
      nextSectionIds = new Set([id])
      nextFrameIds = new Set()
    }
    onSelectionChange(nextFrameIds)
    onSectionSelectionChange(nextSectionIds)
    if (modifierAdditive && (
      (kind === 'frame' && !nextFrameIds.has(id))
      || (kind === 'section' && !nextSectionIds.has(id))
    )) return

    const sectionIds = nextSectionIds
    const frameStarts = new Map<string, { x: number; y: number }>()
    for (const frame of frames) {
      if (nextFrameIds.has(frame.frameId) || (frame.sectionId && sectionIds.has(frame.sectionId))) {
        frameStarts.set(frame.frameId, { x: frame.x, y: frame.y })
      }
    }
    const sectionStarts = new Map<string, { x: number; y: number }>()
    for (const section of sections) {
      if (sectionIds.has(section.sectionId)) {
        sectionStarts.set(section.sectionId, { x: section.x, y: section.y })
      }
    }
    const commandObjects: CanvasObjectRef[] = [
      ...frames.filter((frame) => (
        nextFrameIds.has(frame.frameId)
        && (!frame.sectionId || !sectionIds.has(frame.sectionId))
      )).map(frameObjectRef),
      ...sections.filter((section) => sectionIds.has(section.sectionId)).map(sectionObjectRef),
    ]
    panZoom.containerRef.current?.setPointerCapture(event.pointerId)
    objectDragRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      frameStarts,
      sectionStarts,
      framePositions: new Map(frameStarts),
      sectionPositions: new Map(sectionStarts),
      commandObjects,
      ...(toggleOnClick ? { toggleOnClick } : {}),
      moved: false,
    }
  }, [
    busy,
    frames,
    onSectionSelectionChange,
    onSelectionChange,
    multiSelect,
    panZoom.containerRef,
    panZoom.markUserInteraction,
    sections,
    selectedFrameIds,
    selectedSectionIds,
    spacePressed,
  ])

  const beginBackgroundGesture = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (busy) return
    rootRef.current?.focus({ preventScroll: true })
    setContextMenu(null)
    const target = event.target as HTMLElement
    if (event.button === 1 || spacePressed || event.pointerType === 'touch') {
      event.preventDefault()
      panZoom.startPan(event)
      return
    }
    if (event.button !== 0 || target.closest('[data-canvas-object]')) return
    event.preventDefault()
    const start = panZoom.screenToWorld(event.clientX, event.clientY)
    const additive = event.shiftKey || event.metaKey || event.ctrlKey
    const baseFrameIds = additive ? new Set(selectedFrameIds) : new Set<string>()
    if (!additive) {
      onSelectionChange(new Set())
      onSectionSelectionChange(new Set())
    }
    panZoom.containerRef.current?.setPointerCapture(event.pointerId)
    marqueeRef.current = {
      pointerId: event.pointerId,
      start,
      current: start,
      baseFrameIds,
    }
    setMarqueeRect({ x: start.x, y: start.y, width: 0, height: 0 })
  }, [
    busy,
    onSectionSelectionChange,
    onSelectionChange,
    panZoom,
    selectedFrameIds,
    spacePressed,
  ])

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    panZoom.panHandlers.onPointerMove(event)
    const drag = objectDragRef.current
    if (drag?.pointerId === event.pointerId) {
      const dx = (event.clientX - drag.startClientX) / panZoom.viewport.zoom
      const dy = (event.clientY - drag.startClientY) / panZoom.viewport.zoom
      if (!drag.moved && Math.hypot(dx, dy) * panZoom.viewport.zoom < DRAG_THRESHOLD_PX) return
      drag.moved = true
      drag.framePositions = new Map([...drag.frameStarts].map(([id, start]) => [id, {
        x: start.x + dx,
        y: start.y + dy,
      }]))
      drag.sectionPositions = new Map([...drag.sectionStarts].map(([id, start]) => [id, {
        x: start.x + dx,
        y: start.y + dy,
      }]))
      setLocalFramePositions(drag.framePositions)
      setLocalSectionPositions(drag.sectionPositions)
      return
    }
    const marquee = marqueeRef.current
    if (marquee?.pointerId !== event.pointerId) return
    marquee.current = panZoom.screenToWorld(event.clientX, event.clientY)
    const nextRect = rectFromPoints(marquee.start, marquee.current)
    setMarqueeRect(nextRect)
    const next = new Set(marquee.baseFrameIds)
    for (const frame of frames) {
      if (intersects(nextRect, frameRect(frame))) next.add(frame.frameId)
    }
    onSelectionChange(next)
  }, [frames, onSelectionChange, panZoom])

  const finishPointer = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    panZoom.panHandlers.onPointerUp(event)
    const drag = objectDragRef.current
    if (drag?.pointerId === event.pointerId) {
      objectDragRef.current = null
      if (!drag.moved) {
        if (drag.toggleOnClick?.kind === 'frame') {
          const next = new Set(selectedFrameIds)
          next.delete(drag.toggleOnClick.id)
          onSelectionChange(next)
        } else if (drag.toggleOnClick?.kind === 'section') {
          const next = new Set(selectedSectionIds)
          next.delete(drag.toggleOnClick.id)
          onSectionSelectionChange(next)
        }
        return
      }
      const objects: CanvasObjectPosition[] = drag.commandObjects.map((object) => {
        const position = object.kind === 'frame'
          ? drag.framePositions.get(object.id)
          : drag.sectionPositions.get(object.id)
        if (!position) throw new Error('Canvas drag position is missing')
        return { ...object, x: Math.round(position.x), y: Math.round(position.y) }
      })
      void performCommand({ type: 'move', objects }).finally(() => {
        setLocalFramePositions(new Map())
        setLocalSectionPositions(new Map())
      })
      return
    }
    if (marqueeRef.current?.pointerId === event.pointerId) {
      marqueeRef.current = null
      setMarqueeRect(null)
    }
  }, [
    onSectionSelectionChange,
    onSelectionChange,
    panZoom.panHandlers,
    performCommand,
    selectedFrameIds,
    selectedSectionIds,
  ])

  const cancelPointer = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    panZoom.panHandlers.onPointerCancel(event)
    if (objectDragRef.current?.pointerId === event.pointerId) {
      objectDragRef.current = null
      setLocalFramePositions(new Map())
      setLocalSectionPositions(new Map())
    }
    if (marqueeRef.current?.pointerId === event.pointerId) {
      marqueeRef.current = null
      setMarqueeRect(null)
    }
  }, [panZoom.panHandlers])

  const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return
    const commandKey = event.metaKey || event.ctrlKey
    if (event.code === 'Space') {
      event.preventDefault()
      setSpacePressed(true)
      return
    }
    if (event.key === 'Escape') {
      if (contextMenu) {
        setContextMenu(null)
        return
      }
      onSelectionChange(new Set())
      onSectionSelectionChange(new Set())
      return
    }
    if (event.key === 'Enter' && previewableFrame) {
      event.preventDefault()
      onOpenFrame(previewableFrame.frameId)
      return
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && archivable) {
      event.preventDefault()
      setDeleteDialogOpen(true)
      return
    }
    if (commandKey && event.key.toLowerCase() === 'd' && duplicable) {
      event.preventDefault()
      duplicateSelection()
      return
    }
    if (commandKey && event.key.toLowerCase() === 'g') {
      event.preventDefault()
      if (event.shiftKey) ungroupSelection()
      else groupSelection()
      return
    }
    if (commandKey && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey && history.canRedo) void performHistory('redo')
      else if (!event.shiftKey && history.canUndo) void performHistory('undo')
      return
    }
    if (event.shiftKey && event.key === '1') {
      event.preventDefault()
      fitAll()
      return
    }
    if (event.shiftKey && event.key === '2') {
      event.preventDefault()
      focusSelection()
      return
    }
    if (event.key.startsWith('Arrow') && selectedObjects.length > 0) {
      event.preventDefault()
      const distance = event.shiftKey
        ? CANVAS_LAYOUT.nudgeLargeStep
        : CANVAS_LAYOUT.nudgeStep
      const delta = event.key === 'ArrowLeft' ? { x: -distance, y: 0 }
        : event.key === 'ArrowRight' ? { x: distance, y: 0 }
          : event.key === 'ArrowUp' ? { x: 0, y: -distance }
            : { x: 0, y: distance }
      const objects = selectedObjects.map((object): CanvasObjectPosition => {
        const source = object.kind === 'frame'
          ? frames.find((frame) => frame.frameId === object.id)
          : sections.find((section) => section.sectionId === object.id)
        if (!source) throw new Error('Selected Canvas object is missing')
        return { ...object, x: source.x + delta.x, y: source.y + delta.y }
      })
      void performCommand({ type: 'move', objects })
    }
  }, [
    archivable,
    contextMenu,
    duplicateSelection,
    duplicable,
    fitAll,
    focusSelection,
    frames,
    groupSelection,
    history.canRedo,
    history.canUndo,
    onOpenFrame,
    onSectionSelectionChange,
    onSelectionChange,
    performCommand,
    performHistory,
    previewableFrame,
    sections,
    selectedObjects,
    ungroupSelection,
  ])

  const selectForContextMenu = useCallback((
    kind: 'frame' | 'section',
    id: string,
    event: React.MouseEvent,
  ) => {
    event.preventDefault()
    event.stopPropagation()
    if (kind === 'frame' && !selectedFrameIds.has(id)) {
      onSelectionChange(new Set([id]))
      onSectionSelectionChange(new Set())
    }
    if (kind === 'section' && !selectedSectionIds.has(id)) {
      onSelectionChange(new Set())
      onSectionSelectionChange(new Set([id]))
    }
    setContextMenu({ x: event.clientX, y: event.clientY })
  }, [
    onSectionSelectionChange,
    onSelectionChange,
    selectedFrameIds,
    selectedSectionIds,
  ])

  const selectFrame = useCallback((frameId: string, additive: boolean) => {
    panZoom.markUserInteraction()
    const next = additive ? new Set(selectedFrameIds) : new Set<string>()
    if (additive && next.has(frameId)) next.delete(frameId)
    else next.add(frameId)
    if (!additive) onSectionSelectionChange(new Set())
    onSelectionChange(next)
  }, [
    onSectionSelectionChange,
    onSelectionChange,
    panZoom.markUserInteraction,
    selectedFrameIds,
  ])

  const confirmArchive = useCallback(() => {
    setDeleteDialogOpen(false)
    if (!archivable) return
    void performCommand({ type: 'archive', objects: selectedObjects })
  }, [archivable, performCommand, selectedObjects])

  const renameSection = useCallback((section: CanvasSection, title: string) => {
    setRenamingSectionId(null)
    const normalized = title.trim()
    if (!normalized || normalized === section.title) return
    void performCommand({
      type: 'rename_section',
      section: sectionObjectRef(section),
      title: normalized,
    })
  }, [performCommand])

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      role="region"
      aria-label="设计画布"
      className="canvas-grid relative h-full w-full overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
      style={backgrounded ? { visibility: 'hidden' } : undefined}
      onKeyDown={onKeyDown}
    >
      <div
        ref={panZoom.containerRef}
        className={`absolute inset-0 select-none ${panZoom.isPanning || spacePressed ? 'cursor-grabbing' : 'cursor-default'}`}
        style={{ touchAction: 'none' }}
        onPointerDown={beginBackgroundGesture}
        onPointerMove={onPointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={cancelPointer}
        onContextMenu={(event) => {
          if (!(event.target as HTMLElement).closest('[data-canvas-object]')) {
            event.preventDefault()
            setContextMenu(null)
          }
        }}
      >
        <div
          className="absolute left-0 top-0 origin-top-left will-change-transform"
          style={{ transform: panZoom.transform }}
        >
          {sections.map((section) => {
            const position = localSectionPositions.get(section.sectionId) ?? section
            const selected = selectedSectionIds.has(section.sectionId)
            return (
              <div
                key={section.sectionId}
                data-canvas-object="section"
                onContextMenu={(event) => selectForContextMenu('section', section.sectionId, event)}
                className={`absolute border bg-[var(--alpha-dark-2)] ${
                  selected
                    ? 'border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]/25'
                    : 'border-dashed border-[var(--color-border-base)] hover:border-[var(--color-text-faint)]'
                }`}
                style={{
                  left: position.x,
                  top: position.y,
                  width: section.width,
                  height: section.height,
                }}
              >
                <button
                  type="button"
                  aria-pressed={selected}
                  aria-label={`${section.title}${selected ? '，已选择' : ''}`}
                  onPointerDown={(event) => startObjectDrag('section', section.sectionId, event)}
                  onKeyDown={(event) => {
                    if (event.key !== ' ' && event.key !== 'Enter') return
                    event.preventDefault()
                    event.stopPropagation()
                    panZoom.markUserInteraction()
                    const additive = event.shiftKey || event.metaKey || event.ctrlKey
                    const next = additive ? new Set(selectedSectionIds) : new Set<string>()
                    if (additive && next.has(section.sectionId)) next.delete(section.sectionId)
                    else next.add(section.sectionId)
                    if (!additive) onSelectionChange(new Set())
                    onSectionSelectionChange(next)
                  }}
                  className="absolute inset-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
                />
                <div className="absolute -top-8 left-0 z-10 flex h-7 max-w-full items-center gap-1.5">
                  {renamingSectionId === section.sectionId ? (
                    <SectionTitleInput
                      section={section}
                      onCommit={(title) => renameSection(section, title)}
                      onCancel={() => setRenamingSectionId(null)}
                    />
                  ) : (
                    <>
                      <Group size={12} className="shrink-0 text-[var(--color-text-faint)]" aria-hidden="true" />
                      <span className="truncate text-[12px] font-medium text-[var(--color-text-muted)]">{section.title}</span>
                      {selected ? (
                        <button
                          type="button"
                          title="重命名分组"
                          aria-label="重命名分组"
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation()
                            setRenamingSectionId(section.sectionId)
                          }}
                          className="flex h-6 w-6 items-center justify-center text-[var(--color-text-faint)] hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
                        >
                          <Pencil size={11} aria-hidden="true" />
                        </button>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            )
          })}

          {frames.map((frame) => (
            <CanvasFrameCard
              key={frame.frameId}
              frame={frame}
              versionLabel={versionLabels.get(frame.frameId) ?? 'V1'}
              selected={selectedFrameIds.has(frame.frameId)}
              reloadKey={reloadKey}
              position={localFramePositions.get(frame.frameId)}
              onPointerDown={startObjectDrag}
              onSelect={selectFrame}
              onOpen={onOpenFrame}
              onContextMenu={selectForContextMenu}
            />
          ))}

          {marqueeRect ? (
            <div
              className="pointer-events-none absolute border border-[var(--color-accent)] bg-[var(--color-accent)]/10"
              style={{
                left: marqueeRect.x,
                top: marqueeRect.y,
                width: marqueeRect.width,
                height: marqueeRect.height,
              }}
            />
          ) : null}
        </div>
      </div>

      {selectedObjects.length > 0 ? (
        <SelectionToolbar
          count={selectedObjects.length}
          busy={busy}
          previewable={Boolean(previewableFrame)}
          duplicable={duplicable}
          groupable={selectedFrames.length >= 2 && selectedSectionIds.size === 0}
          ungroupable={selectedSections.length > 0}
          archivable={archivable}
          onPreview={() => previewableFrame && onOpenFrame(previewableFrame.frameId)}
          onDuplicate={duplicateSelection}
          onGroup={groupSelection}
          onUngroup={ungroupSelection}
          onArchive={() => setDeleteDialogOpen(true)}
          onFocus={focusSelection}
        />
      ) : null}

      <ZoomToolbar
        zoom={panZoom.viewport.zoom}
        onZoomIn={panZoom.zoomIn}
        onZoomOut={panZoom.zoomOut}
        onReset={() => panZoom.zoomTo(1)}
        onFitAll={fitAll}
        onFocusSelection={focusSelection}
        canFocusSelection={Boolean(selectedBounds)}
        history={history}
        busy={busy}
        onUndo={() => void performHistory('undo')}
        onRedo={() => void performHistory('redo')}
      />

      {contextMenu ? createPortal(
        <CanvasContextMenu
          position={contextMenu}
          onClose={() => {
            setContextMenu(null)
            rootRef.current?.focus({ preventScroll: true })
          }}
          previewable={Boolean(previewableFrame)}
          duplicable={duplicable}
          groupable={selectedFrames.length >= 2 && selectedSectionIds.size === 0}
          ungroupable={selectedSections.length > 0}
          archivable={archivable}
          onPreview={() => {
            setContextMenu(null)
            if (previewableFrame) onOpenFrame(previewableFrame.frameId)
          }}
          onDuplicate={duplicateSelection}
          onGroup={groupSelection}
          onUngroup={ungroupSelection}
          onArchive={() => {
            setContextMenu(null)
            setDeleteDialogOpen(true)
          }}
        />,
        document.body,
      ) : null}

      {deleteDialogOpen ? createPortal(
        <DeleteCanvasObjectsDialog
          count={selectedObjects.length}
          onCancel={() => setDeleteDialogOpen(false)}
          onConfirm={confirmArchive}
        />,
        document.body,
      ) : null}
    </div>
  )
}

const CanvasFrameCard = memo(function CanvasFrameCard({
  frame,
  versionLabel,
  selected,
  reloadKey,
  position,
  onPointerDown,
  onSelect,
  onOpen,
  onContextMenu,
}: {
  frame: CanvasFrame
  versionLabel: string
  selected: boolean
  reloadKey: number
  position?: { x: number; y: number }
  onPointerDown: (kind: 'frame' | 'section', id: string, event: React.PointerEvent) => void
  onSelect: (frameId: string, additive: boolean) => void
  onOpen: (frameId: string) => void
  onContextMenu: (
    kind: 'frame' | 'section',
    id: string,
    event: React.MouseEvent,
  ) => void
}) {
  const device = toPreviewDevice(frame.deviceType)
  const deviceSize = DEVICE_SIZES[device]
  const scale = frame.width / deviceSize.w
  const previewUrl = frame.status === 'done'
    ? frame.contentUrl
    : frame.status === 'generating'
      ? frame.baseContentUrl
      : undefined
  const clickable = frame.status === 'done'

  return (
    <article
      data-canvas-object="frame"
      className={`group absolute ${selected ? 'z-10' : 'z-0'}`}
      style={{
        left: position?.x ?? frame.x,
        top: position?.y ?? frame.y,
        width: frame.width,
      }}
      onContextMenu={(event) => onContextMenu('frame', frame.frameId, event)}
    >
      <div className="absolute -top-8 left-0 flex h-7 w-full items-center gap-1.5 text-[12px] text-[var(--color-text-muted)]">
        <span className="shrink-0 bg-[var(--color-bg-layer-2)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--color-text-faint)]">{versionLabel}</span>
        <FileCode size={12} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate" title={frame.title}>{frame.title}</span>
        <FrameStatus frame={frame} />
      </div>
      <div
        className={`relative overflow-hidden bg-[var(--color-bg-base)] shadow-[var(--elevation-floating)] transition-shadow ${
          selected
            ? 'cursor-move ring-2 ring-[var(--color-accent)] ring-offset-2 ring-offset-[var(--color-bg-deep)]'
            : 'cursor-default group-hover:shadow-[var(--elevation-overlay)]'
        }`}
        style={{ width: frame.width, height: frame.height }}
      >
        {previewUrl ? (
          <iframe
            key={`${frame.frameId}-${reloadKey}`}
            src={withReload(previewUrl, reloadKey)}
            className="pointer-events-none border-0"
            loading="lazy"
            style={{
              width: deviceSize.w,
              height: Math.ceil(frame.height / scale),
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
            sandbox="allow-scripts"
            title={frame.title}
            tabIndex={-1}
          />
        ) : frame.status === 'error' ? (
          <FrameError error={frame.error} />
        ) : frame.status === 'incomplete' ? (
          <FrameIncomplete />
        ) : (
          <FrameGenerating />
        )}
        {frame.status === 'generating' && previewUrl ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[var(--alpha-dark-30)]">
            <span className="flex items-center gap-2 bg-[var(--color-bg-base)] px-3 py-2 text-[11px] font-medium text-[var(--color-text-base)] shadow-[var(--elevation-raised)]">
              <Loader2 size={12} className="animate-spin text-[var(--color-accent)] motion-reduce:animate-none" aria-hidden="true" />
              生成中…
            </span>
          </div>
        ) : null}
      </div>
      <button
        type="button"
        aria-pressed={selected}
        aria-label={`${versionLabel} ${frame.title}${selected ? '，已选择' : ''}`}
        onPointerDown={(event) => onPointerDown('frame', frame.frameId, event)}
        onDoubleClick={(event) => {
          event.stopPropagation()
          if (clickable) onOpen(frame.frameId)
        }}
        onKeyDown={(event) => {
          if (event.key === ' ') {
            event.preventDefault()
            event.stopPropagation()
            onSelect(frame.frameId, event.shiftKey || event.metaKey || event.ctrlKey)
          } else if (event.key === 'Enter' && clickable) {
            event.preventDefault()
            event.stopPropagation()
            onOpen(frame.frameId)
          }
        }}
        className="absolute inset-0 z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
      />
      {clickable ? (
        <button
          type="button"
          title="打开交互预览"
          aria-label={`打开 ${frame.title} 的交互预览`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            onOpen(frame.frameId)
          }}
          className={`absolute right-3 top-3 z-20 flex h-9 w-9 items-center justify-center bg-[var(--color-bg-base)] text-[var(--color-text-muted)] shadow-[var(--elevation-raised)] transition-[opacity,color] hover:text-[var(--color-text-base)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
            selected ? 'opacity-100' : 'opacity-70 group-hover:opacity-100'
          }`}
        >
          <Maximize2 size={14} aria-hidden="true" />
        </button>
      ) : null}
    </article>
  )
})

function FrameStatus({ frame }: { frame: CanvasFrame }) {
  if (frame.status === 'generating') return <span className="flex items-center gap-1 text-[10px] text-[var(--color-accent-subtle-fg)]"><Loader2 size={10} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />生成中</span>
  if (frame.status === 'error') return <span className="text-[10px] text-[var(--color-state-danger-fg)]">失败</span>
  if (frame.status === 'incomplete') return <span className="text-[10px] text-[var(--color-text-faint)]">未完成</span>
  return null
}

function FrameGenerating() {
  return <div className="absolute inset-0 animate-pulse bg-[var(--color-bg-layer-1)] motion-reduce:animate-none"><div className="m-5 h-4 w-2/5 bg-[var(--color-bg-layer-3)]" /><div className="mx-5 mt-4 h-32 bg-[var(--color-bg-layer-2)]" /><div className="mx-5 mt-4 h-3 bg-[var(--color-bg-layer-3)]" /></div>
}

function FrameError({ error }: { error: string }) {
  return <div className="absolute inset-0 flex flex-col items-center justify-center bg-[var(--color-state-danger-bg)] px-8 text-center"><AlertCircle size={24} className="text-[var(--color-state-danger-fg)]" aria-hidden="true" /><span className="mt-2 text-[12px] font-medium text-[var(--color-state-danger-fg)]">生成失败</span><span className="mt-1 line-clamp-3 text-[11px] text-[var(--color-state-danger-fg)]/70">{error}</span></div>
}

function FrameIncomplete() {
  return <div className="absolute inset-0 flex flex-col items-center justify-center bg-[var(--color-bg-layer-1)]"><FileCode size={24} className="text-[var(--color-text-faint)]" aria-hidden="true" /><span className="mt-2 text-[12px] text-[var(--color-text-muted)]">设计稿未完成</span></div>
}

function SelectionToolbar({
  count,
  busy,
  previewable,
  duplicable,
  groupable,
  ungroupable,
  archivable,
  onPreview,
  onDuplicate,
  onGroup,
  onUngroup,
  onArchive,
  onFocus,
}: {
  count: number
  busy: boolean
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
  onFocus: () => void
}) {
  return (
    <div className="absolute left-1/2 top-3 z-30 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center overflow-x-auto overscroll-contain border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-overlay)]" role="toolbar" aria-label="画布对象操作">
      <span className="min-w-14 border-r border-[var(--color-border-base)] px-2 text-center text-[10px] tabular-nums text-[var(--color-text-faint)]">已选 {count}</span>
      <ToolbarButton label="交互预览" disabled={!previewable || busy} onClick={onPreview}><Maximize2 size={14} /></ToolbarButton>
      <ToolbarButton label="聚焦选择 (⇧2)" disabled={busy} onClick={onFocus}><Focus size={14} /></ToolbarButton>
      <ToolbarButton label="复制 (⌘D)" disabled={!duplicable || busy} onClick={onDuplicate}><Copy size={14} /></ToolbarButton>
      <ToolbarButton label="编组 (⌘G)" disabled={!groupable || busy} onClick={onGroup}><Group size={14} /></ToolbarButton>
      <ToolbarButton label="取消编组 (⇧⌘G)" disabled={!ungroupable || busy} onClick={onUngroup}><Ungroup size={14} /></ToolbarButton>
      <ToolbarButton label="移出画布 (Delete)" disabled={!archivable || busy} danger onClick={onArchive}><Trash2 size={14} /></ToolbarButton>
    </div>
  )
}

function ZoomToolbar({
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
    <div className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 z-20 flex max-w-[calc(100%-32px)] items-center overflow-x-auto overscroll-contain border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-raised)]" role="group" aria-label="画布视图">
      <ToolbarButton label="撤销 (⌘Z)" disabled={!history.canUndo || busy} onClick={onUndo}><Undo2 size={14} /></ToolbarButton>
      <ToolbarButton label="重做 (⇧⌘Z)" disabled={!history.canRedo || busy} onClick={onRedo}><Redo2 size={14} /></ToolbarButton>
      <span className="h-5 w-px bg-[var(--color-border-base)]" aria-hidden="true" />
      <ToolbarButton label="缩小" onClick={onZoomOut}><Minus size={14} /></ToolbarButton>
      <button type="button" title="恢复 100%" onClick={onReset} className="h-9 min-w-14 border-x border-[var(--color-border-base)] px-2 text-[11px] tabular-nums text-[var(--color-text-muted)] hover:bg-[var(--alpha-dark-4)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">{Math.round(zoom * 100)}%</button>
      <ToolbarButton label="放大" onClick={onZoomIn}><Plus size={14} /></ToolbarButton>
      <span className="h-5 w-px bg-[var(--color-border-base)]" aria-hidden="true" />
      <ToolbarButton label="适配全部 (⇧1)" onClick={onFitAll}><Scan size={14} /></ToolbarButton>
      <ToolbarButton label="聚焦选择 (⇧2)" disabled={!canFocusSelection} onClick={onFocusSelection}><Focus size={14} /></ToolbarButton>
    </div>
  )
}

function CanvasContextMenu({ position, previewable, duplicable, groupable, ungroupable, archivable, onPreview, onDuplicate, onGroup, onUngroup, onArchive, onClose }: {
  position: ContextMenuState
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
  onClose: () => void
}) {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [renderPosition, setRenderPosition] = useState(position)
  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const rect = menu.getBoundingClientRect()
    setRenderPosition({
      x: clampMenuAxis(
        position.x,
        window.innerWidth - rect.width - CONTEXT_MENU_VIEWPORT_GUTTER_PX,
      ),
      y: clampMenuAxis(
        position.y,
        window.innerHeight - rect.height - CONTEXT_MENU_VIEWPORT_GUTTER_PX,
      ),
    })
  }, [position])
  useEffect(() => {
    const firstItem = menuItems(menuRef.current)[0]
    requestAnimationFrame(() => firstItem?.focus({ preventScroll: true }))
  }, [])

  return (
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
      <ContextItem label="交互预览" shortcut="Enter" disabled={!previewable} onClick={onPreview}><Maximize2 size={13} /></ContextItem>
      <ContextItem label="复制" shortcut="⌘D" disabled={!duplicable} onClick={onDuplicate}><Copy size={13} /></ContextItem>
      <ContextItem label="编组" shortcut="⌘G" disabled={!groupable} onClick={onGroup}><Group size={13} /></ContextItem>
      <ContextItem label="取消编组" shortcut="⇧⌘G" disabled={!ungroupable} onClick={onUngroup}><Ungroup size={13} /></ContextItem>
      <div className="my-1 h-px bg-[var(--color-border-base)]" />
      <ContextItem label="移出画布" shortcut="⌫" disabled={!archivable} danger onClick={onArchive}><Trash2 size={13} /></ContextItem>
    </div>
  )
}

function ContextItem({ label, shortcut, disabled, danger = false, onClick, children }: {
  label: string
  shortcut: string
  disabled: boolean
  danger?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button type="button" role="menuitem" disabled={disabled} onClick={onClick} className={`flex h-8 w-full items-center gap-2 px-2 text-left text-[12px] disabled:opacity-35 ${danger ? 'text-[var(--color-state-danger-fg)]' : 'text-[var(--color-text-base)]'} hover:bg-[var(--alpha-dark-4)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]`}>
      <span aria-hidden="true">{children}</span>
      <span className="flex-1">{label}</span>
      <span className="text-[10px] text-[var(--color-text-faint)]">{shortcut}</span>
    </button>
  )
}

function ToolbarButton({ label, disabled = false, danger = false, onClick, children }: {
  label: string
  disabled?: boolean
  danger?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button type="button" title={label} aria-label={label} disabled={disabled} onClick={onClick} className={`flex h-9 w-9 items-center justify-center transition-colors disabled:opacity-30 ${danger ? 'text-[var(--color-state-danger-fg)]' : 'text-[var(--color-text-faint)]'} hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]`}>
      <span aria-hidden="true">{children}</span>
    </button>
  )
}

function SectionTitleInput({ section, onCommit, onCancel }: {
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

function DeleteCanvasObjectsDialog({ count, onCancel, onConfirm }: {
  count: number
  onCancel: () => void
  onConfirm: () => void
}) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    return activateBodyModal(dialog)
  }, [])
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center overscroll-contain bg-[var(--alpha-dark-30)] p-[max(1rem,env(safe-area-inset-bottom))]" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel() }}>
      <div ref={ref} role="alertdialog" aria-modal="true" aria-labelledby="canvas-delete-title" aria-describedby="canvas-delete-description" tabIndex={-1} onKeyDown={(event) => { if (event.key === 'Escape') onCancel(); trapModalTab(event.nativeEvent, event.currentTarget) }} className="w-full max-w-sm border border-[var(--color-border-base)] bg-[var(--color-bg-base)] p-5 shadow-[var(--elevation-overlay)]">
        <h2 id="canvas-delete-title" className="text-[15px] font-semibold text-[var(--color-text-base)]">将 {count} 个对象移出画布？</h2>
        <p id="canvas-delete-description" className="mt-2 text-[12px] leading-5 text-[var(--color-text-muted)]">设计稿快照不会被覆盖，可使用撤销恢复此次操作。</p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="h-9 border border-[var(--color-border-base)] px-3 text-[12px] text-[var(--color-text-base)] hover:bg-[var(--alpha-dark-4)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">取消</button>
          <button type="button" onClick={onConfirm} className="h-9 bg-[var(--color-state-danger-fg)] px-3 text-[12px] font-medium text-white hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">移出画布</button>
        </div>
      </div>
    </div>
  )
}

function selectionObjectRefs(
  frames: readonly CanvasFrame[],
  sections: readonly CanvasSection[],
  selectedFrameIds: ReadonlySet<string>,
  selectedSectionIds: ReadonlySet<string>,
): CanvasObjectRef[] {
  return [
    ...frames.filter((frame) => (
      selectedFrameIds.has(frame.frameId)
      && (!frame.sectionId || !selectedSectionIds.has(frame.sectionId))
    )).map(frameObjectRef),
    ...sections.filter((section) => selectedSectionIds.has(section.sectionId)).map(sectionObjectRef),
  ]
}

function frameObjectRef(frame: CanvasFrame) {
  return { kind: 'frame' as const, id: frame.frameId, updatedAt: frame.updatedAt }
}

function sectionObjectRef(section: CanvasSection) {
  return { kind: 'section' as const, id: section.sectionId, updatedAt: section.updatedAt }
}

function withReload(contentUrl: string, reloadKey: number): string {
  if (!reloadKey || contentUrl.startsWith('data:')) return contentUrl
  return `${contentUrl}${contentUrl.includes('?') ? '&' : '?'}reload=${reloadKey}`
}

function clampMenuAxis(value: number, maximum: number): number {
  return Math.max(
    CONTEXT_MENU_VIEWPORT_GUTTER_PX,
    Math.min(value, maximum),
  )
}

function menuItems(root: HTMLElement | null): HTMLButtonElement[] {
  if (!root) return []
  return [...root.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')]
}
