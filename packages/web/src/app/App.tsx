import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../shared/api/client'
import { Sidebar } from './Sidebar'
import { TopBar } from './TopBar'
import { Toast } from './Toast'
import { Workspace, type CanvasSelectionItem } from '../features/chat/Workspace'
import { CREATE_DESIGN_SKILL_DRAFT } from '../features/skills/createSkillDraft'
import { useAgentEvents } from '../features/chat/useAgentEvents'
import { deriveTasksFromParts } from '../features/chat/TaskProgress'
import { useSessionRoute } from '../shared/hooks/useSessionRoute'
import { EmptyState } from '../shared/ui/EmptyState'
import { errorToastMessage } from '../shared/lib/errors'
import { useSessionWorkspace, type SessionAgentApi } from './useSessionWorkspace'
import type { Part } from '../types'
import type {
  CanvasHistoryState,
  CanvasMutationCommand,
  CanvasOperationResult,
} from '@design-agent/shared'
import type { CanvasAttachment, CanvasFrame, CanvasSection } from '../types'

const ConfirmDialog = lazy(async () => {
  const module = await import('../shared/ui/ConfirmDialog.js')
  return { default: module.ConfirmDialog }
})
const PreviewCanvas = lazy(async () => {
  const module = await import('../features/canvas/PreviewCanvas.js')
  return { default: module.PreviewCanvas }
})
const SettingsPage = lazy(async () => {
  const module = await import('../features/settings/SettingsPage.js')
  return { default: module.SettingsPage }
})
const SkillsMarket = lazy(async () => {
  const module = await import('../features/skills/SkillsMarket.js')
  return { default: module.SkillsMarket }
})

const WORKSPACE_LAYOUT = {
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

function maximumCanvasWidth(leftOpen: boolean): number {
  const sidebarWidth = leftOpen ? WORKSPACE_LAYOUT.sidebarWidth : 0
  return Math.max(
    WORKSPACE_LAYOUT.canvasMinWidth,
    Math.min(
      WORKSPACE_LAYOUT.canvasMaxWidth,
      window.innerWidth - sidebarWidth - WORKSPACE_LAYOUT.chatMinWidth,
    ),
  )
}

function clampCanvasWidth(w: number, leftOpen: boolean): number {
  return Math.min(
    maximumCanvasWidth(leftOpen),
    Math.max(WORKSPACE_LAYOUT.canvasMinWidth, w),
  )
}

function defaultCanvasWidth(leftOpen = true): number {
  if (typeof window === 'undefined') return 520
  return clampCanvasWidth(
    Math.round(window.innerWidth * WORKSPACE_LAYOUT.defaultCanvasRatio),
    leftOpen,
  )
}

function loadPersisted(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key)
    if (v === '1') return true
    if (v === '0') return false
  } catch { /* ignore */ }
  return fallback
}

function selectedCanvasAttachments(
  frames: readonly CanvasFrame[],
  sections: readonly CanvasSection[],
  selectedFrameIds: ReadonlySet<string>,
  selectedSectionIds: ReadonlySet<string>,
): CanvasAttachment[] {
  const sectionAttachments = sections.flatMap((section): CanvasAttachment[] => {
    if (!selectedSectionIds.has(section.sectionId)) return []
    const members = frames.filter((frame) => (
      frame.sectionId === section.sectionId && frame.status !== 'archived'
    ))
    const doneMembers = members.filter(
      (frame): frame is Extract<CanvasFrame, { status: 'done' }> => frame.status === 'done',
    )
    if (members.length === 0 || doneMembers.length !== members.length) return []
    return [{
      kind: 'canvas_section',
      sectionId: section.sectionId,
      members: doneMembers.map((frame) => ({
        frameId: frame.frameId,
        snapshotRevision: frame.snapshotRevision,
      })),
    }]
  })
  const frameAttachments = frames.flatMap((frame): CanvasAttachment[] => {
    if (!selectedFrameIds.has(frame.frameId)) return []
    if (frame.sectionId && selectedSectionIds.has(frame.sectionId)) return []
    if (frame.status === 'done') {
      return [{
        kind: 'canvas_frame',
        frameId: frame.frameId,
        snapshotRevision: frame.snapshotRevision,
        ...(frame.sectionId ? { sectionId: frame.sectionId } : {}),
      }]
    }
    if (frame.generationId && frame.status === 'generating') {
      return [{
        kind: 'canvas_frame',
        frameId: frame.frameId,
        producingGenerationId: frame.generationId,
        ...(frame.sectionId ? { sectionId: frame.sectionId } : {}),
      }]
    }
    return []
  })
  return [...sectionAttachments, ...frameAttachments]
}

