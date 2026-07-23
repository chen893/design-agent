import { useEffect, useMemo, useRef, useState } from 'react'
import { X, Search, Check, Trash2, Loader2, Blocks, ExternalLink } from 'lucide-react'
import { api } from '../../shared/api/client'
import type { MarketSkill } from '../../types'

interface Props {
  open: boolean
  onClose: () => void
  onChanged: () => void
  showToast: (type: 'error' | 'success' | 'info', message: string, detail?: string) => void
}

export function SkillsMarket({ open, onClose, onChanged, showToast }: Props) {
  const [skills, setSkills] = useState<MarketSkill[]>([])
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  // 记录打开弹窗时的触发元素，关闭时归还焦点
  const triggerRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    load()
  }, [open])

  // 打开时记录触发元素并聚焦弹窗
  useEffect(() => {
    if (!open) return
    triggerRef.current = document.activeElement as HTMLElement
    const timer = setTimeout(() => dialogRef.current?.focus(), 0)
    return () => {
      clearTimeout(timer)
    }
  }, [open])

  // 关闭弹窗：先归还焦点给触发元素，再调用 onClose
  function handleClose() {
    triggerRef.current?.focus()
    onClose()
  }

  // 焦点陷阱：Tab/Shift+Tab 在弹窗内循环；Escape 关闭
  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      handleClose()
      return
    }
    if (e.key !== 'Tab') return
    // 查询弹窗内所有可聚焦元素，过滤掉 disabled 的
    const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'
    )
    if (!focusables || focusables.length === 0) return
    const enabled = Array.from(focusables).filter(el => !el.hasAttribute('disabled'))
    if (enabled.length === 0) return
    const first = enabled[0]
    const last = enabled[enabled.length - 1]
    const active = document.activeElement as HTMLElement | null
    if (e.shiftKey) {
      // Shift+Tab：焦点在第一个时循环到最后一个
      if (active === first || !dialogRef.current?.contains(active)) {
        e.preventDefault()
        last.focus()
      }
    } else {
      // Tab：焦点在最后一个时循环到第一个
      if (active === last || !dialogRef.current?.contains(active)) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  async function load() {
    setLoading(true)
    try {
      const [market, installed] = await Promise.all([api.listMarketSkills(), api.listInstalledSkills()])
      const installedIds = new Set(installed.map(s => s.id))
      setSkills(market.map(s => ({ ...s, installed: installedIds.has(s.id) })))
    } catch (err) {
      showToast('error', `加载技能市场失败，请检查网络后重试: ${(err as Error).message}`)
    } finally {
      setLoading(false)
    }
  }

  async function handleInstall(skill: MarketSkill) {
    setBusyId(skill.id)
    try {
      await api.installSkill(skill.id)
      setSkills(prev => prev.map(s => s.id === skill.id ? { ...s, installed: true } : s))
      showToast('success', `已安装技能「${skill.name}」到 .claude/skills/${skill.id}`)
      onChanged()
    } catch (err) {
      showToast('error', `安装失败: ${(err as Error).message}`)
    } finally {
      setBusyId(null)
    }
  }

  async function handleUninstall(skill: MarketSkill) {
    setBusyId(skill.id)
    try {
      await api.uninstallSkill(skill.id)
      setSkills(prev => prev.map(s => s.id === skill.id ? { ...s, installed: false } : s))
      showToast('info', `已卸载技能「${skill.name}」`)
      onChanged()
    } catch (err) {
      showToast('error', `卸载失败: ${(err as Error).message}`)
    } finally {
      setBusyId(null)
    }
  }

  // 搜索过滤 + 分类分组：只在 skills/search 变化时重算（hooks 须位于 early return 之前）
  const filtered = useMemo(
    () => skills.filter(s =>
      !search ||
      s.name.toLowerCase().includes(search.toLowerCase()) ||
      s.description.toLowerCase().includes(search.toLowerCase()) ||
      s.tags?.some(t => t.toLowerCase().includes(search.toLowerCase()))
    ),
    [skills, search],
  )
  // 一次遍历完成分组，渲染时 O(1) 取用（避免每分类再 filter 一遍）
  const groupedByCategory = useMemo(() => {
    const map = new Map<string, MarketSkill[]>()
    for (const s of filtered) {
      const cat = s.category || '其他'
      const list = map.get(cat)
      if (list) list.push(s)
      else map.set(cat, [s])
    }
    return map
  }, [filtered])
  const categories = useMemo(() => Array.from(groupedByCategory.keys()), [groupedByCategory])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="技能市场">
      {/* 遮罩 */}
      <div className="absolute inset-0 bg-[var(--alpha-dark-40)] backdrop-blur-sm" onClick={handleClose} aria-hidden="true" data-component="dialog-overlay" />

      {/* 弹窗 */}
      <div ref={dialogRef} tabIndex={-1} onKeyDown={handleKeyDown} data-component="dialog" className="relative flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden outline-none">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--color-border-muted)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-lg)] bg-[var(--color-bg-layer-2)] text-[var(--color-text-muted)]">
              <Blocks size={16} aria-hidden="true" />
            </div>
            <div>
              <div className="text-[15px] font-semibold tracking-[-0.01em]">技能市场</div>
              <div className="text-[12px] text-[var(--color-text-faint)]">
                安装到当前项目
              </div>
            </div>
          </div>
          <button
            onClick={handleClose}
            data-component="icon-button" data-variant="ghost-muted" data-size="large"
            className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-md)]"
            aria-label="关闭技能市场"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {/* 搜索栏 */}
        <div className="border-b border-[var(--color-border-muted)] px-5 py-3">
          <div className="flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-3 py-2">
            <Search size={14} className="text-[var(--color-text-faint)]" aria-hidden="true" />
            <label htmlFor="skill-search" className="sr-only">搜索技能</label>
            <input
              id="skill-search"
              type="search"
              autoComplete="off"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索技能名称、描述或标签…"
              inputMode="search"
              className="flex-1 bg-transparent text-[13px] placeholder:text-[var(--color-text-faint)]"
            />
          </div>
        </div>

        {/* 内容 */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          {loading ? (
            <div className="flex h-40 items-center justify-center" role="status" aria-label="加载技能列表中">
              <Loader2 size={24} className="animate-spin text-[var(--color-text-accent)]" aria-hidden="true" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex h-40 items-center justify-center text-[13px] text-[var(--color-text-faint)]">
              {search ? '无匹配技能' : '暂无可用技能'}
            </div>
          ) : (
            <div className="space-y-5">
              {categories.map((cat) => (
                <div key={cat}>
                  <div className="mb-2 text-[12px] text-[var(--color-text-faint)]">
                    {cat}
                  </div>
                  <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {(groupedByCategory.get(cat) ?? []).map((skill) => (
                      <div
                        key={skill.id}
                        className="flex flex-col rounded-[var(--radius-xl)] px-3.5 py-3 transition-colors hover:bg-[var(--color-bg-layer-2)]"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[13px] font-semibold">{skill.name}</span>
                              {skill.installed && (
                                <span className="flex shrink-0 items-center gap-0.5 text-[11px] text-[var(--color-text-muted)]">
                                  <Check size={11} aria-hidden="true" /> 已安装
                                </span>
                              )}
                            </div>
                            <div className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
                              {skill.description}
                            </div>
                          </div>
                        </div>
                        {skill.tags && skill.tags.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {skill.tags.map(t => (
                              <span key={t} className="text-[11px] text-[var(--color-text-faint)]">
                                {t}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="mt-3 flex items-center justify-between">
                          <span className="text-[11px] text-[var(--color-text-faint)]">
                            {skill.author ? `by ${skill.author}` : ''}
                          </span>
                          {skill.installed ? (
                            <button
                              onClick={() => handleUninstall(skill)}
                              disabled={busyId === skill.id}
                              className="flex items-center gap-1 rounded-[var(--radius-lg)] px-2.5 py-1 text-[12px] text-[var(--color-text-faint)] transition-colors hover:bg-[var(--color-bg-base)] hover:text-[var(--color-state-danger-fg)] disabled:opacity-40"
                              aria-label={`卸载技能 ${skill.name}`}
                            >
                              {busyId === skill.id ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <Trash2 size={12} aria-hidden="true" />}
                              卸载
                            </button>
                          ) : (
                            <button
                              onClick={() => handleInstall(skill)}
                              disabled={busyId === skill.id}
                              className="flex items-center gap-1 rounded-[var(--radius-lg)] bg-[var(--color-bg-contrast)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-text-contrast)] shadow-[var(--elevation-button-contrast)] transition-[background,box-shadow] duration-200 ease-out hover:shadow-[var(--elevation-button-contrast-hover)] disabled:opacity-40"
                              aria-label={`安装技能 ${skill.name}`}
                            >
                              {busyId === skill.id ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <span className="text-[14px] leading-none" aria-hidden="true">+</span>}
                              安装
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-[var(--color-border-base)] px-5 py-3 text-[11px] text-[var(--color-text-faint)]">
          <span translate="no">技能遵循 Agent Skills 开放标准（agentskills.io）</span>
          <a
            href="https://github.com/ComposioHQ/awesome-claude-skills"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 hover:text-[var(--color-text-muted)]"
          >
            社区技能库 <ExternalLink size={11} aria-hidden="true" />
          </a>
        </div>
      </div>
    </div>
  )
}
