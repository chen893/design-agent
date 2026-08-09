import { PanelLeft, PanelRight, Sun, Moon, Settings, Loader2 } from 'lucide-react'
import type { ChatSession } from '../types'
import { BrandMark } from '../shared/ui/BrandMark'
import { TaskProgressAffordance, type DerivedTask } from '../features/chat/TaskProgress'

interface Props {
  session: ChatSession | null
  headerTasks: DerivedTask[]
  scheme: 'light' | 'dark'
  onToggleTheme: () => void
  onOpenSettings: () => void
  leftPanelOpen: boolean
  rightPanelOpen: boolean
  canvasPageCount: number
  onToggleLeftPanel: () => void
  onToggleRightPanel: () => void
  demoMode?: boolean
}

/**
 * 统一顶栏：品牌 / 会话标题+状态 / 面板与主题控制。
 * 替代原侧栏、对话区、画布三条独立 header，消除视觉噪音。
 */
export function TopBar({
  session, headerTasks,
  scheme, onToggleTheme, onOpenSettings,
  leftPanelOpen, rightPanelOpen, canvasPageCount,
  onToggleLeftPanel, onToggleRightPanel,
  demoMode = false,
}: Props) {
  const isRunning = session?.activity === 'running'
  const isError = session?.lastResult?.outcome === 'error'

  return (
    <header className="relative z-30 flex h-12 shrink-0 items-center gap-2 border-b border-[var(--color-border-muted)] bg-[var(--color-bg-base)]/85 px-2.5 backdrop-blur-md sm:px-3.5">
      {/* ── 左：侧栏开关 + 品牌 ── */}
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          onClick={onToggleLeftPanel}
          data-component="icon-button"
          data-variant="ghost-muted"
          data-size="large"
          className={leftPanelOpen ? 'lg:text-[var(--color-text-base)]' : 'lg:text-[var(--color-text-faint)]'}
          title="任务列表 (⌘B)"
          aria-label={leftPanelOpen ? '收起任务列表' : '展开任务列表'}
          aria-expanded={leftPanelOpen}
        >
          <PanelLeft size={15} aria-hidden="true" />
        </button>
        <div className="flex items-center gap-2 pl-0.5">
          <div
            className="flex h-[26px] w-[26px] items-center justify-center rounded-[8px] text-white shadow-[var(--elevation-accent)]"
            style={{ background: 'linear-gradient(135deg, var(--color-accent) 0%, var(--color-indigo-500) 60%, var(--color-indigo-400) 100%)' }}
            aria-hidden="true"
          >
            <BrandMark size={14} />
          </div>
          <span className="hidden text-[14px] font-semibold tracking-[-0.02em] min-[420px]:inline" translate="no">
            Design Agent
          </span>
        </div>
      </div>

      {/* ── 中：会话标题 + 状态 ── */}
      <div className="flex min-w-0 flex-1 items-center justify-center gap-2 px-2">
        {(session || demoMode) && (
          <>
            <h1 className="min-w-0 truncate text-center text-[13px] font-semibold tracking-[-0.01em] text-[var(--color-text-base)]">
              {session?.title || '新建设计'}
            </h1>
            {isRunning && (
              <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--color-accent-subtle-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-accent-subtle-fg)]">
                <Loader2 size={10} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                执行中
              </span>
            )}
            {isError && (
              <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--color-state-danger-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-state-danger-fg)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-state-danger-fg)]" aria-hidden="true" />
                出错
              </span>
            )}
            <TaskProgressAffordance tasks={headerTasks} />
          </>
        )}
      </div>

      {/* ── 右：主题 / 画布 / 配置 ── */}
      <div className="flex shrink-0 items-center gap-1">
        <button
          onClick={onToggleTheme}
          data-component="icon-button"
          data-variant="ghost-muted"
          data-size="large"
          title={scheme === 'dark' ? '切换到浅色' : '切换到深色'}
          aria-label={scheme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
        >
          {scheme === 'dark' ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
        </button>
        <button
          onClick={onOpenSettings}
          data-component="icon-button"
          data-variant="ghost-muted"
          data-size="large"
          title="配置"
          aria-label="打开配置"
        >
          <Settings size={15} aria-hidden="true" />
        </button>
        <div className="mx-1 h-4 w-px bg-[var(--color-border-base)]" aria-hidden="true" />
        <button
          onClick={onToggleRightPanel}
          data-component="icon-button"
          data-variant="ghost-muted"
          data-size="large"
          className={`relative ${rightPanelOpen ? 'lg:text-[var(--color-text-base)]' : 'lg:text-[var(--color-text-faint)]'}`}
          title="画布 (⌘J)"
          aria-label={rightPanelOpen ? '收起画布' : '展开画布'}
          aria-expanded={rightPanelOpen}
        >
          <PanelRight size={15} aria-hidden="true" />
          {canvasPageCount > 0 && !rightPanelOpen && (
            <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-md bg-[var(--color-accent)] px-1 text-[9px] font-semibold tabular-nums text-[var(--color-accent-fg)]">
              {canvasPageCount}
            </span>
          )}
        </button>
      </div>
    </header>
  )
}
