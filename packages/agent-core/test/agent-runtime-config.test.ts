import { describe, expect, it } from 'vitest'
import { DEFAULT_AGENT_EXECUTION_CONFIG } from '../src/agent-execution-config.js'
import { agentRuntimeConfigFromSettings } from '../src/agent-runtime-config.js'

describe('Agent runtime config', () => {
  it('keeps only approved SDK environment variables and enforces the runtime timeout', () => {
    const runtime = agentRuntimeConfigFromSettings({
      env: {
        ANTHROPIC_BASE_URL: 'https://provider.example',
        CLAUDE_CODE_MAX_RETRIES: '4',
        API_TIMEOUT_MS: '1',
        UNTRUSTED_SECRET: 'do-not-forward',
      },
    }, {
      ...DEFAULT_AGENT_EXECUTION_CONFIG,
      apiTimeoutMs: 42_000,
    })

    expect(runtime.sdkEnv).toEqual({
      ANTHROPIC_BASE_URL: 'https://provider.example',
      CLAUDE_CODE_MAX_RETRIES: '4',
      API_TIMEOUT_MS: '42000',
    })
  })

  it('applies model, effort, and thinking settings without exposing them as SDK settings', () => {
    const runtime = agentRuntimeConfigFromSettings({
      model: 'claude-opus-4-1',
      effortLevel: 'medium',
      alwaysThinkingEnabled: false,
    }, DEFAULT_AGENT_EXECUTION_CONFIG)

    expect(runtime).toMatchObject({
      sdkSettings: {
        permissions: { defaultMode: 'default' },
        model: 'sonnet',
      },
      model: 'claude-opus-4-1',
      effort: 'medium',
      thinking: { type: 'disabled' },
    })
    expect(runtime.sdkSettings).not.toHaveProperty('env')
  })

  it('uses stable defaults for malformed settings', () => {
    const runtime = agentRuntimeConfigFromSettings({
      env: ['not', 'an', 'object'],
      model: 7,
      effortLevel: null,
    }, DEFAULT_AGENT_EXECUTION_CONFIG)

    expect(runtime).toMatchObject({
      sdkEnv: { API_TIMEOUT_MS: String(DEFAULT_AGENT_EXECUTION_CONFIG.apiTimeoutMs) },
      model: 'sonnet',
      effort: 'high',
      thinking: { type: 'adaptive' },
    })
  })
})
