import { Router } from 'express'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import {
  PROJECT_SETTINGS_PATH, PROJECT_CLAUDE_DIR,
} from '@design-agent/agent-core'
import {
  AppSettingsSchema,
  AppSettingsUpdateSchema,
  appError,
  type AppSettings,
} from '@design-agent/shared'

interface SettingsRouterOptions {
  settingsPath: string
  settingsDirectory: string
}

/** 默认配置（settings.json 不存在时返回） */
const DEFAULT_SETTINGS: AppSettings = {
  model: 'sonnet',
  apiBaseUrl: '',
  apiTokenConfigured: false,
  effortLevel: 'high',
  alwaysThinking: true,
}

export function createSettingsRouter(options: SettingsRouterOptions = {
  settingsPath: PROJECT_SETTINGS_PATH,
  settingsDirectory: PROJECT_CLAUDE_DIR,
}) {
  const router = Router()

  router.get('/settings', (_req, res) => {
    if (!existsSync(options.settingsPath)) {
      return res.json(DEFAULT_SETTINGS)
    }

    try {
      const raw = readSettings(options.settingsPath)
      const env = settingsEnv(raw)
      const settings = AppSettingsSchema.parse({
        model: (raw.model as string) || 'sonnet',
        apiBaseUrl: stringSetting(env.ANTHROPIC_BASE_URL),
        apiTokenConfigured: stringSetting(env.ANTHROPIC_AUTH_TOKEN).length > 0,
        effortLevel: (raw.effortLevel as string) || 'high',
        alwaysThinking: raw.alwaysThinkingEnabled !== false,
      })
      res.json(settings)
    } catch (e) {
      console.error('[settings] 读取失败:', (e as Error).message)
      res.status(500).json({ error: appError('INTERNAL', '读取配置失败') })
    }
  })

  router.post('/settings', (req, res) => {
    const parsed = AppSettingsUpdateSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: appError('VALIDATION', '配置格式无效') })
    }
    const body = parsed.data

    // 先读取现有文件（保留未由 UI 暴露的字段，如 permissions、其他 env）
    let existing: Record<string, unknown> = {}
    if (existsSync(options.settingsPath)) {
      try {
        existing = readSettings(options.settingsPath)
      } catch (e) {
        console.error('[settings] 现有配置无法解析:', (e as Error).message)
        return res.status(500).json({
          error: appError('INTERNAL', '现有配置无法解析，未执行覆盖'),
        })
      }
    }

    const mergedEnv = { ...settingsEnv(existing) }
    mergedEnv.ANTHROPIC_BASE_URL = body.apiBaseUrl
    if (body.apiToken.action === 'replace') {
      mergedEnv.ANTHROPIC_AUTH_TOKEN = body.apiToken.value
    } else if (body.apiToken.action === 'clear') {
      delete mergedEnv.ANTHROPIC_AUTH_TOKEN
    }

    const merged: Record<string, unknown> = {
      ...existing,
      model: body.model,
      effortLevel: body.effortLevel,
      alwaysThinkingEnabled: body.alwaysThinking,
      env: mergedEnv,
    }

    try {
      mkdirSync(options.settingsDirectory, { recursive: true })
      writeFileSync(options.settingsPath, JSON.stringify(merged, null, 2), 'utf-8')
      console.log(`[settings] 已保存到 ${options.settingsPath}`)
      res.json({ ok: true })
    } catch (e) {
      console.error('[settings] 保存失败:', (e as Error).message)
      res.status(500).json({ error: appError('INTERNAL', '保存配置失败') })
    }
  })

  return router
}

function readSettings(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('settings root must be an object')
  }
  return parsed as Record<string, unknown>
}

function settingsEnv(settings: Record<string, unknown>): Record<string, string> {
  const env = settings.env
  if (!env || typeof env !== 'object' || Array.isArray(env)) return {}
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )
}

function stringSetting(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export const router = createSettingsRouter()
