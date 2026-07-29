/** 可选设计 Skill（内置版本 + 用户安装） */
export interface DesignSkillInfo {
  id: string
  /** 原始 name（frontmatter 或目录名） */
  name: string
  /** 完整 description */
  description: string
  /** 输入区 / 列表短标签，如「0.5 · 默认」 */
  label: string
  /** 一行摘要（菜单副文案） */
  summary: string
  path: string
  source: 'builtin' | 'user'
  /** 内置版本号，如 0.5；用户 skill 无 */
  version?: string
  /** 可选：选用后可预填的示例提示 */
  examplePrompt?: string
  /** 是否可作为当前会话的设计 Skill */
  selectable: boolean
}

export interface AppSettings {
  model: string
  apiBaseUrl: string
  apiToken: string
  effortLevel: string
  alwaysThinking: boolean
  apiTimeoutMs: string
}
