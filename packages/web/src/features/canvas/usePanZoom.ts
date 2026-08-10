import { useCallback, useEffect, useRef, useState } from 'react'
import type { CanvasRect } from './canvasGeometry'

const MIN_ZOOM = 0.02
const MAX_ZOOM = 4
const VIEWPORT_PADDING = 24
const WHEEL_ZOOM_FACTOR = 1.1
const BUTTON_ZOOM_FACTOR = 1.2

export interface CanvasViewport {
  x: number
  y: number
  zoom: number
}

type Gesture =
  | { mode: 'pan'; startX: number; startY: number; startViewport: CanvasViewport }
  | { mode: 'pinch'; startDistance: number; startViewport: CanvasViewport }

interface PanZoom {
  containerRef: React.RefObject<HTMLDivElement | null>
  viewport: CanvasViewport
  transform: string
  panHandlers: {
    onPointerMove: (event: React.PointerEvent) => void
    onPointerUp: (event: React.PointerEvent) => void
    onPointerCancel: (event: React.PointerEvent) => void
  }
  startPan: (event: React.PointerEvent) => void
  zoomIn: () => void
  zoomOut: () => void
  zoomTo: (zoom: number) => void
  focusRect: (rect: CanvasRect, maximumZoom?: number) => void
  screenToWorld: (clientX: number, clientY: number) => { x: number; y: number }
  hasUserInteracted: () => boolean
  markUserInteraction: () => void
  isPanning: boolean
}

const clampZoom = (zoom: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom))