type ColorScheme = 'light' | 'dark'

/** 读取当前主题（与 index.html 防闪烁脚本保持一致）*/
function getInitialScheme(): ColorScheme {
  if (typeof window === 'undefined') return 'light'
  try {
    const saved = localStorage.getItem('color-scheme')
    if (saved === 'dark' || saved === 'light') return saved
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

export default function App() {
  // lazy init：URL 参数只需解析一次，避免每次渲染重建 URLSearchParams
  const [isDemo] = useState(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('demo'),
  )
  const [isEmptyMode] = useState(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('empty'),
  )

  const [scheme, setScheme] = useState<ColorScheme>(getInitialScheme)
  const [toast, setToast] = useState<{ type: 'error' | 'success' | 'info'; message: string; detail?: string } | null>(null)
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const [mobileCanvasOpen, setMobileCanvasOpen] = useState(false)
  const [canvasFocused, setCanvasFocused] = useState(false)
  const [desktopLayout, setDesktopLayout] = useState(() => (
    typeof window === 'undefined'
      ? true
      : window.innerWidth >= WORKSPACE_LAYOUT.desktopBreakpoint
  ))
  const [skillsOpen, setSkillsOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [pendingDraftText, setPendingDraftText] = useState<string | null>(null)
  const [pendingTaskKind, setPendingTaskKind] = useState<'skill_authoring' | null>(null)

  // 桌面三栏：左/右栏可收起，右栏宽度可拖拽；状态持久化到 localStorage
  const [leftPanelOpen, setLeftPanelOpen] = useState(() => loadPersisted(PANEL_STORAGE_KEYS.leftOpen, true))
  const [rightPanelOpen, setRightPanelOpen] = useState(() => loadPersisted(PANEL_STORAGE_KEYS.rightOpen, false))
  const [canvasPanelLoaded, setCanvasPanelLoaded] = useState(() => (
    desktopLayout ? rightPanelOpen : mobileCanvasOpen
  ))
  const [selectedFrameIds, setSelectedFrameIds] = useState<ReadonlySet<string>>(() => new Set())
  const [selectedSectionIds, setSelectedSectionIds] = useState<ReadonlySet<string>>(() => new Set())
  const [canvasHistory, setCanvasHistory] = useState<CanvasHistoryState>({
    canUndo: false,
    canRedo: false,
  })
  const preferredCanvasWidthRef = useRef<number | null>(null)
  const [rightPanelWidth, setRightPanelWidth] = useState(() => {
    if (typeof window === 'undefined') return 520
    try {
      const leftOpen = loadPersisted(PANEL_STORAGE_KEYS.leftOpen, true)
      const saved = Number(localStorage.getItem(PANEL_STORAGE_KEYS.canvasWidth))
      if (Number.isFinite(saved) && saved > 0) {
        preferredCanvasWidthRef.current = saved
        return clampCanvasWidth(saved, leftOpen)
      }
      return defaultCanvasWidth(leftOpen)
    } catch { /* ignore */ }
    return defaultCanvasWidth()
  })
  const resizeDrag = useRef<{ startX: number; startWidth: number } | null>(null)
  // 仅在「无内容 → 有内容」转换时自动展开右栏，避免覆盖用户手动收起
  const hadCanvasContent = useRef(false)
  const previousFrameCount = useRef(0)
  const previousDesktopLayout = useRef(desktopLayout)

  // 主题切换：同步 <html data-color-scheme> + localStorage
  // data-new-layout：启用 opencode v2 扁平模式（task-tool-card 去边框、工具行 13px 等）
  useEffect(() => {
    document.documentElement.setAttribute('data-color-scheme', scheme)
    document.body.setAttribute('data-new-layout', '')
    try { localStorage.setItem('color-scheme', scheme) } catch {}
  }, [scheme])

  useEffect(() => {
    const media = window.matchMedia(`(min-width: ${WORKSPACE_LAYOUT.desktopBreakpoint}px)`)
    const update = () => setDesktopLayout(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  const canvasPanelVisible = desktopLayout ? rightPanelOpen : mobileCanvasOpen
  useEffect(() => {
    if (canvasPanelVisible) setCanvasPanelLoaded(true)
  }, [canvasPanelVisible])

  const toggleTheme = useCallback(() => {
    setScheme(prev => prev === 'dark' ? 'light' : 'dark')
  }, [])

  const showToast = useCallback((type: 'error' | 'success' | 'info', message: string, detail?: string) => {
    setToast({ type, message, detail })
  }, [])

  // 稳定引用：Toast 的自动关闭计时器依赖 onClose，内联函数会让其在 App 重渲时反复重置
  const closeToast = useCallback(() => setToast(null), [])

  // agent / pushSessionRoute 在下方创建；用 ref proxy 打破与 session hook 的循环依赖
  const agentRef = useRef<ReturnType<typeof useAgentEvents> | null>(null)
  const pushSessionRouteRef = useRef<(id: string) => void>(() => {})
  const canvasAttachmentsRef = useRef<CanvasAttachment[]>([])

  const agentApi = useMemo<SessionAgentApi>(() => ({
    clearCanvas() {
      agentRef.current?.setCanvasProjection({ frames: [], sections: [], generations: [] })
      setSelectedFrameIds(new Set())
      setSelectedSectionIds(new Set())
    },
    setCanvasProjection: (projection) => { agentRef.current?.setCanvasProjection(projection) },
    setPendingQuestion: (q) => { agentRef.current?.setPendingQuestion(q) },
    getPendingQuestion: () => agentRef.current?.pendingQuestion ?? null,
    applyBootstrap: (bootstrap) => { agentRef.current?.applyBootstrap(bootstrap) },
    handleRuntimeEvent: (event) => { agentRef.current?.handleRuntimeEvent(event) },
  }), [])

  const {
    sessions,
    sessionsLoading,
    currentSession,
    setCurrentSession,
    messages,
    setMessages,
    messagesLoading,
    libraries,
    selectedLibrary,
    setSelectedLibrary,
    designSkills,
    selectedDesignSkill,
    setSelectedDesignSkill,
    refreshDesignSkills,
    sending,
    stopping,
    runtimeConnection,
    draftMode,
    pendingConfirm,
    confirming,
    handleAgentFinish,
    handleNewSession,
    handleDeleteSession,
    handleStopSession,
    handleSend,
    handleRecover,
    handleAnswer,
    handleCancelQuestion,
    handleSelectSession,
    handleConfirmAction,
    handleCancelConfirm,
  } = useSessionWorkspace({
    isDemo,
    isEmptyMode,
    showToast,
    agent: agentApi,
    pushSessionRoute: (id) => pushSessionRouteRef.current(id),
    setMobileSidebarOpen,
    onResetPanels: () => {
      hadCanvasContent.current = false
      setRightPanelOpen(false)
    },
    getCanvasAttachments: () => canvasAttachmentsRef.current,
  })
  const activeSessionId = currentSession?.id

  // Agent 事件流与画布状态（SSE 处理、画布恢复）
  const agent = useAgentEvents({
    isDemo,
    currentSessionId: activeSessionId,
    showToast,
    onTurnFinish: (event) => {
      handleAgentFinish(event.data.outcome, event.turnId, Boolean(event.data.continued))
    },
    messages,
    setMessages,
  })
  agentRef.current = agent

  useEffect(() => {
    let cancelled = false
    setCanvasHistory({ canUndo: false, canRedo: false })
    if (isDemo || !activeSessionId) return () => { cancelled = true }
    void api.getCanvasHistory(activeSessionId)
      .then((history) => {
        if (!cancelled) setCanvasHistory(history)
      })
      .catch((error: unknown) => {
        if (!cancelled) showToast('error', errorToastMessage(error, '读取画布历史失败'))
      })
    return () => { cancelled = true }
  }, [activeSessionId, isDemo, showToast])

  const syncCanvasProjection = useCallback(async (sessionId: string) => {
    const bootstrap = await api.getSessionBootstrap(sessionId)
    agentRef.current?.applyBootstrap(bootstrap)
  }, [])

  const handleCanvasCommand = useCallback(async (
    command: CanvasMutationCommand,
  ): Promise<CanvasOperationResult> => {
    if (!currentSession || isDemo) throw new Error('当前会话不可修改画布')
    try {
      const result = await api.mutateCanvas(currentSession.id, {
        requestId: crypto.randomUUID(),
        command,
      })
      await syncCanvasProjection(currentSession.id)
      setCanvasHistory({ canUndo: result.canUndo, canRedo: result.canRedo })
      return result
    } catch (error) {
      showToast('error', errorToastMessage(error, '画布操作失败'))
      throw error
    }
  }, [currentSession, isDemo, showToast, syncCanvasProjection])

  const handleCanvasHistory = useCallback(async (
    action: 'undo' | 'redo',
  ): Promise<CanvasOperationResult> => {
    if (!currentSession || isDemo) throw new Error('当前会话没有可用的画布历史')
    try {
      const result = await api.changeCanvasHistory(currentSession.id, {
        requestId: crypto.randomUUID(),
        action,
      })
      await syncCanvasProjection(currentSession.id)
      setCanvasHistory({ canUndo: result.canUndo, canRedo: result.canRedo })
      return result
    } catch (error) {
      showToast('error', errorToastMessage(error, action === 'undo' ? '撤销失败' : '重做失败'))
      throw error
    }
  }, [currentSession, isDemo, showToast, syncCanvasProjection])

  // URL hash 路由（#/session/:id）
  const { pushSessionRoute } = useSessionRoute({ isDemo, setCurrentSession, showToast })
  pushSessionRouteRef.current = pushSessionRoute

  const canvasAttachments = useMemo(() => selectedCanvasAttachments(
    agent.canvasFrames,
    agent.canvasSections,
    selectedFrameIds,
    selectedSectionIds,
  ), [agent.canvasFrames, agent.canvasSections, selectedFrameIds, selectedSectionIds])
  canvasAttachmentsRef.current = canvasAttachments

  const canvasSelection = useMemo<CanvasSelectionItem[]>(() => {
    const frameTitles = new Map(agent.canvasFrames.map((frame) => [frame.frameId, frame.title]))
    const sectionTitles = new Map(
      agent.canvasSections.map((section) => [section.sectionId, section.title]),
    )
    return canvasAttachments.map((attachment) => attachment.kind === 'canvas_section'
      ? {
          kind: 'section',
          id: attachment.sectionId,
          title: sectionTitles.get(attachment.sectionId) ?? 'Section',
        }
      : {
          kind: 'frame',
          id: attachment.frameId,
          title: frameTitles.get(attachment.frameId) ?? 'Frame',
        })
  }, [agent.canvasFrames, agent.canvasSections, canvasAttachments])

  const removeCanvasSelection = useCallback((selection: CanvasSelectionItem) => {
    if (selection.kind === 'section') {
      setSelectedSectionIds((current) => {
        const next = new Set(current)
        next.delete(selection.id)
        return next
      })
      return
    }
    setSelectedFrameIds((current) => {
      const next = new Set(current)
      next.delete(selection.id)
      return next
    })
  }, [])

  const startCreateDesignSkill = useCallback(() => {
    setSkillsOpen(false)
    setPendingDraftText(CREATE_DESIGN_SKILL_DRAFT)
    setPendingTaskKind('skill_authoring')
    requestAnimationFrame(() => {
      document.getElementById('message-input')?.focus()
    })
  }, [])

  const refreshDesignSkillsBadge = useCallback(() => {
    void refreshDesignSkills()
  }, [refreshDesignSkills])

  useEffect(() => {
    refreshDesignSkillsBadge()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 移动端：新页面生成时自动打开预览抽屉
  useEffect(() => {
    const count = agent.canvasFrames.length
    const isRunning = currentSession?.activity === 'running'
    if (count > previousFrameCount.current && isRunning && !desktopLayout) {
      setMobileCanvasOpen(true)
    }
    previousFrameCount.current = count
  }, [agent.canvasFrames.length, currentSession?.activity, desktopLayout])

  // 画布出现内容时自动展开右栏（桌面）；移动端保持单表面，由用户点「预览」打开
  useEffect(() => {
    const hasContent = agent.canvasFrames.length > 0
    if (hasContent && !hadCanvasContent.current) {
      if (desktopLayout) {
        setRightPanelOpen(true)
      }
    }
    hadCanvasContent.current = hasContent
  }, [agent.canvasFrames.length, desktopLayout])

  // 断点切换时保留当前可见表面，同时保持桌面尺寸偏好与移动抽屉状态独立。
  useEffect(() => {
    const wasDesktop = previousDesktopLayout.current
    previousDesktopLayout.current = desktopLayout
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

  // 面板状态与画布宽度持久化
  useEffect(() => {
    try { localStorage.setItem(PANEL_STORAGE_KEYS.leftOpen, leftPanelOpen ? '1' : '0') } catch { /* ignore */ }
  }, [leftPanelOpen])
  useEffect(() => {
    try { localStorage.setItem(PANEL_STORAGE_KEYS.rightOpen, rightPanelOpen ? '1' : '0') } catch { /* ignore */ }
  }, [rightPanelOpen])
  // 快捷键：⌘B 任务列表 / ⌘J 预览画布（输入中不触发）
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (e.key === 'b') {
        e.preventDefault()
        if (!desktopLayout) setMobileSidebarOpen(v => !v)
        else setLeftPanelOpen(v => !v)
      } else if (e.key === 'j') {
        e.preventDefault()
        if (!desktopLayout) setMobileCanvasOpen(v => !v)
        else {
          setCanvasFocused(false)
          setRightPanelOpen(v => !v)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [desktopLayout])

  // 桌面宽度是独立偏好；移动端抽屉不应把它压缩并覆盖。
  useEffect(() => {
    function clamp() {
      if (window.innerWidth < WORKSPACE_LAYOUT.desktopBreakpoint) return
      const preferred = preferredCanvasWidthRef.current ?? defaultCanvasWidth(leftPanelOpen)
      setRightPanelWidth(clampCanvasWidth(preferred, leftPanelOpen))
    }
    clamp()
    window.addEventListener('resize', clamp)
    return () => window.removeEventListener('resize', clamp)
  }, [leftPanelOpen])

  const setCanvasWidthPreference = useCallback((width: number) => {
    const next = clampCanvasWidth(width, leftPanelOpen)
    preferredCanvasWidthRef.current = next
    setRightPanelWidth(next)
    try { localStorage.setItem(PANEL_STORAGE_KEYS.canvasWidth, String(next)) } catch { /* ignore */ }
  }, [leftPanelOpen])

  // 右栏拖拽分隔条：向左拖扩大右栏，向右拖缩小；双击复位默认宽度
  function startResize(e: React.PointerEvent) {
    e.preventDefault()
    resizeDrag.current = { startX: e.clientX, startWidth: rightPanelWidth }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  function moveResize(e: React.PointerEvent) {
    if (!resizeDrag.current) return
    const dx = e.clientX - resizeDrag.current.startX
    setCanvasWidthPreference(resizeDrag.current.startWidth - dx)
  }
  function endResize(e: React.PointerEvent) {
    resizeDrag.current = null
    try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId) } catch {}
  }
  function resetResize() {
    setCanvasWidthPreference(defaultCanvasWidth(leftPanelOpen))
  }

  // 顶栏面板开关：窄屏走抽屉，桌面走收起/展开
  const handleToggleLeftPanel = useCallback(() => {
    if (!desktopLayout) setMobileSidebarOpen(v => !v)
    else setLeftPanelOpen(v => !v)
  }, [desktopLayout])
  const handleToggleRightPanel = useCallback(() => {
    if (!desktopLayout) {
      setMobileCanvasOpen(v => !v)
      return
    }
    setCanvasFocused(false)
    setRightPanelOpen(v => !v)
  }, [desktopLayout])

  const handleCanvasFocusChange = useCallback((focused: boolean) => {
    setCanvasFocused(focused)
    if (focused) setRightPanelOpen(true)
  }, [])

  function handleNewSessionMobile() {
    void handleNewSession()
    setMobileSidebarOpen(false)
  }

  const isRunning = currentSession?.activity === 'running'
  // 无历史会话且未进入草稿：显示空态；点「新建」后 draftMode 为 true，进入可输入的 Workspace
  const showEmptySessions = !sessionsLoading && sessions.length === 0 && !currentSession && !draftMode && !isDemo

  // 顶栏任务进度（运行中从最后一条 assistant 消息派生）
  const headerTasks = useMemo(() => {
    if (currentSession?.activity !== 'running') return []
    const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')
    const parts: Part[] = lastAssistant?.role === 'assistant' ? lastAssistant.parts : []
    return deriveTasksFromParts(parts)
  }, [messages, currentSession?.activity])

  return (
    <div className={`flex h-screen w-screen flex-col overflow-hidden bg-[var(--color-bg-deep)] ${isDemo ? 'pt-8' : ''}`}>
      {/* skip-link 仅保留 index.html 首帧那一处，避免 hydration 后重复 */}
      {isDemo && (
        <div className="fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-2 bg-[var(--color-state-warning-bg,var(--color-state-info-bg))] px-3 py-1.5 text-[12px] font-medium text-[var(--color-text-accent)]">
          演示模式 — 数据为示例，无法发送消息或修改任务
          <a href={window.location.pathname} className="underline underline-offset-2 hover:opacity-80">退出演示</a>
        </div>
      )}

      {/* ===== 统一顶栏：品牌 / 会话状态 / 面板控制 ===== */}
      <TopBar
        session={currentSession}
        headerTasks={headerTasks}
        scheme={scheme}
        onToggleTheme={toggleTheme}
        onOpenSettings={() => setSettingsOpen(true)}
        leftPanelOpen={desktopLayout ? leftPanelOpen : mobileSidebarOpen}
        rightPanelOpen={desktopLayout ? rightPanelOpen : mobileCanvasOpen}
        canvasPageCount={agent.canvasFrames.length}
        onToggleLeftPanel={handleToggleLeftPanel}
        onToggleRightPanel={handleToggleRightPanel}
        demoMode={isDemo}
      />

      <div className="flex min-h-0 flex-1">
        {/* ===== 左栏：任务列表（桌面可收起，移动端抽屉） ===== */}
        {mobileSidebarOpen && (
          <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setMobileSidebarOpen(false)} aria-hidden="true" />
        )}
        <div
          aria-hidden={desktopLayout ? (!leftPanelOpen || canvasFocused) : !mobileSidebarOpen}
          inert={desktopLayout ? (!leftPanelOpen || canvasFocused) : !mobileSidebarOpen}
          className={`
          ${mobileSidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
          ${!leftPanelOpen || canvasFocused ? 'lg:hidden' : ''}
          fixed bottom-0 ${isDemo ? 'top-20' : 'top-12'} z-40 transition-transform duration-200 lg:static lg:z-auto lg:h-full
        `}>
          <Sidebar
            sessions={sessions}
            currentId={currentSession?.id}
            onSelect={handleSelectSession}
            onNew={handleNewSessionMobile}
            onDelete={handleDeleteSession}
            onOpenSkills={() => setSkillsOpen(true)}
            onOpenSettings={() => setSettingsOpen(true)}
            designSkillsCount={designSkills.length}
            demoMode={isDemo}
          />
        </div>

        {/* ===== 中栏：对话 + Agent message（白底，与灰底侧栏/画布形成色块分割） ===== */}
        <div
          id="main-content"
          inert={canvasFocused}
          className={`relative min-w-0 flex-1 flex-col overflow-hidden bg-[var(--color-bg-base)] ${canvasFocused ? 'hidden' : 'flex'}`}
        >
          {sessionsLoading ? (
            <div className="flex h-full items-center justify-center text-[13px] text-[var(--color-text-faint)]">
              加载中…
            </div>
          ) : showEmptySessions ? (
            <EmptyState
              title="还没有设计任务"
              description="创建一个新任务，开始用 AI 生成页面设计。"
              action={
                <button
                  onClick={() => { void handleNewSession() }}
                  data-component="button"
                  data-variant="accent"
                  data-size="large"
                  className="rounded-[var(--radius-lg)] px-4 py-2 text-[13px] font-medium transition-colors"
                >
                  新建设计
                </button>
              }
            />
          ) : (
            <Workspace
              session={currentSession}
              messages={messages}
              messagesLoading={messagesLoading}
              pendingQuestion={agent.pendingQuestion}
              libraries={libraries}
              selectedLibrary={selectedLibrary}
              onSelectLibrary={setSelectedLibrary}
              designSkills={designSkills}
              selectedDesignSkill={selectedDesignSkill}
              onSelectDesignSkill={setSelectedDesignSkill}
              onCreateDesignSkill={startCreateDesignSkill}
              onSend={handleSend}
              onRecover={handleRecover}
              onStop={handleStopSession}
              onAnswer={handleAnswer}
              onCancelQuestion={handleCancelQuestion}
              sending={sending}
              stopping={stopping}
              runStatus={agent.runStatus}
              runtimeConnection={runtimeConnection}
              canvasFrames={agent.canvasFrames}
              canvasSections={agent.canvasSections}
              canvasSelection={canvasSelection}
              onRemoveCanvasSelection={removeCanvasSelection}
              pendingDraftText={pendingDraftText}
              onPendingDraftConsumed={() => setPendingDraftText(null)}
              taskKind={pendingTaskKind}
              onTaskKindConsumed={() => setPendingTaskKind(null)}
            />
          )}
        </div>

        {/* ===== 右栏拖拽分隔条（仅桌面 + 右栏展开时；双击复位） ===== */}
        {rightPanelOpen && !canvasFocused && (
          <div
            data-component="resize-handle"
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onDoubleClick={resetResize}
            onKeyDown={(e) => {
              // 键盘调整：ArrowLeft 增大右栏，ArrowRight 缩小右栏
              if (e.key === 'ArrowLeft') {
                e.preventDefault()
                setCanvasWidthPreference(rightPanelWidth + WORKSPACE_LAYOUT.resizeStep)
              } else if (e.key === 'ArrowRight') {
                e.preventDefault()
                setCanvasWidthPreference(rightPanelWidth - WORKSPACE_LAYOUT.resizeStep)
              } else if (e.key === 'Enter') {
                e.preventDefault()
                resetResize()
              }
            }}
            className="hidden shrink-0 lg:block"
            title="拖拽调整画布宽度，双击复位（或按左右方向键）"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整画布宽度"
            aria-valuenow={rightPanelWidth}
            aria-valuemin={WORKSPACE_LAYOUT.canvasMinWidth}
            aria-valuemax={maximumCanvasWidth(leftPanelOpen)}
            aria-valuetext={`画布宽度 ${rightPanelWidth} 像素`}
            tabIndex={0}
          />
        )}

        {/* ===== 右栏：画布预览（桌面定宽可收起，移动端抽屉） ===== */}
        {mobileCanvasOpen && (
          <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setMobileCanvasOpen(false)} aria-hidden="true" />
        )}
        <div
          aria-hidden={desktopLayout ? !rightPanelOpen : !mobileCanvasOpen}
          inert={desktopLayout ? !rightPanelOpen : !mobileCanvasOpen}
          className={`
            ${mobileCanvasOpen ? 'translate-x-0' : 'translate-x-full lg:translate-x-0'}
            ${!rightPanelOpen ? 'lg:hidden' : ''}
            fixed bottom-0 ${isDemo ? 'top-20' : 'top-12'} right-0 z-40 w-full shrink-0 transition-transform duration-200 lg:static lg:top-auto lg:z-auto lg:h-full
            ${canvasFocused ? 'lg:flex-1' : 'lg:w-[var(--right-panel-width)]'}
          `}
          style={{ '--right-panel-width': `${rightPanelWidth}px` } as React.CSSProperties}
        >
          {canvasPanelLoaded || canvasPanelVisible ? (
            <Suspense fallback={null}>
              <PreviewCanvas
                frames={agent.canvasFrames}
                sections={agent.canvasSections}
                generations={agent.canvasGenerations}
                selectedFrameIds={selectedFrameIds}
                selectedSectionIds={selectedSectionIds}
                history={canvasHistory}
                onSelectionChange={setSelectedFrameIds}
                onSectionSelectionChange={setSelectedSectionIds}
                onCommand={handleCanvasCommand}
                onHistory={handleCanvasHistory}
                isRunning={isRunning}
                focused={canvasFocused}
                onFocusedChange={handleCanvasFocusChange}
                onCloseMobile={() => setMobileCanvasOpen(false)}
              />
            </Suspense>
          ) : null}
        </div>
      </div>

      {/* 设计 Skill 弹窗 */}
      {skillsOpen && (
        <Suspense fallback={null}>
          <SkillsMarket
            open
            onClose={() => setSkillsOpen(false)}
            onChanged={refreshDesignSkillsBadge}
            showToast={showToast}
            selectedDesignSkillId={selectedDesignSkill}
            onSelectDesignSkill={setSelectedDesignSkill}
            onDesignSkillsChanged={refreshDesignSkills}
            onCreateDesignSkill={startCreateDesignSkill}
          />
        </Suspense>
      )}

      {/* 配置弹窗 */}
      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsPage
            open
            onClose={() => setSettingsOpen(false)}
            showToast={showToast}
          />
        </Suspense>
      )}

      {toast && <Toast type={toast.type} message={toast.message} detail={toast.detail} onClose={closeToast} />}

      {pendingConfirm && (
        <Suspense fallback={null}>
          <ConfirmDialog
            open
            title={pendingConfirm.title}
            message={pendingConfirm.message}
            confirmLabel={pendingConfirm.confirmLabel}
            danger={pendingConfirm.danger}
            confirming={confirming}
            onConfirm={() => { void handleConfirmAction() }}
            onCancel={handleCancelConfirm}
          />
        </Suspense>
      )}
    </div>
  )
}
