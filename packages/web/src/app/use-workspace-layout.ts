import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

export const WORKSPACE_LAYOUT = {
  desktopBreakpoint: 1_024,
  sidebarWidth: 272,
  chatMinWidth: 420,
  canvasMinWidth: 320,
  canvasMaxWidth: 840,
  defaultCanvasRatio: 0.42,
  resizeStep: 24,
} as const

const PANEL_STORAGE_KEYS = {
  leftOpen: 'da.leftPanelOpen',
  rightOpen: 'da.rightPanelOpen',
  canvasWidth: 'da.canvasPanelWidth.v3',
} as const

export function maximumCanvasWidth(viewportWidth: number, leftOpen: boolean): number {
  const sidebarWidth = leftOpen ? WORKSPACE_LAYOUT.sidebarWidth : 0
  return Math.max(
    WORKSPACE_LAYOUT.canvasMinWidth,
    Math.min(
      WORKSPACE_LAYOUT.canvasMaxWidth,
      viewportWidth - sidebarWidth - WORKSPACE_LAYOUT.chatMinWidth,
    ),
  )
}

export function clampCanvasWidth(
  width: number,
  viewportWidth: number,
  leftOpen: boolean,
): number {
  return Math.min(
    maximumCanvasWidth(viewportWidth, leftOpen),
    Math.max(WORKSPACE_LAYOUT.canvasMinWidth, width),
  )
}

export function defaultCanvasWidth(viewportWidth: number, leftOpen = true): number {
  return clampCanvasWidth(
    Math.round(viewportWidth * WORKSPACE_LAYOUT.defaultCanvasRatio),
    viewportWidth,
    leftOpen,
  )
}

export function canvasPanelRevealTarget(input: {
  frameCount: number
  previousFrameCount: number
  hadCanvasContent: boolean
  isRunning: boolean
  desktopLayout: boolean
}): 'desktop' | 'mobile' | null {
  if (
    !input.desktopLayout
    && input.isRunning
    && input.frameCount > input.previousFrameCount
  ) return 'mobile'
  if (input.desktopLayout && input.frameCount > 0 && !input.hadCanvasContent) {
    return 'desktop'
  }
  return null
}

function currentViewportWidth(): number {
  return typeof window === 'undefined' ? 1_280 : window.innerWidth
}

function loadPersisted(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key)
    if (value === '1') return true
    if (value === '0') return false
  } catch { /* ignore unavailable storage */ }
  return fallback
}

