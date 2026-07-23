import { useState, useEffect, useMemo } from 'react'
import {
  Plus, Search, Settings,
  Trash2, FolderOpen,
  Check, X,
  Sun, Moon, Blocks,
} from 'lucide-react'
import type { ChatSession } from '../types'
import { BrandMark } from '../shared/ui/BrandMark'

interface Props {
  sessions: ChatSession[]
  currentId?: string
  onSelect: (s: ChatSession) => void
  onNew: () => void
  onDelete: (id: string) => void
  onOpenSkills: () => void
  onOpenSettings: () => void
  onToggleTheme: () => void
  scheme: 'light' | 'dark'
  installedSkillsCount?: number
  /** 演示模式：禁用新建并提示 */
  demoMode?: boolean
}

export function Sidebar({
  sessions, currentId, onSelect, onNew, onDelete, onOpenSkills, onOpenSettings,
  onToggleTheme, scheme,
  installedSkillsCount = 0, demoMode = false,
}: Props) {
  const [search, setSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  // 删除确认态 3 秒后自动取消，避免用户停留后误触
  useEffect(() => {
    if (!confirmDelete) return
    const timer = setTimeout(() => setConfirmDelete(null), 3000)
    return () => clearTimeout(timer)
  }, [confirmDelete])

  // 过滤/排序/分组/重名统计只在 sessions 或搜索词变化时重算（confirmDelete 等状态变化不重算）
  const filteredSessions = useMemo(
    () => sessions.filter(s => !search || s.title.toLowerCase().includes(search.toLowerCase())),
    [sessions, search],
  )

  // 按 updatedAt 降序排序（最新在前），再按日期分组
  const sortedSessions = useMemo(
    () => [...filteredSessions].sort((a, b) => b.updatedAt - a.updatedAt),
    [filteredSessions],
  )
  const sessionGroups = useMemo(() => groupSessionsByDate(sortedSessions), [sortedSessions])
  const duplicateTitles = useMemo(
    () => new Set(
      Object.entries(
        sortedSessions.reduce<Record<string, number>>((acc, s) => {
          acc[s.title] = (acc[s.title] || 0) + 1
          return acc
        }, {}),
      ).filter(([, n]) => n > 1).map(([t]) => t),
    ),
    [sortedSessions],
  )

  const listCountLabel = search.trim()
    ? `匹配 ${filteredSessions.length} / 共 ${sessions.length}`
    : `任务列表 (${sessions.length})`

  return (
    <aside
      data-component="panel"
      className="flex h-full w-[280px] shrink-0 flex-col border-r border-[var(--color-border-muted)] bg-[var(--color-bg-deep)] md:w-[300px]"
    >
      {/* Header - 仅保留品牌标识 + 设置入口（灰块一体，无分割线） */}
      <div className="sticky top-0 z-10 flex h-12 shrink-0 items-center justify-between bg-[var(--color-bg-deep)]/90 px-3.5 backdrop-blur-md">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-lg)] bg-[var(--color-bg-contrast)] text-[var(--color-text-contrast)]">
            <BrandMark size={15} />
          </div>
          <span className="text-[14px] font-semibold tracking-[-0.02em]" translate="no">Design Agent</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={onToggleTheme}
            data-component="icon-button"
            data-variant="ghost-muted"
            data-size="normal"
            title={scheme === 'dark' ? '切换到浅色' : '切换到深色'}
            aria-label={scheme === 'dark' ? '切换到浅色' : '切换到深色'}
          >
            {scheme === 'dark'
              ? <Sun size={15} aria-hidden="true" />
              : <Moon size={15} aria-hidden="true" />
            }
          </button>
          <button
            onClick={onOpenSettings}
            data-component="icon-button"
            data-variant="ghost-muted"
            data-size="normal"
            title="配置"
            aria-label="打开配置"
          >
            <Settings size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Content 区 */}
      <div className="flex flex-1 flex-col overflow-hidden px-3 pt-3">
        {/* 导航项 */}
        <div className="mb-2 space-y-0.5">
          <button
            onClick={onNew}
            disabled={demoMode}
            title={demoMode ? '演示模式下无法新建任务' : undefined}
            aria-label={demoMode ? '演示模式下无法新建任务' : '新建任务'}
            data-component="button"
            data-variant="contrast"
            data-size="large"
            className={`mb-1 flex w-full items-center justify-center gap-2 px-3 py-2 text-[13px] font-medium ${
              demoMode ? 'cursor-not-allowed opacity-50' : ''
            }`}
          >
            <Plus size={14} aria-hidden="true" />
            新建任务
          </button>

          <button
            onClick={onOpenSkills}
            data-component="button"
            data-variant="ghost-muted"
            data-size="normal"
            className="flex w-full items-center justify-between px-2.5 py-1.5 text-[13px] transition-colors"
          >
            <span className="flex items-center gap-2">
              <Blocks size={14} aria-hidden="true" />
              技能市场
            </span>
            {installedSkillsCount > 0 && (
              <span className="tabular-nums text-[11px] text-[var(--color-text-faint)]">
                {installedSkillsCount}
              </span>
            )}
          </button>
        </div>

        {/* 任务列表标题 + 搜索切换 */}
        <div className="mb-2 mt-1 flex items-center justify-between px-3">
          <span className="text-[12px] text-[var(--color-text-faint)] tabular-nums">
            {listCountLabel}
          </span>
          <button
            onClick={() => setSearchOpen(v => !v)}
            aria-expanded={searchOpen}
            aria-controls="session-search"
            data-component="icon-button"
            data-variant="ghost-muted"
            data-size="normal"
            title="搜索会话"
            aria-label="搜索会话"
          >
            <Search size={12} aria-hidden="true" />
          </button>
        </div>

        {/* 搜索框（按需展开） */}
        {searchOpen && (
          <div className="mb-2 animate-slide-in-right">
            <div className="flex items-center gap-2 rounded-lg bg-[var(--color-bg-base)] px-3 py-2">
              <Search size={13} className="text-[var(--color-text-faint)]" aria-hidden="true" />
              <label htmlFor="session-search" className="sr-only">搜索会话标题</label>
              <input
                id="session-search"
                type="search"
                autoComplete="off"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索会话标题…"
                inputMode="search"
                className="flex-1 bg-transparent text-[13px] placeholder:text-[var(--color-text-faint)]"
              />
              {search && (
                <button
                  onClick={() => setSearch('')}
                  className="text-[var(--color-text-faint)] hover:text-[var(--color-text-muted)]"
                  aria-label="清除搜索"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* 会话列表 */}
        <div className="flex-1 overflow-y-auto overscroll-contain" role="region" aria-label="会话列表">
          {sortedSessions.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-3 py-10 text-center">
              <FolderOpen size={20} className="mb-3 text-[var(--color-text-faint)]" aria-hidden="true" />
              <div className="text-[13px] font-medium text-[var(--color-text-muted)]">
                {search ? '无匹配会话' : '暂无任务'}
              </div>
              {!search && (
                <button
                  onClick={onNew}
                  className="mt-3 text-[12px] text-[var(--color-text-accent)] transition-colors duration-200 hover:text-[var(--color-text-accent-hover)] hover:underline"
                >
                  新建第一个任务
                </button>
              )}
            </div>
          ) : (
            <div role="list">
              {sessionGroups.map(group => (
                <div key={group.key}>
                  <div className="text-[11px] text-[var(--color-text-faint)] px-3 py-1">{group.label}</div>
                  {group.items.map(s => (
                    <div
                      key={s.id}
                      role="listitem"
                      aria-current={s.id === currentId ? 'true' : undefined}
                      data-component="list-item"
                      data-state={s.id === currentId ? 'active' : undefined}
                      className="group relative mb-0.5 flex items-start gap-2 px-2.5 py-2 text-left transition-colors"
                    >
                      <button
                        onClick={() => onSelect(s)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="truncate text-[13px] font-medium leading-snug">{s.title}</div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--color-text-faint)]">
                          <SessionStatusBadge session={s} />
                          <span className="text-[10px] text-[var(--color-text-faint)]">
                            {duplicateTitles.has(s.title)
                              ? formatAbsoluteTime(s.updatedAt)
                              : formatRelativeTime(s.updatedAt)}
                          </span>
                        </div>
                      </button>
                      {/* 删除按钮 */}
                      {confirmDelete === s.id ? (
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => { onDelete(s.id); setConfirmDelete(null) }}
                            className="flex items-center gap-1 rounded p-1 text-[12px] text-[var(--color-state-danger-fg)] hover:bg-[var(--color-state-danger-fg)]/10"
                            title="确认删除"
                            aria-label={`确认删除会话 ${s.title}`}
                          >
                            <Check size={12} aria-hidden="true" />
                            删除
                          </button>
                          <button
                            onClick={() => setConfirmDelete(null)}
                            className="flex items-center gap-1 rounded p-1 text-[12px] text-[var(--color-text-faint)] hover:bg-[var(--alpha-dark-4)]"
                            title="取消"
                            aria-label="取消删除"
                          >
                            <X size={12} aria-hidden="true" />
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => setConfirmDelete(s.id)}
                          className="absolute right-2 top-2 rounded p-1 text-[var(--color-text-faint)] opacity-100 transition-opacity hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-state-danger-fg)] md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                          title="删除会话"
                          aria-label={`删除会话 ${s.title}`}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </aside>
  )
}

/** 会话状态徽章：busy 脉冲；失败红点；user_stop 不显示「出错」 */
function SessionStatusBadge({ session }: { session: ChatSession }) {
  if (session.status === 'running') {
    return (
      <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-text-base)] animate-pulse-dot" aria-label="运行中" />
    )
  }
  if (session.status === 'error' || session.endedReason === 'watchdog'
    || session.endedReason === 'api_error'
    || session.endedReason === 'agent_error'
    || session.endedReason === 'start_failed') {
    return (
      <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-state-danger-fg)]" aria-label="出错" />
    )
  }
  // user_stop / shutdown / zombie_healed / success / idle → 无指示器
  return null
}

/** 会话按日期分组：今天/昨天/7天内/更早 */
type SessionGroup = { key: string; label: string; items: ChatSession[] }

function groupSessionsByDate(sessions: ChatSession[]): SessionGroup[] {
  const now = new Date()
  // 以今天 0 点为基准计算各分组边界
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000
  const startOf7Days = startOfToday - 7 * 24 * 60 * 60 * 1000

  const groups: SessionGroup[] = [
    { key: 'today', label: '今天', items: [] },
    { key: 'yesterday', label: '昨天', items: [] },
    { key: 'week', label: '7天内', items: [] },
    { key: 'earlier', label: '更早', items: [] },
  ]

  for (const s of sessions) {
    if (s.updatedAt >= startOfToday) {
      groups[0].items.push(s)
    } else if (s.updatedAt >= startOfYesterday) {
      groups[1].items.push(s)
    } else if (s.updatedAt >= startOf7Days) {
      groups[2].items.push(s)
    } else {
      groups[3].items.push(s)
    }
  }

  // 过滤掉空分组，不渲染
  return groups.filter(g => g.items.length > 0)
}

/** 绝对时间：用于同名会话区分，如 07-12 15:32 */
function formatAbsoluteTime(ts: number): string {
  const date = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 相对时间格式化：刚刚 / X分钟前 / X小时前 / 昨天 HH:MM / X天前 / MM-DD */
function formatRelativeTime(ts: number): string {
  const now = Date.now()
  const diff = now - ts
  const date = new Date(ts)
  const nowDate = new Date(now)

  const pad = (n: number) => String(n).padStart(2, '0')
  const hh = pad(date.getHours())
  const mm = pad(date.getMinutes())

  // 是否同一天
  const sameDay = date.toDateString() === nowDate.toDateString()
  // 昨天判断
  const yesterdayDate = new Date(now)
  yesterdayDate.setDate(nowDate.getDate() - 1)
  const isYesterday = date.toDateString() === yesterdayDate.toDateString()

  if (diff < 60 * 1000) return '刚刚'
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)}分钟前`
  if (sameDay) return `${Math.floor(diff / 3600000)}小时前`
  if (isYesterday) return `昨天 ${hh}:${mm}`
  if (diff < 7 * 24 * 60 * 60 * 1000) return `${Math.floor(diff / 86400000)}天前`
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
