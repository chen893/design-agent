import type { Settings } from '@anthropic-ai/claude-agent-sdk'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentExecutionConfig } from './agent-execution-config.js'
import { PROJECT_CLAUDE_DIR } from './paths.js'

const ALLOWED_ENV_KEYS = [
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_REASONING_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_NAME',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'CLAUDE_ENABLE_STREAM_WATCHDOG',
  'CLAUDE_STREAM_IDLE_TIMEOUT_MS',
  'CLAUDE_CODE_MAX_RETRIES',
  'CLAUDE_CODE_RETRY_WATCHDOG',
  'CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS',
] as const

export interface AgentRuntimeConfig {
  sdkSettings: Settings
  sdkEnv: Record<string, string>
  model: string
  effort: string
  thinking: { type: 'adaptive' } | { type: 'disabled' }
}

export function loadAgentRuntimeConfig(
  executionConfig: AgentExecutionConfig,
): AgentRuntimeConfig {
  const projectSettingsPath = join(PROJECT_CLAUDE_DIR, 'settings.json')
  const userSettingsPath = join(homedir(), '.claude', 'settings.json')
  const settingsPath = existsSync(projectSettingsPath) ? projectSettingsPath : userSettingsPath
  console.log(`[agent] reading settings from: ${settingsPath}`)

  let rawSettings: Record<string, unknown> = {}
  if (existsSync(settingsPath)) {
    try {
      rawSettings = JSON.parse(readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>
    } catch (error) {
      console.warn(`[agent] failed to read ${settingsPath}:`, (error as Error).message)
    }
  }
  return agentRuntimeConfigFromSettings(rawSettings, executionConfig)
}

export function agentRuntimeConfigFromSettings(
  rawSettings: Record<string, unknown>,
  executionConfig: AgentExecutionConfig,
): AgentRuntimeConfig {
  const sdkEnv = allowedRuntimeEnvironment(rawSettings.env)
  sdkEnv.API_TIMEOUT_MS = String(executionConfig.apiTimeoutMs)

  return {
    sdkSettings: {
      permissions: { defaultMode: 'default' },
      model: 'sonnet',
    },
    sdkEnv,
    model: typeof rawSettings.model === 'string' ? rawSettings.model : 'sonnet',
    effort: typeof rawSettings.effortLevel === 'string' ? rawSettings.effortLevel : 'high',
    thinking: rawSettings.alwaysThinkingEnabled === false
      ? { type: 'disabled' }
      : { type: 'adaptive' },
  }
}

function allowedRuntimeEnvironment(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const source = value as Record<string, unknown>
  const allowed: Record<string, string> = {}
  for (const key of ALLOWED_ENV_KEYS) {
    if (typeof source[key] === 'string' && source[key]) allowed[key] = source[key]
  }
  return allowed
}
