import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { X, Check, Trash2, Loader2, Blocks, Sparkles } from 'lucide-react'
import { api } from '../../shared/api/client'
import type { DesignSkillInfo } from '../../types'
import { errorToastMessage } from '../../shared/lib/errors'
import { resolveActiveDesignSkill, storedDesignSkillId } from './designSkillSelection'

const ConfirmDialog = lazy(async () => {
  const module = await import('../../shared/ui/ConfirmDialog.js')
  return { default: module.ConfirmDialog }
})

interface Props {
  open: boolean
  onClose: () => void
  onChanged: () => void
  showToast: (type: 'error' | 'success' | 'info', message: string, detail?: string) => void
  selectedDesignSkillId?: string
  onSelectDesignSkill?: (id: string | undefined) => void
  onDesignSkillsChanged?: () => void
  /** 用对话创建：关闭弹窗并预填草稿 */
  onCreateDesignSkill?: () => void
}

export function SkillsMarket({
  open,
  onClose,
  onChanged,
  showToast,
  selectedDesignSkillId,
  onSelectDesignSkill,
  onDesignSkillsChanged,
  onCreateDesignSkill,
}: Props) {
  const [designSkills, setDesignSkills] = useState<DesignSkillInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [pendingUninstall, setPendingUninstall] = useState<DesignSkillInfo | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setDesignSkills(await api.listDesignSkills())
    } catch (error) {
      showToast('error', errorToastMessage(error, '加载设计 Skill 失败'))
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    if (!open) return
    void load()
  }, [load, open])

  useEffect(() => {
    if (!open) return
    triggerRef.current = document.activeElement as HTMLElement
    const timer = setTimeout(() => dialogRef.current?.focus(), 0)
    return () => clearTimeout(timer)
  }, [open])

  function handleClose() {
    triggerRef.current?.focus()
    onClose()
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      if (pendingUninstall) {
        setPendingUninstall(null)
        return
      }
      handleClose()
      return
    }
    if (e.key !== 'Tab') return
    const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])',
    )
    if (!focusables || focusables.length === 0) return
    const enabled = Array.from(focusables).filter(el => !el.hasAttribute('disabled'))
    if (enabled.length === 0) return
    const first = enabled[0]
    const last = enabled[enabled.length - 1]
    const active = document.activeElement as HTMLElement | null
    if (e.shiftKey) {
      if (active === first || !dialogRef.current?.contains(active)) {
        e.preventDefault()
        last.focus()
      }
    } else if (active === last || !dialogRef.current?.contains(active)) {
      e.preventDefault()
      first.focus()
    }
  }

  async function confirmUninstall() {
    const skill = pendingUninstall
    if (!skill || skill.source === 'builtin') return
    setBusyId(skill.id)
    try {
      await api.uninstallDesignSkill(skill.id)
      if (selectedDesignSkillId === skill.id) onSelectDesignSkill?.(undefined)
      showToast('info', `已卸载设计 Skill「${skill.label || skill.name}」`)
      setPendingUninstall(null)
      await load()
      onDesignSkillsChanged?.()
      onChanged()
    } catch (error) {
      showToast('error', errorToastMessage(error, '卸载失败'))
    } finally {
      setBusyId(null)
    }
  }

  function handleCreate() {
    handleClose()
    onCreateDesignSkill?.()
  }

  if (!open) return null

  const activeSkill = resolveActiveDesignSkill(designSkills, selectedDesignSkillId)?.id
  const builtins = designSkills.filter((s) => s.source === 'builtin')
  const users = designSkills.filter((s) => s.source === 'user')

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="设计 Skill">
        <div
          className="absolute inset-0"
          onClick={handleClose}
          aria-hidden="true"
          data-component="dialog-overlay"
        />
        <div
          ref={dialogRef}
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          data-component="dialog"
          className="relative z-10 flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden outline-none isolate"
        >
          <div className="flex shrink-0 items-center justify-between px-5 py-3.5">
            <div className="flex items-center gap-2.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-bg-layer-2)] text-[var(--color-text-muted)]">
                <Blocks size={14} aria-hidden="true" />
              </div>
              <div>
                <div className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--color-text-base)]">设计 Skill</div>
                <div className="text-[11px] text-[var(--color-text-faint)]">
                  选用版本或自定义；创建走对话，不粘贴 SKILL.md
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleClose}
              data-component="icon-button"
              data-variant="ghost-muted"
              data-size="large"
              aria-label="关闭"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div data-component="divider" className="mx-5" />

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
            {loading ? (
              <div className="flex h-40 items-center justify-center" role="status">
                <Loader2 size={22} className="animate-spin text-[var(--color-text-faint)]" aria-hidden="true" />
              </div>
            ) : (
              <div className="flex flex-col gap-5">
                <section className="flex flex-col gap-2">
                  <h3 className="text-[12px] font-medium text-[var(--color-text-faint)]">内置设计 Skill</h3>
                  <ul className="flex flex-col gap-2">
                    {builtins.map((skill) => {
                      const selected = activeSkill === skill.id
                      return (
                        <li
                          key={skill.id}
                          className="flex items-start justify-between gap-3 rounded-[var(--radius-lg)] bg-[var(--color-bg-layer-1)] px-3 py-3"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-[var(--color-text-base)]">
                              <span>{skill.label || skill.name}</span>
                              {skill.isDefault && (
                                <span data-component="tag">默认</span>
                              )}
                              {selected && <span data-component="tag">当前会话</span>}
                            </div>
                            <div className="mt-1.5 text-[12px] leading-snug text-[var(--color-text-muted)]">
                              {skill.summary || skill.description || skill.id}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={!skill.selectable || selected || busyId === skill.id}
                            onClick={() => onSelectDesignSkill?.(storedDesignSkillId(skill))}
                            data-component="button"
                            data-variant={selected ? 'ghost-muted' : 'outline'}
                            data-size="small"
                          >
                            {selected
                              ? <Check size={12} aria-hidden="true" />
                              : skill.selectable ? '使用' : '不可用'}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </section>

                {users.length > 0 && (
                  <section className="flex flex-col gap-2">
                    <h3 className="text-[12px] font-medium text-[var(--color-text-faint)]">自定义</h3>
                    <ul className="flex flex-col gap-2">
                      {users.map((skill) => {
                        const selected = activeSkill === skill.id
                        return (
                          <li
                            key={skill.id}
                            className="flex items-start justify-between gap-3 rounded-[var(--radius-lg)] bg-[var(--color-bg-layer-1)] px-3 py-3"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-[var(--color-text-base)]">
                                <span>{skill.label || skill.name}</span>
                                <span data-component="tag">用户</span>
                                {selected && <span data-component="tag">当前会话</span>}
                              </div>
                              <div className="mt-1.5 text-[12px] leading-snug text-[var(--color-text-muted)] line-clamp-2">
                                {skill.summary || skill.description || skill.id}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                disabled={!skill.selectable || selected || busyId === skill.id}
                                onClick={() => onSelectDesignSkill?.(skill.id)}
                                data-component="button"
                                data-variant={selected ? 'ghost-muted' : 'outline'}
                                data-size="small"
                              >
                                {selected
                                  ? <Check size={12} aria-hidden="true" />
                                  : skill.selectable ? '使用' : '不可用'}
                              </button>
                              <button
                                type="button"
                                disabled={busyId === skill.id}
                                onClick={() => setPendingUninstall(skill)}
                                data-component="icon-button"
                                data-variant="ghost-muted"
                                data-size="normal"
                                aria-label={`卸载 ${skill.name}`}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </li>
                        )
                      })}
                    </ul>
                  </section>
                )}

                <section className="flex flex-col gap-3 rounded-[var(--radius-lg)] bg-[var(--color-bg-layer-1)] px-3.5 py-3.5">
                  <div className="flex items-start gap-2.5">
                    <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-bg-layer-2)] text-[var(--color-text-muted)]">
                      <Sparkles size={12} aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-[var(--color-text-base)]">创建自定义设计 Skill</div>
                      <p className="mt-1 text-[12px] leading-snug text-[var(--color-text-muted)]">
                        在对话里说明意图，Agent 会访谈、起草并安装。装好后可在输入框旁选用。
                      </p>
                    </div>
                  </div>
                  <div>
                    <button
                      type="button"
                      onClick={handleCreate}
                      data-component="button"
                      data-variant="contrast"
                      data-size="normal"
                    >
                      用对话创建
                    </button>
                  </div>
                </section>
              </div>
            )}
          </div>
        </div>
      </div>

      {pendingUninstall && (
        <Suspense fallback={null}>
          <ConfirmDialog
            open
            title="卸载设计 Skill？"
            message={`将删除「${pendingUninstall.label || pendingUninstall.name}」（${pendingUninstall.id}）。此操作不可撤销。`}
            confirmLabel="卸载"
            danger
            confirming={busyId === pendingUninstall.id}
            onConfirm={() => { void confirmUninstall() }}
            onCancel={() => setPendingUninstall(null)}
          />
        </Suspense>
      )}
    </>
  )
}
