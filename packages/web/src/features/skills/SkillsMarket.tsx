import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { X, Check, Trash2, Loader2, Blocks, Sparkles } from 'lucide-react'
import { api } from '../../shared/api/client'
import type { DesignSkillInfo } from '../../types'
import { errorToastMessage } from '../../shared/lib/errors'
import { Button } from '../../shared/ui/button.js'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../shared/ui/dialog.js'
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
    onClose()
    onCreateDesignSkill?.()
  }

  if (!open) return null

  const activeSkill = resolveActiveDesignSkill(designSkills, selectedDesignSkillId)?.id
  const builtins = designSkills.filter((s) => s.source === 'builtin')
  const users = designSkills.filter((s) => s.source === 'user')

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) onClose()
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="flex max-h-[88vh] max-w-2xl flex-col overflow-hidden p-0 isolate"
          onEscapeKeyDown={(event) => {
            if (!pendingUninstall) return
            event.preventDefault()
            setPendingUninstall(null)
          }}
        >
          <DialogHeader className="flex shrink-0 flex-row items-center justify-between px-5 py-3.5">
            <div className="flex items-center gap-2.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-bg-layer-2)] text-[var(--color-text-muted)]">
                <Blocks size={14} aria-hidden="true" />
              </div>
              <div>
                <DialogTitle className="text-[14px]">设计 Skill</DialogTitle>
                <DialogDescription className="text-[11px] leading-normal text-[var(--color-text-faint)]">
                  选用版本或自定义；创建走对话，不粘贴 SKILL.md
                </DialogDescription>
              </div>
            </div>
            <DialogClose asChild>
              <Button type="button" variant="ghost-muted" size="icon" aria-label="关闭设计 Skill">
                <X size={16} aria-hidden="true" />
              </Button>
            </DialogClose>
          </DialogHeader>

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
                          <Button
                            type="button"
                            variant={selected ? 'ghost-muted' : 'outline'}
                            size="small"
                            disabled={!skill.selectable || selected || busyId === skill.id}
                            onClick={() => onSelectDesignSkill?.(storedDesignSkillId(skill))}
                            aria-label={selected ? `当前使用 ${skill.label || skill.name}` : undefined}
                          >
                            {selected
                              ? <Check size={12} aria-hidden="true" />
                              : skill.selectable ? '使用' : '不可用'}
                          </Button>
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
                              <Button
                                type="button"
                                variant={selected ? 'ghost-muted' : 'outline'}
                                size="small"
                                disabled={!skill.selectable || selected || busyId === skill.id}
                                onClick={() => onSelectDesignSkill?.(skill.id)}
                                aria-label={selected ? `当前使用 ${skill.label || skill.name}` : undefined}
                              >
                                {selected
                                  ? <Check size={12} aria-hidden="true" />
                                  : skill.selectable ? '使用' : '不可用'}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost-muted"
                                size="icon"
                                disabled={busyId === skill.id}
                                onClick={() => setPendingUninstall(skill)}
                                aria-label={`卸载 ${skill.label || skill.name}`}
                              >
                                <Trash2 size={14} aria-hidden="true" />
                              </Button>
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
                    <Button
                      type="button"
                      variant="contrast"
                      onClick={handleCreate}
                    >
                      用对话创建
                    </Button>
                  </div>
                </section>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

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
