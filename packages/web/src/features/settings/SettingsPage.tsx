import { useEffect, useRef, useState } from 'react'
import { X, Loader2, Check, Settings as SettingsIcon, Eye, EyeOff } from 'lucide-react'
import { api } from '../../shared/api/client'
import type { AppSettings } from '../../types'

interface Props {
  open: boolean
  onClose: () => void
  showToast: (type: 'error' | 'success' | 'info', message: string, detail?: string) => void
}

const DEFAULT_SETTINGS: AppSettings = {
  model: 'sonnet',
  apiBaseUrl: '',
  apiToken: '',
  effortLevel: 'high',
  alwaysThinking: true,
  apiTimeoutMs: '300000',
}

export function SettingsPage({ open, onClose, showToast }: Props) {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  // 记录打开弹窗时的触发元素，关闭时归还焦点
  const triggerRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    setLoading(true)
    api.getSettings()
      .then(setSettings)
      .catch(err => showToast('error', `加载配置失败: ${err.message}`))
      .finally(() => setLoading(false))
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

  async function handleSave() {
    setSaving(true)
    try {
      await api.saveSettings(settings)
      showToast('success', '配置已保存')
      handleClose()
    } catch (err) {
      showToast('error', `保存失败: ${(err as Error).message}`)
    } finally {
      setSaving(false)
    }
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="配置">
      <div className="absolute inset-0 bg-[var(--alpha-dark-40)] backdrop-blur-sm" onClick={handleClose} aria-hidden="true" data-component="dialog-overlay" />
      <div ref={dialogRef} tabIndex={-1} onKeyDown={handleKeyDown} data-component="dialog" className="relative flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden outline-none">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--color-border-muted)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-lg)] bg-[var(--color-bg-layer-2)] text-[var(--color-text-muted)]">
              <SettingsIcon size={16} aria-hidden="true" />
            </div>
            <div className="text-[15px] font-semibold tracking-[-0.01em]">配置</div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            data-component="icon-button" data-variant="ghost-muted" data-size="large"
            className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-md)]"
            aria-label="关闭配置"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {/* 内容 */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-5">
          {loading ? (
            <div className="flex h-40 items-center justify-center" role="status" aria-label="加载配置中">
              <Loader2 size={24} className="animate-spin text-[var(--color-text-accent)]" aria-hidden="true" />
            </div>
          ) : (
            <div className="space-y-5">
              {/* 模型 */}
              <Field label="模型" hint="Claude Code 内置 preset（sonnet/haiku/opus）">
                <select
                  value={settings.model}
                  onChange={(e) => setSettings(s => ({ ...s, model: e.target.value }))}
                  aria-label="模型"
                  className="w-full rounded-[var(--radius-md)] border border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-3 py-2 text-[13px] focus:border-[var(--color-border-focus)]"
                >
                  <option value="sonnet" translate="no">Sonnet（默认，均衡）</option>
                  <option value="haiku" translate="no">Haiku（快速）</option>
                  <option value="opus" translate="no">Opus（最强）</option>
                </select>
              </Field>

              {/* 推理强度 */}
              <Field label="推理强度" hint="影响思考深度与耗时">
                <select
                  value={settings.effortLevel}
                  onChange={(e) => setSettings(s => ({ ...s, effortLevel: e.target.value }))}
                  aria-label="推理强度"
                  className="w-full rounded-[var(--radius-md)] border border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-3 py-2 text-[13px] focus:border-[var(--color-border-focus)]"
                >
                  <option value="low" translate="no">Low（快速）</option>
                  <option value="medium" translate="no">Medium</option>
                  <option value="high" translate="no">High（深度，默认）</option>
                </select>
              </Field>

              {/* 始终思考 */}
              <Field label="始终启用思考" hint="开启后每轮都会进行深度推理">
                <button
                  type="button"
                  onClick={() => setSettings(s => ({ ...s, alwaysThinking: !s.alwaysThinking }))}
                  role="switch"
                  aria-checked={settings.alwaysThinking}
                  aria-label="始终启用思考"
                  className={`relative h-6 w-11 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 ${settings.alwaysThinking ? 'bg-[var(--color-bg-contrast)]' : 'bg-[var(--color-bg-layer-3)]'}`}
                >
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-[var(--color-bg-base)] shadow transition-transform ${settings.alwaysThinking ? 'translate-x-5' : 'translate-x-0.5'}`} />
                </button>
              </Field>

              {/* API Base URL */}
              <Field label="API 地址" hint="留空使用官方端点">
                <input
                  type="url"
                  inputMode="url"
                  name="apiBaseUrl"
                  autoComplete="url"
                  aria-label="API 地址"
                  spellCheck={false}
                  value={settings.apiBaseUrl}
                  onChange={(e) => setSettings(s => ({ ...s, apiBaseUrl: e.target.value }))}
                  placeholder="https://api.anthropic.com"
                  data-component="input"
                  className="w-full rounded-[var(--radius-md)] border border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-3 py-2 text-[13px] focus:border-[var(--color-border-focus)]"
                />
              </Field>

              {/* API Token */}
              <Field label="API Token" hint="用于调用模型服务的密钥">
                <div className="relative">
                  <input
                    type={showToken ? 'text' : 'password'}
                    name="apiToken"
                    autoComplete="off"
                    spellCheck={false}
                    aria-label="API Token"
                    value={settings.apiToken}
                    onChange={(e) => setSettings(s => ({ ...s, apiToken: e.target.value }))}
                    placeholder="sk-…"
                    data-component="input"
                    className="w-full rounded-lg border border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-3 py-2 pr-9 text-[13px] focus:border-[var(--color-border-focus)]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken(v => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--color-text-faint)] hover:text-[var(--color-text-base)]"
                    aria-label={showToken ? '隐藏 Token' : '显示 Token'}
                    aria-pressed={showToken}
                  >
                    {showToken ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                  </button>
                </div>
              </Field>

              {/* 超时 */}
              <Field label="API 超时（毫秒）" hint="建议 300000（5 分钟）">
                <input
                  type="number"
                  inputMode="numeric"
                  name="apiTimeoutMs"
                  autoComplete="off"
                  aria-label="API 超时毫秒"
                  min={10000}
                  max={7200000}
                  step={1000}
                  spellCheck={false}
                  value={settings.apiTimeoutMs}
                  onChange={(e) => setSettings(s => ({ ...s, apiTimeoutMs: e.target.value }))}
                  placeholder="300000"
                  data-component="input"
                  className="w-full rounded-[var(--radius-md)] border border-[var(--color-border-base)] bg-[var(--color-bg-base)] px-3 py-2 text-[13px] focus:border-[var(--color-border-focus)] tabular-nums"
                />
              </Field>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[var(--color-border-base)] px-5 py-3">
          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg px-3 py-1.5 text-[13px] text-[var(--color-text-muted)] hover:bg-[var(--alpha-dark-4)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || loading}
            className="flex items-center gap-1.5 rounded-[var(--radius-lg)] bg-[var(--color-bg-contrast)] px-4 py-1.5 text-[13px] font-medium text-[var(--color-text-contrast)] shadow-[var(--elevation-button-contrast)] transition-[background,box-shadow] duration-200 ease-out hover:shadow-[var(--elevation-button-contrast-hover)] disabled:opacity-40"
          >
            {saving ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
            保存
          </button>
        </div>
      </div>
    </div>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between">
        <span className="text-[13px] font-medium text-[var(--color-text-base)]">{label}</span>
        {hint && <span className="text-[11px] text-[var(--color-text-faint)]" translate="no">{hint}</span>}
      </div>
      {children}
    </div>
  )
}