export function useWorkspaceLayout() {
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const [mobileCanvasOpen, setMobileCanvasOpen] = useState(false)
  const [canvasFocused, setCanvasFocused] = useState(false)
  const [desktopLayout, setDesktopLayout] = useState(
    () => currentViewportWidth() >= WORKSPACE_LAYOUT.desktopBreakpoint,
  )
  const [leftPanelOpen, setLeftPanelOpen] = useState(
    () => loadPersisted(PANEL_STORAGE_KEYS.leftOpen, true),
  )
  const [rightPanelOpen, setRightPanelOpen] = useState(
    () => loadPersisted(PANEL_STORAGE_KEYS.rightOpen, false),
  )
  const [canvasPanelLoaded, setCanvasPanelLoaded] = useState(() => (
    desktopLayout ? rightPanelOpen : mobileCanvasOpen
  ))
  const preferredCanvasWidthRef = useRef<number | null>(null)
  const [rightPanelWidth, setRightPanelWidth] = useState(() => {
    const viewportWidth = currentViewportWidth()
    try {
      const leftOpen = loadPersisted(PANEL_STORAGE_KEYS.leftOpen, true)
      const saved = Number(localStorage.getItem(PANEL_STORAGE_KEYS.canvasWidth))
      if (Number.isFinite(saved) && saved > 0) {
        preferredCanvasWidthRef.current = saved
        return clampCanvasWidth(saved, viewportWidth, leftOpen)
      }
      return defaultCanvasWidth(viewportWidth, leftOpen)
    } catch { /* ignore unavailable storage */ }
    return defaultCanvasWidth(viewportWidth)
  })
  const resizeDragRef = useRef<{ startX: number; startWidth: number } | null>(null)
  const hadCanvasContentRef = useRef(false)
  const previousFrameCountRef = useRef(0)
  const previousDesktopLayoutRef = useRef(desktopLayout)

  const canvasPanelVisible = desktopLayout ? rightPanelOpen : mobileCanvasOpen
  const rightPanelMaxWidth = maximumCanvasWidth(currentViewportWidth(), leftPanelOpen)

  useEffect(() => {
    const media = window.matchMedia(`(min-width: ${WORKSPACE_LAYOUT.desktopBreakpoint}px)`)
    const update = () => setDesktopLayout(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    if (canvasPanelVisible) setCanvasPanelLoaded(true)
  }, [canvasPanelVisible])

  useEffect(() => {
    const wasDesktop = previousDesktopLayoutRef.current
    previousDesktopLayoutRef.current = desktopLayout
    if (wasDesktop === desktopLayout) return

    if (!desktopLayout) {
      setMobileCanvasOpen(false)
      setMobileSidebarOpen(false)
      setCanvasFocused(false)
      return
    }

    if (mobileCanvasOpen) setRightPanelOpen(true)
    if (mobileSidebarOpen) setLeftPanelOpen(true)
    setMobileCanvasOpen(false)
    setMobileSidebarOpen(false)
  }, [desktopLayout, mobileCanvasOpen, mobileSidebarOpen])

  useEffect(() => {
    try { localStorage.setItem(PANEL_STORAGE_KEYS.leftOpen, leftPanelOpen ? '1' : '0') } catch {}
  }, [leftPanelOpen])

  useEffect(() => {
    try { localStorage.setItem(PANEL_STORAGE_KEYS.rightOpen, rightPanelOpen ? '1' : '0') } catch {}
  }, [rightPanelOpen])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (event.key === 'b') {
        event.preventDefault()
        if (desktopLayout) setLeftPanelOpen(value => !value)
        else setMobileSidebarOpen(value => !value)
      } else if (event.key === 'j') {
        event.preventDefault()
        if (!desktopLayout) {
          setMobileCanvasOpen(value => !value)
          return
        }
        setCanvasFocused(false)
        setRightPanelOpen(value => !value)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [desktopLayout])

  useEffect(() => {
    function clampToViewport() {
      if (window.innerWidth < WORKSPACE_LAYOUT.desktopBreakpoint) return
      const preferred = preferredCanvasWidthRef.current
        ?? defaultCanvasWidth(window.innerWidth, leftPanelOpen)
      setRightPanelWidth(clampCanvasWidth(preferred, window.innerWidth, leftPanelOpen))
    }
    clampToViewport()
    window.addEventListener('resize', clampToViewport)
    return () => window.removeEventListener('resize', clampToViewport)
  }, [leftPanelOpen])

  const setCanvasWidthPreference = useCallback((width: number) => {
    const next = clampCanvasWidth(width, currentViewportWidth(), leftPanelOpen)
    preferredCanvasWidthRef.current = next
    setRightPanelWidth(next)
    try { localStorage.setItem(PANEL_STORAGE_KEYS.canvasWidth, String(next)) } catch {}
  }, [leftPanelOpen])

  const startResize = useCallback((event: ReactPointerEvent) => {
    event.preventDefault()
    resizeDragRef.current = { startX: event.clientX, startWidth: rightPanelWidth }
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }, [rightPanelWidth])

  const moveResize = useCallback((event: ReactPointerEvent) => {
    const resizeDrag = resizeDragRef.current
    if (!resizeDrag) return
    setCanvasWidthPreference(resizeDrag.startWidth - (event.clientX - resizeDrag.startX))
  }, [setCanvasWidthPreference])

  const endResize = useCallback((event: ReactPointerEvent) => {
    resizeDragRef.current = null
    try { (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId) } catch {}
  }, [])

  const resetResize = useCallback(() => {
    setCanvasWidthPreference(defaultCanvasWidth(currentViewportWidth(), leftPanelOpen))
  }, [leftPanelOpen, setCanvasWidthPreference])

  const handleToggleLeftPanel = useCallback(() => {
    if (desktopLayout) setLeftPanelOpen(value => !value)
    else setMobileSidebarOpen(value => !value)
  }, [desktopLayout])

  const handleToggleRightPanel = useCallback(() => {
    if (!desktopLayout) {
      setMobileCanvasOpen(value => !value)
      return
    }
    setCanvasFocused(false)
    setRightPanelOpen(value => !value)
  }, [desktopLayout])

  const handleCanvasFocusChange = useCallback((focused: boolean) => {
    setCanvasFocused(focused)
    if (focused) setRightPanelOpen(true)
  }, [])

  const syncCanvasActivity = useCallback((frameCount: number, isRunning: boolean) => {
    const revealTarget = canvasPanelRevealTarget({
      frameCount,
      previousFrameCount: previousFrameCountRef.current,
      hadCanvasContent: hadCanvasContentRef.current,
      isRunning,
      desktopLayout,
    })
    if (revealTarget === 'mobile') setMobileCanvasOpen(true)
    if (revealTarget === 'desktop') setRightPanelOpen(true)
    previousFrameCountRef.current = frameCount
    hadCanvasContentRef.current = frameCount > 0
  }, [desktopLayout])

  const resetCanvasPanel = useCallback(() => {
    hadCanvasContentRef.current = false
    setRightPanelOpen(false)
  }, [])

  return {
    mobileSidebarOpen,
    setMobileSidebarOpen,
    mobileCanvasOpen,
    setMobileCanvasOpen,
    canvasFocused,
    desktopLayout,
    leftPanelOpen,
    rightPanelOpen,
    canvasPanelLoaded,
    canvasPanelVisible,
    rightPanelWidth,
    rightPanelMaxWidth,
    setCanvasWidthPreference,
    startResize,
    moveResize,
    endResize,
    resetResize,
    handleToggleLeftPanel,
    handleToggleRightPanel,
    handleCanvasFocusChange,
    syncCanvasActivity,
    resetCanvasPanel,
  }
}
