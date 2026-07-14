import { Router } from 'express'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import {
  PROJECT_SETTINGS_PATH, PROJECT_CLAUDE_DIR,
} from '@design-agent/agent-core'
import type { AppSettings } from '@design-agent/shared'

export const router = Router()

/** 默认配置（settings.json 不存在时返回） */
const DEFAULT_SETTINGS: AppSettings = {
  model: 'sonnet',
  apiBaseUrl: '',
  apiToken: '',
  effortLevel: 'high',
  alwaysThinking: true,
  apiTimeoutMs: '300000',
}

router.get('/settings', (_req, res) => {
  if (!existsSync(PROJECT_SETTINGS_PATH)) {
    return res.json(DEFAULT_SETTINGS)
  }

  try {
    const raw = JSON.parse(readFileSync(PROJECT_SETTINGS_PATH, 'utf-8')) as Record<string, unknown>
    const env = (raw.env as Record<string, string>) || {}
    const settings: AppSettings = {
      model: (raw.model as string) || 'sonnet',
      apiBaseUrl: env.ANTHROPIC_BASE_URL || '',
      apiToken: env.ANTHROPIC_AUTH_TOKEN || '',
      effortLevel: (raw.effortLevel as string) || 'high',
      alwaysThinking: raw.alwaysThinkingEnabled !== false,
      apiTimeoutMs: env.API_TIMEOUT_MS || '300000',
    }
    res.json(settings)
  } catch (e) {
    console.error('[settings] 读取失败:', (e as Error).message)
    res.status(500).json({ error: `读取配置失败: ${(e as Error).message}` })
  }
})

router.post('/settings', (req, res) => {
  const body = req.body as Partial<AppSettings>
  if (!body) return res.status(400).json({ error: '请求体为空' })

  // 先读取现有文件（保留未由 UI 暴露的字段，如 permissions、其他 env）
  let existing: Record<string, unknown> = {}
  if (existsSync(PROJECT_SETTINGS_PATH)) {
    try {
      existing = JSON.parse(readFileSync(PROJECT_SETTINGS_PATH, 'utf-8')) as Record<string, unknown>
    } catch {
      // 解析失败时按空对象处理
    }
  }

  const existingEnv = (existing.env as Record<string, string>) || {}

  // 合并：UI 暴露的字段覆盖，其余保留
  const merged: Record<string, unknown> = {
    ...existing,
    model: body.model ?? existing.model ?? 'sonnet',
    effortLevel: body.effortLevel ?? existing.effortLevel ?? 'high',
    alwaysThinkingEnabled: body.alwaysThinking ?? existing.alwaysThinkingEnabled ?? true,
    env: {
      ...existingEnv,
      ANTHROPIC_BASE_URL: body.apiBaseUrl ?? (existingEnv.ANTHROPIC_BASE_URL || ''),
      ANTHROPIC_AUTH_TOKEN: body.apiToken ?? (existingEnv.ANTHROPIC_AUTH_TOKEN || ''),
      API_TIMEOUT_MS: body.apiTimeoutMs ?? (existingEnv.API_TIMEOUT_MS || '300000'),
    },
  }

  // 确保 .claude 目录存在
  if (!existsSync(PROJECT_CLAUDE_DIR)) {
    try {
      mkdirSync(PROJECT_CLAUDE_DIR, { recursive: true })
    } catch {
      // 目录创建失败不阻塞
    }
  }

  try {
    writeFileSync(PROJECT_SETTINGS_PATH, JSON.stringify(merged, null, 2), 'utf-8')
    console.log(`[settings] 已保存到 ${PROJECT_SETTINGS_PATH}`)
    res.json({ ok: true })
  } catch (e) {
    res.status(500).json({ error: `保存配置失败: ${(e as Error).message}` })
  }
})
