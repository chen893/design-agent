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
import { canvasSelectionItems, selectedCanvasAttachments } from './canvas-selection.js'
import { useColorScheme } from './use-color-scheme.js'
import { useWorkspaceLayout, WORKSPACE_LAYOUT } from './use-workspace-layout.js'
import type { Part } from '../types'
import type {
  CanvasHistoryState,
  CanvasMutationCommand,
  CanvasOperationResult,
} from '@design-agent/shared'
import type { CanvasAttachment } from '../types'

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

export default function App() {
  // lazy init：URL 参数只需解析一次，避免每次渲染重建 URLSearchParams
  const [isDemo] = useState(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('demo'),
  )
  const [isEmptyMode] = useState(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('empty'),
  )

  const { scheme, toggleTheme } = useColorScheme()
  const [toast, setToast] = useState<{ type: 'error' | 'success' | 'info'; message: string; detail?: string } | null>(null)
  const [skillsOpen, setSkillsOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [pendingDraftText, setPendingDraftText] = useState<string | null>(null)
  const [pendingTaskKind, setPendingTaskKind] = useState<'skill_authoring' | null>(null)
  const {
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
  } = useWorkspaceLayout()
  const [selectedFrameIds, setSelectedFrameIds] = useState<ReadonlySet<string>>(() => new Set())
  const [selectedSectionIds, setSelectedSectionIds] = useState<ReadonlySet<string>>(() => new Set())
  const [canvasHistory, setCanvasHistory] = useState<CanvasHistoryState>({
    canUndo: false,
    canRedo: false,
  })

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
    onResetPanels: resetCanvasPanel,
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

  const canvasSelection = useMemo<CanvasSelectionItem[]>(() => canvasSelectionItems(
    canvasAttachments,
    agent.canvasFrames,
    agent.canvasSections,
  ), [agent.canvasFrames, agent.canvasSections, canvasAttachments])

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

  useEffect(() => {
    syncCanvasActivity(
      agent.canvasFrames.length,
      currentSession?.activity === 'running',
    )
  }, [agent.canvasFrames.length, currentSession?.activity, syncCanvasActivity])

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
            aria-valuemax={rightPanelMaxWidth}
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
