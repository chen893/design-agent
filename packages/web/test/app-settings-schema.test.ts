import { describe, expect, it } from 'vitest'
import { AppSettingsSchema, AppSettingsUpdateSchema } from '@design-agent/shared'

const validSettings = {
  model: 'sonnet',
  apiBaseUrl: 'https://api.example.com/anthropic',
  apiTokenConfigured: true,
  effortLevel: 'high',
  alwaysThinking: true,
} as const

describe('AppSettingsSchema', () => {
  it('accepts the public provider settings contract without credential bytes', () => {
    expect(AppSettingsSchema.parse(validSettings)).toEqual(validSettings)
    expect(AppSettingsSchema.parse({ ...validSettings, apiBaseUrl: '' }).apiBaseUrl).toBe('')
    expect(AppSettingsSchema.safeParse({ ...validSettings, apiToken: 'secret' }).success).toBe(false)
  })

  it.each([
    { ...validSettings, model: 'custom' },
    { ...validSettings, effortLevel: 'ultra' },
    { ...validSettings, apiBaseUrl: 'file:///private/config' },
    { ...validSettings, apiTimeoutMs: '300000' },
  ])('rejects unsupported or runtime-owned fields', (settings) => {
    expect(AppSettingsSchema.safeParse(settings).success).toBe(false)
  })

  it('requires an explicit credential action for updates', () => {
    const base = {
      model: 'sonnet',
      apiBaseUrl: '',
      effortLevel: 'high',
      alwaysThinking: true,
    } as const
    expect(AppSettingsUpdateSchema.parse({ ...base, apiToken: { action: 'keep' } }))
      .toMatchObject({ apiToken: { action: 'keep' } })
    expect(AppSettingsUpdateSchema.parse({
      ...base,
      apiToken: { action: 'replace', value: 'new-token' },
    })).toMatchObject({ apiToken: { action: 'replace', value: 'new-token' } })
    expect(AppSettingsUpdateSchema.parse({ ...base, apiToken: { action: 'clear' } }))
      .toMatchObject({ apiToken: { action: 'clear' } })
    expect(AppSettingsUpdateSchema.safeParse({ ...base, apiToken: '' }).success).toBe(false)
  })
})
