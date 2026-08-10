import type { AppSettings, AppSettingsUpdate } from '@design-agent/shared'

type SettingsDraft = {
  settings: AppSettings
  apiToken: string
  clearApiToken: boolean
}

export function buildSettingsUpdate({
  settings,
  apiToken,
  clearApiToken,
}: SettingsDraft): AppSettingsUpdate {
  const replacement = apiToken.trim()

  return {
    model: settings.model,
    apiBaseUrl: settings.apiBaseUrl,
    effortLevel: settings.effortLevel,
    alwaysThinking: settings.alwaysThinking,
    apiToken: clearApiToken
      ? { action: 'clear' }
      : replacement
        ? { action: 'replace', value: replacement }
        : { action: 'keep' },
  }
}
