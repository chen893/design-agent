import { useEffect, useState, type ReactNode } from 'react'
import { X, Loader2, Check, Settings as SettingsIcon, Eye, EyeOff } from 'lucide-react'
import { api } from '../../shared/api/client'
import { errorToastMessage } from '../../shared/lib/errors'
import { Button } from '../../shared/ui/button.js'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../shared/ui/dialog.js'
import { Switch } from '../../shared/ui/switch.js'
import type { AppSettings } from '../../types'
import { buildSettingsUpdate } from './settings-update.js'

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

  async function handleSave() {
    setSaving(true)
    try {
      await api.saveSettings(buildSettingsUpdate({ settings, apiToken, clearApiToken }))
      showToast('success', '配置已保存')
      onClose()
    } catch (error: unknown) {
      showToast('error', errorToastMessage(error, '保存配置失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[88vh] max-w-lg flex-col overflow-hidden p-0"
      >
        <DialogHeader className="flex shrink-0 flex-row items-center justify-between px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-bg-layer-2)] text-[var(--color-text-muted)]">
              <SettingsIcon size={14} aria-hidden="true" />
            </div>
            <DialogTitle className="text-[14px]">配置</DialogTitle>
            <DialogDescription className="sr-only">
              设置模型、推理强度与 API 连接信息
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <Button type="button" variant="ghost-muted" size="icon" aria-label="关闭配置">
              <X size={16} aria-hidden="true" />
            </Button>
          </DialogClose>
        </DialogHeader>

        <div data-component="divider" className="mx-5" />

        <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          {loading ? (
            <div className="flex h-40 items-center justify-center" role="status" aria-label="加载配置中">
              <Loader2 size={22} className="animate-spin text-[var(--color-text-faint)]" aria-hidden="true" />
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <Field id="settings-model" label="模型" hint="Claude Code 内置 preset（sonnet / haiku / opus）">
                <select
                  id="settings-model"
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

              <Field id="settings-effort" label="推理强度" hint="影响思考深度与耗时">
                <select
                  id="settings-effort"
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
                <Switch
                  checked={settings.alwaysThinking}
                  onCheckedChange={(checked) => setSettings(s => ({
                    ...s,
                    alwaysThinking: checked,
                  }))}
                  aria-label="始终启用思考"
                />
              </div>

              <Field id="settings-api-base-url" label="API 地址" hint="留空使用官方端点">
                <input
                  id="settings-api-base-url"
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
                id="settings-api-token"
                label="API Token"
                hint={clearApiToken
                  ? '保存后清除已配置的 Token'
                  : settings.apiTokenConfigured
                    ? '已配置；留空会保留原 Token'
                    : '尚未配置'}
              >
                <div className="relative">
                  <input
                    id="settings-api-token"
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
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon"
                    onClick={() => setShowToken(v => !v)}
                    className="absolute inset-y-0 right-0 h-full w-8 rounded-l-none"
                    aria-label={showToken ? '隐藏 Token' : '显示 Token'}
                    aria-pressed={showToken}
                  >
                    {showToken
                      ? <EyeOff size={14} strokeWidth={1.75} aria-hidden="true" />
                      : <Eye size={14} strokeWidth={1.75} aria-hidden="true" />}
                  </Button>
                </div>
                {settings.apiTokenConfigured ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="small"
                    onClick={() => {
                      setApiToken('')
                      setClearApiToken((value) => !value)
                    }}
                    className="mt-1.5 h-auto self-start px-0 text-[12px] text-[var(--color-state-danger-fg)] hover:bg-transparent hover:underline"
                  >
                    {clearApiToken ? '保留已保存 Token' : '清除已保存 Token'}
                  </Button>
                ) : null}
              </Field>

            </div>
          )}
        </div>

        <div data-component="divider" className="mx-5" />

        <DialogFooter className="shrink-0 px-5 py-3">
          <DialogClose asChild>
            <Button type="button" variant="ghost-muted">
              取消
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant="contrast"
            onClick={() => { void handleSave() }}
            disabled={saving || loading}
          >
            {saving
              ? <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              : <Check size={13} aria-hidden="true" />}
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex flex-col gap-0.5">
        <label htmlFor={id} className="text-[13px] font-medium text-[var(--color-text-base)]">
          {label}
        </label>
        {hint ? (
          <span className="text-[11px] leading-snug text-[var(--color-text-faint)]" translate="no">
            {hint}
          </span>
        ) : null}
      </span>
      {children}
    </div>
  )
}
