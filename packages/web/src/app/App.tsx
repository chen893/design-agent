import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PanelLeft, PanelRight, Sun, Moon } from 'lucide-react'
import { api } from '../shared/api/client'
import { Sidebar } from './Sidebar'
import { Toast } from './Toast'
import { Workspace, type ComposerAttachment } from '../features/chat/Workspace'
import { PreviewCanvas } from '../features/canvas/PreviewCanvas'
import { SkillsMarket } from '../features/skills/SkillsMarket'
import { SettingsPage } from '../features/settings/SettingsPage'
import { useAgentEvents } from '../features/chat/useAgentEvents'
import { useSessionRoute } from '../shared/hooks/useSessionRoute'
import { EmptyState } from '../shared/ui/EmptyState'
import { ConfirmDialog } from '../shared/ui/ConfirmDialog'
import { errorToastMessage } from '../shared/lib/errors'
import { useSessionWorkspace, type SessionAgentApi } from './useSessionWorkspace'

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
  const [skillsOpen, setSkillsOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [installedSkillsCount, setInstalledSkillsCount] = useState(0)

  // 桌面三栏：左/右栏可收起，右栏宽度可拖拽
  const [leftPanelOpen, setLeftPanelOpen] = useState(true)
  const [rightPanelOpen, setRightPanelOpen] = useState(false)
  const [pendingPageInsert, setPendingPageInsert] = useState<ComposerAttachment | null>(null)
  const [rightPanelWidth, setRightPanelWidth] = useState(() => {
    if (typeof window === 'undefined') return 520
    // 保留中栏至少 600px（opencode 消息区 max-w-720）：W - 左栏(300) - 中栏(600)
    return Math.min(720, Math.max(360, window.innerWidth - 900))
  })
  const resizeDrag = useRef<{ startX: number; startWidth: number } | null>(null)
  // 仅在「无内容 → 有内容」转换时自动展开右栏，避免覆盖用户手动收起
  const hadCanvasContent = useRef(false)
  const prevCanvasPageCount = useRef(0)

  // 主题切换：同步 <html data-color-scheme> + localStorage
  // data-new-layout：启用 opencode v2 扁平模式（task-tool-card 去边框、工具行 13px 等）
  useEffect(() => {
    document.documentElement.setAttribute('data-color-scheme', scheme)
    document.body.setAttribute('data-new-layout', '')
    try { localStorage.setItem('color-scheme', scheme) } catch {}
  }, [scheme])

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

  const agentApi = useMemo<SessionAgentApi>(() => ({
    clearCanvas() {
      agentRef.current?.setPreviewHtml('')
      agentRef.current?.setCanvasPages([])
    },
    setPreviewHtml: (html) => { agentRef.current?.setPreviewHtml(html) },
    setCanvasPages: (pages) => { agentRef.current?.setCanvasPages(pages) },
    setPendingQuestion: (q) => { agentRef.current?.setPendingQuestion(q) },
    getPendingQuestion: () => agentRef.current?.pendingQuestion ?? null,
    restoreCanvasFromWorkspace: (id) => { void agentRef.current?.restoreCanvasFromWorkspace(id) },
    handleSSEEvent: (event) => { agentRef.current?.handleSSEEvent(event) },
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
    sending,
    stopping,
    draftMode,
    pendingConfirm,
    confirming,
    refreshCurrentSession,
    handleAgentFinish,
    handleNewSession,
    handleDeleteSession,
    handleStopSession,
    handleSend,
    handleAnswer,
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
  })

  // Agent 事件流与画布状态（SSE 处理、画布恢复）
  const agent = useAgentEvents({
    isDemo,
    currentSessionId: currentSession?.id,
    showToast,
    onSessionRefresh: refreshCurrentSession,
    onAgentFinish: handleAgentFinish,
    setMessages,
  })
  agentRef.current = agent

  // URL hash 路由（#/session/:id）
  const { pushSessionRoute } = useSessionRoute({ isDemo, setCurrentSession, showToast })
  pushSessionRouteRef.current = pushSessionRoute

  // 切换会话时清空待插入页面
  useEffect(() => {
    setPendingPageInsert(null)
  }, [currentSession?.id])

  const handleAddPageToConversation = useCallback((page: { pageId: string; title: string; path?: string }) => {
    const path = page.path?.trim()
    if (!path) {
      showToast('info', '该页面暂无路径，无法添加到对话')
      return
    }
    setPendingPageInsert({ pageId: page.pageId, title: page.title || path, path })
    setMobileCanvasOpen(false)
    // 确保输入区可见：展开中栏焦点
    requestAnimationFrame(() => {
      document.getElementById('message-input')?.focus()
    })
  }, [showToast])

  const refreshInstalledSkillsCount = useCallback(() => {
    if (isDemo) return
    api.listInstalledSkills()
      .then(list => setInstalledSkillsCount(list.length))
      .catch(err => showToast('error', errorToastMessage(err, '加载已安装技能失败')))
  }, [isDemo, showToast])

  useEffect(() => {
    refreshInstalledSkillsCount()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 移动端：新页面生成时自动打开预览抽屉
  useEffect(() => {
    const count = agent.canvasPages.length
    const isRunning = currentSession?.status === 'running'
    if (count > prevCanvasPageCount.current && isRunning && window.innerWidth < 1024) {
      setMobileCanvasOpen(true)
    }
    prevCanvasPageCount.current = count
  }, [agent.canvasPages.length, currentSession?.status])

  // 画布出现内容时自动展开右栏（桌面）；移动端保持单表面，由用户点「预览」打开
  useEffect(() => {
    const hasContent = agent.canvasPages.length > 0 || !!agent.previewHtml
    if (hasContent && !hadCanvasContent.current) {
      if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
        setRightPanelOpen(true)
      }
    }
    hadCanvasContent.current = hasContent
  }, [agent.canvasPages.length, agent.previewHtml])

  // 窄屏时收起画布抽屉，避免聊天与预览叠在一起
  useEffect(() => {
    function onResize() {
      if (window.innerWidth < 1024) {
        setMobileCanvasOpen(false)
      }
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // 窗口尺寸变化时钳制右栏宽度，避免挤出横向滚动条
  useEffect(() => {
    function clamp() {
      setRightPanelWidth(w => {
        const leftW = leftPanelOpen ? 300 : 0
        // 中栏至少 600px，保证消息区可读性
        const max = Math.max(360, window.innerWidth - leftW - 600)
        return Math.min(max, Math.max(360, w))
      })
    }
    window.addEventListener('resize', clamp)
    return () => window.removeEventListener('resize', clamp)
  }, [leftPanelOpen])

  // 右栏拖拽分隔条：向左拖扩大右栏，向右拖缩小
  function startResize(e: React.PointerEvent) {
    e.preventDefault()
    resizeDrag.current = { startX: e.clientX, startWidth: rightPanelWidth }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  function moveResize(e: React.PointerEvent) {
    if (!resizeDrag.current) return
    const dx = e.clientX - resizeDrag.current.startX
    const leftW = leftPanelOpen ? 300 : 0
    const max = Math.max(360, window.innerWidth - leftW - 600)
    setRightPanelWidth(Math.min(max, Math.max(360, resizeDrag.current.startWidth - dx)))
  }
  function endResize(e: React.PointerEvent) {
    resizeDrag.current = null
    try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId) } catch {}
  }

  function handleNewSessionMobile() {
    void handleNewSession()
    setMobileSidebarOpen(false)
  }

  const isRunning = currentSession?.status === 'running'
  // 无历史会话且未进入草稿：显示空态；点「新建」后 draftMode 为 true，进入可输入的 Workspace
  const showEmptySessions = !sessionsLoading && sessions.length === 0 && !currentSession && !draftMode && !isDemo

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--color-bg-deep)]">
      {/* skip-link 仅保留 index.html 首帧那一处，避免 hydration 后重复 */}
      {isDemo && (
        <div className="fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-2 bg-[var(--color-state-warning-bg,var(--color-state-info-bg))] px-3 py-1.5 text-[12px] font-medium text-[var(--color-text-accent)]">
          演示模式 — 数据为示例，无法发送消息或修改任务
          <a href={window.location.pathname} className="underline underline-offset-2 hover:opacity-80">退出演示</a>
        </div>
      )}
      {/* ===== 左栏：任务列表（桌面可收起，移动端抽屉） ===== */}
      {mobileSidebarOpen && (
        <div className={`fixed inset-0 z-30 bg-black/30 lg:hidden ${isDemo ? 'top-8' : ''}`} onClick={() => setMobileSidebarOpen(false)} aria-hidden="true" />
      )}
      <div className={`
        ${mobileSidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
        ${!leftPanelOpen ? 'lg:hidden' : ''}
        fixed z-40 h-full transition-transform duration-200 lg:static lg:z-auto
        ${isDemo ? 'pt-8' : ''}
      `}>
        <Sidebar
          sessions={sessions}
          currentId={currentSession?.id}
          onSelect={handleSelectSession}
          onNew={handleNewSessionMobile}
          onDelete={handleDeleteSession}
          onOpenSkills={() => setSkillsOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onToggleTheme={toggleTheme}
          scheme={scheme}
          installedSkillsCount={installedSkillsCount}
          demoMode={isDemo}
        />
      </div>

      {/* ===== 中栏：对话 + Agent message（白底，与灰底侧栏/画布形成色块分割） ===== */}
      <div id="main-content" className={`relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--color-bg-base)] ${isDemo ? 'pt-8' : ''}`}>
        {/* 移动端顶栏按钮 */}
        <div className="absolute left-2 top-2 z-20 lg:hidden">
          <button
            onClick={() => setMobileSidebarOpen(true)}
            data-component="icon-button"
            data-variant="neutral"
            data-size="large"
            title="任务列表"
            aria-label="打开任务列表"
          >
            <PanelLeft size={14} aria-hidden="true" />
          </button>
        </div>
        <div className="absolute right-2 top-2 z-20 flex items-center gap-1 lg:hidden">
          <button
            onClick={toggleTheme}
            data-component="icon-button"
            data-variant="neutral"
            data-size="large"
            title={scheme === 'dark' ? '切换到浅色' : '切换到深色'}
            aria-label={scheme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
          >
            {scheme === 'dark' ? <Sun size={14} aria-hidden="true" /> : <Moon size={14} aria-hidden="true" />}
          </button>
          <button
            onClick={() => setMobileCanvasOpen(true)}
            data-component="icon-button"
            data-variant="neutral"
            data-size="large"
            title="预览"
            aria-label="打开预览"
          >
            <PanelRight size={14} aria-hidden="true" />
            {agent.canvasPages.length > 0 && (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-md bg-[var(--color-bg-layer-3)] px-1 text-[9px] font-medium tabular-nums text-[var(--color-text-base)]">
                {agent.canvasPages.length}
              </span>
            )}
          </button>
        </div>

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
                data-variant="contrast"
                data-size="large"
                className="rounded-[var(--radius-lg)] px-4 py-2 text-[13px] font-medium transition-colors"
              >
                新建设计
              </button>
            }
          />
        ) : messagesLoading && !messages.length ? (
          <div className="flex h-full items-center justify-center text-[13px] text-[var(--color-text-faint)]">
            加载中…
          </div>
        ) : (
          <Workspace
            session={currentSession}
            messages={messages}
            pendingQuestion={agent.pendingQuestion}
            libraries={libraries}
            selectedLibrary={selectedLibrary}
            onSelectLibrary={setSelectedLibrary}
            onSend={handleSend}
            onStop={handleStopSession}
            onAnswer={handleAnswer}
            sending={sending}
            stopping={stopping}
            leftPanelOpen={leftPanelOpen}
            rightPanelOpen={rightPanelOpen}
            canvasPageCount={agent.canvasPages.length}
            onToggleLeftPanel={() => setLeftPanelOpen(v => !v)}
            onToggleRightPanel={() => setRightPanelOpen(v => !v)}
            pendingPageInsert={pendingPageInsert}
            onPendingPageInsertConsumed={() => setPendingPageInsert(null)}
          />
        )}
      </div>

      {/* ===== 右栏拖拽分隔条（仅桌面 + 右栏展开时） ===== */}
      {rightPanelOpen && (
        <div
          data-component="resize-handle"
          onPointerDown={startResize}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onKeyDown={(e) => {
            // 键盘调整：ArrowLeft 增大右栏，ArrowRight 缩小右栏
            if (e.key === 'ArrowLeft') {
              e.preventDefault()
              setRightPanelWidth(w => Math.min(720, w + 20))
            } else if (e.key === 'ArrowRight') {
              e.preventDefault()
              setRightPanelWidth(w => Math.max(360, w - 20))
            }
          }}
          className="hidden shrink-0 lg:block"
          title="拖拽调整预览区宽度（或按左右方向键）"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整预览区宽度"
          aria-valuenow={Math.round((rightPanelWidth / Math.max(window.innerWidth, 1)) * 100)}
          aria-valuemin={20}
          aria-valuemax={70}
          aria-valuetext={`预览区宽度 ${rightPanelWidth} 像素`}
          tabIndex={0}
        />
      )}

      {/* ===== 右栏：画布预览（桌面定宽可收起，移动端抽屉） ===== */}
      {mobileCanvasOpen && (
        <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setMobileCanvasOpen(false)} aria-hidden="true" />
      )}
      <div
        className={`
          ${mobileCanvasOpen ? 'translate-x-0' : 'translate-x-full lg:translate-x-0'}
          ${!rightPanelOpen ? 'lg:hidden' : ''}
          fixed right-0 z-40 h-full w-full shrink-0 transition-transform duration-200 lg:static lg:z-auto lg:w-[var(--right-panel-width)]
        `}
        style={{ '--right-panel-width': `${rightPanelWidth}px` } as React.CSSProperties}
      >
        <PreviewCanvas
          html={agent.previewHtml}
          canvasPages={agent.canvasPages}
          isRunning={isRunning}
          session={currentSession}
          onPreviewChange={agent.setPreviewHtml}
          onCloseMobile={() => setMobileCanvasOpen(false)}
          onAddToConversation={handleAddPageToConversation}
        />
      </div>

      {/* 技能市场弹窗 */}
      <SkillsMarket
        open={skillsOpen}
        onClose={() => setSkillsOpen(false)}
        onChanged={refreshInstalledSkillsCount}
        showToast={showToast}
      />

      {/* 配置弹窗 */}
      <SettingsPage
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        showToast={showToast}
      />

      {toast && <Toast type={toast.type} message={toast.message} detail={toast.detail} onClose={closeToast} />}

      <ConfirmDialog
        open={!!pendingConfirm}
        title={pendingConfirm?.title ?? ''}
        message={pendingConfirm?.message ?? ''}
        confirmLabel={pendingConfirm?.confirmLabel}
        danger={pendingConfirm?.danger}
        confirming={confirming}
        onConfirm={() => { void handleConfirmAction() }}
        onCancel={handleCancelConfirm}
      />
    </div>
  )
}
