import type { AppSettings } from '@design-agent/shared'
import { describe, expect, it } from 'vitest'
import { buildSettingsUpdate } from '../src/features/settings/settings-update.js'

const settings: AppSettings = {
  model: 'sonnet',
  apiBaseUrl: 'https://api.example.com',
  apiTokenConfigured: true,
  effortLevel: 'high',
  alwaysThinking: true,
}

describe('settings update', () => {
  it('keeps the configured token when the replacement is blank', () => {
    expect(buildSettingsUpdate({ settings, apiToken: '  ', clearApiToken: false })).toEqual({
      model: 'sonnet',
      apiBaseUrl: 'https://api.example.com',
      effortLevel: 'high',
      alwaysThinking: true,
      apiToken: { action: 'keep' },
    })
  })

  it('trims and replaces the token when a new value is provided', () => {
    expect(buildSettingsUpdate({ settings, apiToken: '  new-token  ', clearApiToken: false }).apiToken)
      .toEqual({ action: 'replace', value: 'new-token' })
  })

  it('gives an explicit clear action precedence over replacement text', () => {
    expect(buildSettingsUpdate({ settings, apiToken: 'new-token', clearApiToken: true }).apiToken)
      .toEqual({ action: 'clear' })
  })
})
