import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  CANVAS_LAYOUT,
  type CanvasHistoryState,
  type CanvasMutationCommand,
  type CanvasObjectPosition,
  type CanvasObjectRef,
  type CanvasOperationResult,
} from '@design-agent/shared'
import type { CanvasFrame, CanvasSection } from '../../types'
import {
  canvasContentBounds,
  frameRect,
  intersects,
  latestFrameBatch,
  rectFromPoints,
  selectionBounds,
  type CanvasRect,
} from './canvasGeometry'
import { usePanZoom } from './usePanZoom'
import {
  CanvasContextMenu,
  CanvasDeleteDialog,
  CanvasSelectionToolbar,
  CanvasZoomToolbar,
} from './canvas-board-controls.js'
import { CanvasFrameCard } from './canvas-frame-card.js'
import {
  frameObjectRef,
  sectionObjectRef,
  selectionObjectRefs,
} from './canvas-object-refs.js'
import { CanvasSectionCard } from './canvas-section-card.js'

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

const DRAG_THRESHOLD_PX = 3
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
  const {
    containerRef,
    focusRect,
    hasUserInteracted,
    markUserInteraction,
  } = panZoom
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
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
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
    if (frames.length === 0 || hasUserInteracted()) return
    const candidates = previous.size === 0 ? latestFrameBatch(frames) : added
    const target = candidates.find((frame) => (
      !frame.generationId || !focusedGenerationIdsRef.current.has(frame.generationId)
    ))
    if (!target) return
    if (target.generationId) focusedGenerationIdsRef.current.add(target.generationId)
    requestAnimationFrame(() => focusRect(frameRect(target), NEW_BATCH_FOCUS_MAX_ZOOM))
  }, [focusRect, frames, hasUserInteracted])

  useEffect(() => {
    if (previousFocusModeRef.current === focusMode) return
    previousFocusModeRef.current = focusMode
    const target = selectedBounds
      ?? (latestFrameBatch(frames)[0] ? frameRect(latestFrameBatch(frames)[0]!) : null)
      ?? contentBounds
    if (!target) return
    requestAnimationFrame(() => focusRect(target, FOCUS_MODE_MAX_ZOOM))
  }, [contentBounds, focusMode, focusRect, frames, selectedBounds])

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
    markUserInteraction()
    focusRect(selectedBounds, USER_FOCUS_MAX_ZOOM)
  }, [focusRect, markUserInteraction, selectedBounds])

  const fitAll = useCallback(() => {
    if (!contentBounds) return
    markUserInteraction()
    focusRect(contentBounds, USER_FOCUS_MAX_ZOOM)
  }, [contentBounds, focusRect, markUserInteraction])

  const startObjectDrag = useCallback((
    kind: 'frame' | 'section',
    id: string,
    event: React.PointerEvent,
  ) => {
    if (event.button !== 0 || spacePressed || busy) return
    event.preventDefault()
    event.stopPropagation()
    markUserInteraction()
    rootRef.current?.focus({ preventScroll: true })
    setContextMenu(null)
    const modifierAdditive = event.shiftKey || event.metaKey || event.ctrlKey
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
    containerRef.current?.setPointerCapture(event.pointerId)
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
    containerRef,
    markUserInteraction,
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
    markUserInteraction()
    const next = additive ? new Set(selectedFrameIds) : new Set<string>()
    if (additive && next.has(frameId)) next.delete(frameId)
    else next.add(frameId)
    if (!additive) onSectionSelectionChange(new Set())
    onSelectionChange(next)
  }, [
    onSectionSelectionChange,
    onSelectionChange,
    markUserInteraction,
    selectedFrameIds,
  ])

  const selectSection = useCallback((sectionId: string, additive: boolean) => {
    markUserInteraction()
    const next = additive ? new Set(selectedSectionIds) : new Set<string>()
    if (additive && next.has(sectionId)) next.delete(sectionId)
    else next.add(sectionId)
    if (!additive) onSelectionChange(new Set())
    onSectionSelectionChange(next)
  }, [
    markUserInteraction,
    onSectionSelectionChange,
    onSelectionChange,
    selectedSectionIds,
  ])

  const startSectionRename = useCallback((sectionId: string) => {
    setRenamingSectionId(sectionId)
  }, [])

  const cancelSectionRename = useCallback(() => {
    setRenamingSectionId(null)
  }, [])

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
          {sections.map((section) => (
            <CanvasSectionCard
              key={section.sectionId}
              section={section}
              position={localSectionPositions.get(section.sectionId)}
              selected={selectedSectionIds.has(section.sectionId)}
              renaming={renamingSectionId === section.sectionId}
              onPointerDown={startObjectDrag}
              onContextMenu={selectForContextMenu}
              onSelect={selectSection}
              onRenameStart={startSectionRename}
              onRenameCancel={cancelSectionRename}
              onRename={renameSection}
            />
          ))}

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
        <CanvasSelectionToolbar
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

      <CanvasZoomToolbar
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

      {contextMenu ? (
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
        />
      ) : null}

      <CanvasDeleteDialog
        open={deleteDialogOpen}
        count={selectedObjects.length}
        onCancel={() => setDeleteDialogOpen(false)}
        onConfirm={confirmArchive}
      />
    </div>
  )
}
