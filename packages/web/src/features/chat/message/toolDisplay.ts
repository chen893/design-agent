import { TOOL_LABELS } from './constants'

export function basename(filePath: string | undefined): string | undefined {
  if (!filePath) return undefined
  const segments = filePath.replace(/\\/g, '/').split('/')
  return segments[segments.length - 1] || undefined
}

/** 时间线展示用短路径：去掉本机绝对前缀 */
export function shortDisplayPath(filePath: string | undefined): string | undefined {
  if (!filePath) return undefined
  const normalized = filePath.replace(/\\/g, '/')
  const markers = ['/.data/sessions/', '/workspace/', '/skills/', '/assets/design-libraries/', '/packages/']
  for (const m of markers) {
    const idx = normalized.lastIndexOf(m)
    if (idx >= 0) return normalized.slice(idx + 1)
  }
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length > 2) return parts.slice(-2).join('/')
  return normalized
}

export function dirname(filePath: string | undefined): string | undefined {
  if (!filePath) return undefined
  const short = shortDisplayPath(filePath) || filePath.replace(/\\/g, '/')
  const idx = short.lastIndexOf('/')
  if (idx <= 0) return undefined
  return short.slice(0, idx)
}

export interface ToolDisplay {
  title: string
  subtitle?: string
  subtitleFull?: string
  args?: string[]
  filePath?: string
}

export function getToolDisplay(toolName: string, input: Record<string, unknown>): ToolDisplay {
  const filePath = (input.file_path || input.filePath) as string | undefined
  const path = input.path as string | undefined
  const command = (input.command || input.cmd) as string | undefined
  const pattern = input.pattern as string | undefined
  const include = input.include as string | undefined
  const description = input.description as string | undefined
  const offset = input.offset as number | undefined
  const limit = input.limit as number | undefined

  switch (toolName) {
    case 'Read': {
      const args: string[] = []
      if (offset !== undefined) args.push(`offset=${offset}`)
      if (limit !== undefined) args.push(`limit=${limit}`)
      const name = basename(filePath)
      return {
        title: '读取',
        subtitle: name,
        subtitleFull: shortDisplayPath(filePath) || filePath || name,
        args: args.length ? args : undefined,
        filePath,
      }
    }
    case 'Write':
      return {
        title: '写入',
        subtitle: basename(filePath),
        subtitleFull: shortDisplayPath(filePath) || filePath,
        filePath,
      }
    case 'Edit':
      return {
        title: '编辑',
        subtitle: basename(filePath),
        subtitleFull: shortDisplayPath(filePath) || filePath,
        filePath,
      }
    case 'LS':
      return {
        title: '目录',
        subtitle: path ? basename(path) || path : undefined,
        subtitleFull: shortDisplayPath(path) || path,
      }
    case 'Glob':
      return {
        title: '搜索文件',
        subtitle: path ? basename(path) : undefined,
        subtitleFull: shortDisplayPath(path) || path,
        args: pattern ? [`pattern=${pattern}`] : undefined,
      }
    case 'Grep': {
      const args: string[] = []
      if (pattern) args.push(`pattern=${pattern}`)
      if (include) args.push(`include=${include}`)
      return {
        title: '搜索内容',
        subtitle: path ? basename(path) : undefined,
        subtitleFull: shortDisplayPath(path) || path,
        args: args.length ? args : undefined,
      }
    }
    case 'RunCommand':
    case 'Bash': {
      const cmd = (command || '').replace(/\/Users\/[^\s]+/g, (p) => {
        const short = shortDisplayPath(p)
        return short || p.split('/').slice(-2).join('/')
      })
      return { title: '命令', subtitle: cmd || undefined, subtitleFull: cmd || undefined }
    }
    case 'Skill':
      return { title: (input.name as string) || '技能' }
    case 'AskUserQuestion':
      return { title: '提问' }
    case 'GenerateImage': {
      const prompt = (input.prompt as string) || ''
      const sub = prompt.length > 60 ? `${prompt.slice(0, 57)}…` : prompt
      return { title: '生成图片', subtitle: sub || undefined, subtitleFull: prompt || undefined }
    }
    default:
      return { title: TOOL_LABELS[toolName] || toolName, subtitle: description, subtitleFull: description }
  }
}
