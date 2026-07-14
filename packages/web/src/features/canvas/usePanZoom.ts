import { useCallback, useEffect, useRef, useState } from 'react'

// 无限画布的平移与缩放 hook
// - 滚轮平移，⌘/Ctrl+滚轮缩放（含触控板捏合）
// - 单指/鼠标拖拽空白区域平移
// - 双指触摸捏合缩放 + 平移
// - hasUserInteracted：用户手动操作过视口后为 true，供「自动 fit 跟随新内容」判断

const MIN_ZOOM = 0.2
const MAX_ZOOM = 4

interface Viewport {
  x: number
  y: number
  zoom: number
}

type Gesture =
  | { mode: 'pan'; startX: number; startY: number; startX0: number; startY0: number }
  | { mode: 'pinch'; startDist: number; startViewport: Viewport }

interface PanZoom {
  containerRef: React.RefObject<HTMLDivElement | null>
  viewport: Viewport
  transform: string
  panHandlers: {
    onPointerDown: (e: React.PointerEvent) => void
    onPointerMove: (e: React.PointerEvent) => void
    onPointerUp: (e: React.PointerEvent) => void
    onPointerCancel: (e: React.PointerEvent) => void
  }
  zoomIn: () => void
  zoomOut: () => void
  /** 围绕视口中心缩放到指定倍率（不改变平移语义，如「回到 100%」） */
  zoomTo: (zoom: number) => void
  fitTo: (worldWidth: number, worldHeight: number) => void
  /** 用户是否手动平移/缩放过（fitTo 不计入） */
  hasUserInteracted: () => boolean
  isPanning: boolean
}

const clampZoom = (z: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z))

export function usePanZoom(): PanZoom {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [viewport, setViewport] = useState<Viewport>({ x: 80, y: 40, zoom: 1 })
  const [isPanning, setIsPanning] = useState(false)
  const interactedRef = useRef(false)
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const gestureRef = useRef<Gesture | null>(null)

  // 滚轮处理：⌘/Ctrl + 滚轮 = 缩放；普通滚轮 = 平移
  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      interactedRef.current = true

      // 缩放（⌘/Ctrl + 滚轮，或触控板捏合）
      if (e.ctrlKey || e.metaKey) {
        const ax = e.clientX - rect.left
        const ay = e.clientY - rect.top
        const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
        setViewport((v) => {
          const nextZoom = clampZoom(v.zoom * factor)
          if (nextZoom === v.zoom) return v
          const ratio = nextZoom / v.zoom
          return {
            x: ax - (ax - v.x) * ratio,
            y: ay - (ay - v.y) * ratio,
            zoom: nextZoom,
          }
        })
        return
      }

      // 平移（普通滚轮 / 触控板双指拖拽）
      if (e.deltaX === 0 && e.deltaY === 0) return
      setViewport((v) => ({
        x: v.x - e.deltaX,
        y: v.y - e.deltaY,
        zoom: v.zoom,
      }))
    }

    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // 围绕视口中心缩放
  const applyZoom = useCallback((nextZoom: number, v: Viewport): Viewport => {
    const z = clampZoom(nextZoom)
    if (z === v.zoom) return v
    const rect = containerRef.current?.getBoundingClientRect()
    const ax = rect ? rect.width / 2 : 0
    const ay = rect ? rect.height / 2 : 0
    const ratio = z / v.zoom
    return {
      x: ax - (ax - v.x) * ratio,
      y: ay - (ay - v.y) * ratio,
      zoom: z,
    }
  }, [])

  const zoomIn = useCallback(() => {
    interactedRef.current = true
    setViewport((v) => applyZoom(v.zoom * 1.2, v))
  }, [applyZoom])

  const zoomOut = useCallback(() => {
    interactedRef.current = true
    setViewport((v) => applyZoom(v.zoom / 1.2, v))
  }, [applyZoom])

  const zoomTo = useCallback((zoom: number) => {
    interactedRef.current = true
    setViewport((v) => applyZoom(zoom, v))
  }, [applyZoom])

  // 适配屏幕：让给定尺寸的世界内容居中显示（程序触发，不计入用户操作）
  const fitTo = useCallback((worldWidth: number, worldHeight: number) => {
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect || !worldWidth || !worldHeight) return
    const padding = 60
    const sx = (rect.width - padding * 2) / worldWidth
    const sy = (rect.height - padding * 2) / worldHeight
    const zoom = clampZoom(Math.min(sx, sy, 1.5))
    const x = (rect.width - worldWidth * zoom) / 2
    const y = (rect.height - worldHeight * zoom) / 2
    setViewport({ x, y, zoom })
  }, [])

  const pinchDist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.hypot(a.x - b.x, a.y - b.y)

  // 指针按下：记录指针；两指 → 捏合手势；单指按在空白区域 → 平移
  const onPointerDown = useCallback((e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

    if (pointersRef.current.size === 2) {
      const [p1, p2] = [...pointersRef.current.values()]
      setViewport((v) => {
        gestureRef.current = { mode: 'pinch', startDist: pinchDist(p1, p2), startViewport: v }
        return v
      })
      interactedRef.current = true
      containerRef.current?.setPointerCapture(e.pointerId)
      setIsPanning(true)
      return
    }

    if (e.target !== containerRef.current) return
    containerRef.current?.setPointerCapture(e.pointerId)
    setViewport((v) => {
      gestureRef.current = {
        mode: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        startX0: v.x,
        startY0: v.y,
      }
      return v
    })
    interactedRef.current = true
    setIsPanning(true)
  }, [])

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const g = gestureRef.current
    if (!pointersRef.current.has(e.pointerId)) return
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (!g) return

    if (g.mode === 'pinch' && pointersRef.current.size >= 2) {
      const rect = containerRef.current?.getBoundingClientRect()
      if (!rect) return
      const [p1, p2] = [...pointersRef.current.values()]
      const dist = pinchDist(p1, p2)
      if (g.startDist === 0) return
      const midX = (p1.x + p2.x) / 2 - rect.left
      const midY = (p1.y + p2.y) / 2 - rect.top
      const sv = g.startViewport
      const zoom = clampZoom(sv.zoom * (dist / g.startDist))
      // 保持捏合中点下的世界坐标不动（中点移动同时实现双指平移）
      setViewport({
        x: midX - ((midX - sv.x) / sv.zoom) * zoom,
        y: midY - ((midY - sv.y) / sv.zoom) * zoom,
        zoom,
      })
      return
    }

    if (g.mode === 'pan') {
      const dx = e.clientX - g.startX
      const dy = e.clientY - g.startY
      setViewport((v) => {
        if (v.x === g.startX0 + dx && v.y === g.startY0 + dy) return v
        return { x: g.startX0 + dx, y: g.startY0 + dy, zoom: v.zoom }
      })
    }
  }, [])

  const endPointer = useCallback((e: React.PointerEvent) => {
    pointersRef.current.delete(e.pointerId)
    try {
      containerRef.current?.releasePointerCapture(e.pointerId)
    } catch {
      // 已释放，忽略
    }
    // 捏合中抬起一指 / 平移结束：直接结束手势，剩余手指重新按下再开始新手势
    if (pointersRef.current.size < 2 && gestureRef.current) {
      gestureRef.current = null
      setIsPanning(false)
    }
  }, [])

  return {
    containerRef,
    viewport,
    transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
    panHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endPointer,
      onPointerCancel: endPointer,
    },
    zoomIn,
    zoomOut,
    zoomTo,
    fitTo,
    hasUserInteracted: () => interactedRef.current,
    isPanning,
  }
}
