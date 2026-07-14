export interface MarketSkill {
  id: string
  name: string
  description: string
  author?: string
  category?: string
  tags?: string[]
  installed: boolean
}

export interface InstalledSkill {
  id: string
  name: string
  description: string
  path: string
}

export interface AppSettings {
  model: string
  apiBaseUrl: string
  apiToken: string
  effortLevel: string
  alwaysThinking: boolean
  apiTimeoutMs: string
}
