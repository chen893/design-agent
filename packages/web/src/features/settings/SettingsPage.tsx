import { useEffect, useRef, useState, type ReactNode } from 'react'
import { X, Loader2, Check, Settings as SettingsIcon, Eye, EyeOff } from 'lucide-react'
import { api } from '../../shared/api/client'
import { errorToastMessage } from '../../shared/lib/errors'
import type { AppSettings } from '../../types'

interface Props {
  open: boolean
  onClose: () => void
  showToast: (type: 'error' | 'success' | 'info', message: string, detail?: string) => void
}

const DEFAULT_SETTINGS: AppSettings = {
  model: 'sonnet',
  apiBaseUrl: '',
  apiTokenConfigured: false,
  effortLevel: 'high',
  alwaysThinking: true,
}

/** 与 design-system input 对齐：高度 / 内边距由 data-component 管，这里只补宽度 */
const controlClass = 'w-full text-[13px] text-[var(--color-text-base)]'

export function SettingsPage({ open, onClose, showToast }: Props) {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [apiToken, setApiToken] = useState('')
  const [clearApiToken, setClearApiToken] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    setLoading(true)
    api.getSettings()
      .then((next) => {
        setSettings(next)
        setApiToken('')
        setClearApiToken(false)
        setShowToken(false)
      })
      .catch((error: unknown) => {
        showToast('error', errorToastMessage(error, '加载配置失败'))
      })
      .finally(() => setLoading(false))
  }, [open, showToast])

  useEffect(() => {
    if (!open) return
    triggerRef.current = document.activeElement as HTMLElement
    const timer = setTimeout(() => dialogRef.current?.focus(), 0)
    return () => {
      clearTimeout(timer)
    }
  }, [open])

  function handleClose() {
    triggerRef.current?.focus()
    onClose()
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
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

  async function handleSave() {
    setSaving(true)
    try {
      const replacement = apiToken.trim()
      await api.saveSettings({
        model: settings.model,
        apiBaseUrl: settings.apiBaseUrl,
        effortLevel: settings.effortLevel,
        alwaysThinking: settings.alwaysThinking,
        apiToken: clearApiToken
          ? { action: 'clear' }
          : replacement
            ? { action: 'replace', value: replacement }
            : { action: 'keep' },
      })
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
        className="relative flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden outline-none"
      >
        <div className="flex shrink-0 items-center justify-between px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-bg-layer-2)] text-[var(--color-text-muted)]">
              <SettingsIcon size={14} aria-hidden="true" />
            </div>
            <div className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--color-text-base)]">配置</div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            data-component="icon-button"
            data-variant="ghost-muted"
            data-size="large"
            aria-label="关闭配置"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div data-component="divider" className="mx-5" />

        <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          {loading ? (
            <div className="flex h-40 items-center justify-center" role="status" aria-label="加载配置中">
              <Loader2 size={22} className="animate-spin text-[var(--color-text-faint)]" aria-hidden="true" />
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <Field label="模型" hint="Claude Code 内置 preset（sonnet / haiku / opus）">
                <select
                  value={settings.model}
                  onChange={(e) => setSettings(s => ({
                    ...s,
                    model: e.target.value as AppSettings['model'],
                  }))}
                  aria-label="模型"
                  data-component="input"
                  className={controlClass}
                >
                  <option value="sonnet" translate="no">Sonnet（默认，均衡）</option>
                  <option value="haiku" translate="no">Haiku（快速）</option>
                  <option value="opus" translate="no">Opus（最强）</option>
                </select>
              </Field>

              <Field label="推理强度" hint="影响思考深度与耗时">
                <select
                  value={settings.effortLevel}
                  onChange={(e) => setSettings(s => ({
                    ...s,
                    effortLevel: e.target.value as AppSettings['effortLevel'],
                  }))}
                  aria-label="推理强度"
                  data-component="input"
                  className={controlClass}
                >
                  <option value="low" translate="no">Low（快速）</option>
                  <option value="medium" translate="no">Medium</option>
                  <option value="high" translate="no">High（深度，默认）</option>
                </select>
              </Field>

              <div className="flex items-center justify-between gap-4 rounded-[var(--radius-md)] bg-[var(--color-bg-layer-1)] px-3.5 py-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium leading-none text-[var(--color-text-base)]">始终启用思考</div>
                  <div className="mt-1.5 text-[11px] leading-snug text-[var(--color-text-faint)]">
                    开启后每轮都会进行深度推理
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSettings(s => ({ ...s, alwaysThinking: !s.alwaysThinking }))}
                  role="switch"
                  aria-checked={settings.alwaysThinking}
                  aria-label="始终启用思考"
                  className={`relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 ${
                    settings.alwaysThinking
                      ? 'bg-[var(--color-bg-contrast)]'
                      : 'bg-[var(--color-bg-layer-3)]'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-[var(--color-bg-base)] shadow-sm transition-transform ${
                      settings.alwaysThinking ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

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
                  className={controlClass}
                />
              </Field>

              <Field
                label="API Token"
                hint={clearApiToken
                  ? '保存后清除已配置的 Token'
                  : settings.apiTokenConfigured
                    ? '已配置；留空会保留原 Token'
                    : '尚未配置'}
              >
                <div className="relative">
                  <input
                    type={showToken ? 'text' : 'password'}
                    name="apiToken"
                    autoComplete="off"
                    spellCheck={false}
                    aria-label="API Token"
                    value={apiToken}
                    onChange={(e) => {
                      setApiToken(e.target.value)
                      setClearApiToken(false)
                    }}
                    placeholder={settings.apiTokenConfigured ? '已配置，输入新值以替换' : '输入 Token'}
                    data-component="input"
                    className={`${controlClass} settings-token-input`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken(v => !v)}
                    className="absolute inset-y-0 right-0 flex w-8 items-center justify-center text-[var(--color-text-faint)] transition-colors hover:text-[var(--color-text-base)]"
                    aria-label={showToken ? '隐藏 Token' : '显示 Token'}
                    aria-pressed={showToken}
                  >
                    {showToken
                      ? <EyeOff size={14} strokeWidth={1.75} aria-hidden="true" />
                      : <Eye size={14} strokeWidth={1.75} aria-hidden="true" />}
                  </button>
                </div>
                {settings.apiTokenConfigured ? (
                  <button
                    type="button"
                    onClick={() => {
                      setApiToken('')
                      setClearApiToken((value) => !value)
                    }}
                    className="mt-2 text-[12px] text-[var(--color-state-danger-fg)] hover:underline focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
                  >
                    {clearApiToken ? '保留已保存 Token' : '清除已保存 Token'}
                  </button>
                ) : null}
              </Field>

            </div>
          )}
        </div>

        <div data-component="divider" className="mx-5" />

        <div className="flex shrink-0 items-center justify-end gap-2 px-5 py-3">
          <button
            type="button"
            onClick={handleClose}
            className="rounded-[var(--radius-md)] px-3 py-1.5 text-[13px] text-[var(--color-text-muted)] transition-colors hover:bg-[var(--alpha-dark-4)] hover:text-[var(--color-text-base)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || loading}
            className="flex h-7 items-center gap-1.5 rounded-[var(--radius-md)] bg-[var(--color-bg-contrast)] px-3 text-[13px] font-medium text-[var(--color-text-contrast)] shadow-[var(--elevation-button-contrast)] transition-[background,box-shadow] duration-200 ease-out hover:shadow-[var(--elevation-button-contrast-hover)] disabled:opacity-40"
          >
            {saving
              ? <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              : <Check size={13} aria-hidden="true" />}
            保存
          </button>
        </div>
      </div>
    </div>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="flex flex-col gap-0.5">
        <span className="text-[13px] font-medium text-[var(--color-text-base)]">{label}</span>
        {hint ? (
          <span className="text-[11px] leading-snug text-[var(--color-text-faint)]" translate="no">
            {hint}
          </span>
        ) : null}
      </span>
      {children}
    </label>
  )
}