export function usePanZoom(): PanZoom {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [viewport, setViewportState] = useState<CanvasViewport>({ x: 80, y: 40, zoom: 1 })
  const viewportRef = useRef(viewport)
  const [isPanning, setIsPanning] = useState(false)
  const interactedRef = useRef(false)
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const gestureRef = useRef<Gesture | null>(null)

  const setViewport = useCallback((next: CanvasViewport | ((value: CanvasViewport) => CanvasViewport)) => {
    setViewportState((current) => {
      const value = typeof next === 'function' ? next(current) : next
      viewportRef.current = value
      return value
    })
  }, [])

  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      interactedRef.current = true
      if (event.ctrlKey || event.metaKey) {
        const anchorX = event.clientX - rect.left
        const anchorY = event.clientY - rect.top
        const factor = event.deltaY < 0 ? WHEEL_ZOOM_FACTOR : 1 / WHEEL_ZOOM_FACTOR
        setViewport((current) => zoomAround(current, current.zoom * factor, anchorX, anchorY))
        return
      }
      if (event.deltaX === 0 && event.deltaY === 0) return
      setViewport((current) => ({
        ...current,
        x: current.x - event.deltaX,
        y: current.y - event.deltaY,
      }))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [setViewport])

  const zoomTo = useCallback((nextZoom: number) => {
    interactedRef.current = true
    const rect = containerRef.current?.getBoundingClientRect()
    const anchorX = rect ? rect.width / 2 : 0
    const anchorY = rect ? rect.height / 2 : 0
    setViewport((current) => zoomAround(current, nextZoom, anchorX, anchorY))
  }, [setViewport])

  const zoomIn = useCallback(() => zoomTo(viewportRef.current.zoom * BUTTON_ZOOM_FACTOR), [zoomTo])
  const zoomOut = useCallback(() => zoomTo(viewportRef.current.zoom / BUTTON_ZOOM_FACTOR), [zoomTo])

  const focusRect = useCallback((worldRect: CanvasRect, maximumZoom = 1.25) => {
    const container = containerRef.current?.getBoundingClientRect()
    if (!container || worldRect.width <= 0 || worldRect.height <= 0) return
    const availableWidth = Math.max(1, container.width - VIEWPORT_PADDING * 2)
    const availableHeight = Math.max(1, container.height - VIEWPORT_PADDING * 2)
    const zoom = clampZoom(Math.min(
      availableWidth / worldRect.width,
      availableHeight / worldRect.height,
      maximumZoom,
    ))
    setViewport({
      x: (container.width - worldRect.width * zoom) / 2 - worldRect.x * zoom,
      y: (container.height - worldRect.height * zoom) / 2 - worldRect.y * zoom,
      zoom,
    })
  }, [setViewport])

  const startPan = useCallback((event: React.PointerEvent) => {
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    containerRef.current?.setPointerCapture(event.pointerId)
    if (pointersRef.current.size >= 2) {
      const [first, second] = [...pointersRef.current.values()]
      gestureRef.current = {
        mode: 'pinch',
        startDistance: pointerDistance(first, second),
        startViewport: viewportRef.current,
      }
    } else {
      gestureRef.current = {
        mode: 'pan',
        startX: event.clientX,
        startY: event.clientY,
        startViewport: viewportRef.current,
      }
    }
    interactedRef.current = true
    setIsPanning(true)
  }, [])

  const onPointerMove = useCallback((event: React.PointerEvent) => {
    if (!pointersRef.current.has(event.pointerId)) return
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const gesture = gestureRef.current
    if (!gesture) return
    if (gesture.mode === 'pinch' && pointersRef.current.size >= 2) {
      const container = containerRef.current?.getBoundingClientRect()
      if (!container || gesture.startDistance === 0) return
      const [first, second] = [...pointersRef.current.values()]
      const midpointX = (first.x + second.x) / 2 - container.left
      const midpointY = (first.y + second.y) / 2 - container.top
      const zoom = clampZoom(
        gesture.startViewport.zoom
          * pointerDistance(first, second)
          / gesture.startDistance,
      )
      setViewport(zoomAround(gesture.startViewport, zoom, midpointX, midpointY))
      return
    }
    if (gesture.mode === 'pan') {
      setViewport({
        ...gesture.startViewport,
        x: gesture.startViewport.x + event.clientX - gesture.startX,
        y: gesture.startViewport.y + event.clientY - gesture.startY,
      })
    }
  }, [setViewport])

  const endPointer = useCallback((event: React.PointerEvent) => {
    pointersRef.current.delete(event.pointerId)
    try {
      containerRef.current?.releasePointerCapture(event.pointerId)
    } catch {
      // Pointer capture can already be released by the browser.
    }
    if (pointersRef.current.size === 0) {
      gestureRef.current = null
      setIsPanning(false)
    }
  }, [])

  const screenToWorld = useCallback((clientX: number, clientY: number) => {
    const container = containerRef.current?.getBoundingClientRect()
    const current = viewportRef.current
    return {
      x: ((clientX - (container?.left ?? 0)) - current.x) / current.zoom,
      y: ((clientY - (container?.top ?? 0)) - current.y) / current.zoom,
    }
  }, [])
  const hasUserInteracted = useCallback(() => interactedRef.current, [])
  const markUserInteraction = useCallback(() => {
    interactedRef.current = true
  }, [])

  return {
    containerRef,
    viewport,
    transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
    panHandlers: {
      onPointerMove,
      onPointerUp: endPointer,
      onPointerCancel: endPointer,
    },
    startPan,
    zoomIn,
    zoomOut,
    zoomTo,
    focusRect,
    screenToWorld,
    hasUserInteracted,
    markUserInteraction,
    isPanning,
  }
}

function zoomAround(
  viewport: CanvasViewport,
  nextZoom: number,
  anchorX: number,
  anchorY: number,
): CanvasViewport {
  const zoom = clampZoom(nextZoom)
  if (zoom === viewport.zoom) return viewport
  const ratio = zoom / viewport.zoom
  return {
    x: anchorX - (anchorX - viewport.x) * ratio,
    y: anchorY - (anchorY - viewport.y) * ratio,
    zoom,
  }
}

function pointerDistance(
  first: { x: number; y: number },
  second: { x: number; y: number },
): number {
  return Math.hypot(first.x - second.x, first.y - second.y)
}
