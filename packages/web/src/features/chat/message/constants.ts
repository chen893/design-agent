/** 工具中文标签 */
export const TOOL_LABELS: Record<string, string> = {
  Read: '读取',
  Write: '写入',
  Edit: '编辑',
  LS: '目录',
  Glob: '搜索文件',
  Grep: '搜索内容',
  RunCommand: '命令',
  Bash: '命令',
  TodoWrite: '任务',
  AskUserQuestion: '提问',
  GenerateImage: '生成图片',
  Skill: '技能',
  Task: '子任务',
  Agent: '子任务',
  TaskCreate: '创建任务',
  TaskUpdate: '更新任务',
  no_need_execute: '子任务',
}

/** 轻量工具：单行内联渲染 */
export const LIGHT_TOOLS = new Set([
  'Read', 'Glob', 'Grep', 'LS', 'Skill', 'AskUserQuestion',
])

/** 任务清单工具：从时间线隐藏，改由 TaskProgress 展示 */
export const TASK_LIST_TOOLS = new Set([
  'TaskCreate', 'TaskUpdate', 'TaskGet', 'TaskList', 'TodoWrite',
])

/** 上下文工具：连续出现时合并为「收集上下文」 */
export const CONTEXT_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS'])

/** 子 Agent 派发工具：留在 content 区，不进过程折叠 */
export const AGENT_TOOLS = new Set(['Agent', 'Task'])

export type ToolFamily = 'context' | 'write' | 'edit' | 'bash' | 'other'

export function toolFamily(name: string): ToolFamily {
  if (CONTEXT_TOOLS.has(name)) return 'context'
  if (name === 'Write') return 'write'
  if (name === 'Edit') return 'edit'
  if (name === 'Bash' || name === 'RunCommand') return 'bash'
  return 'other'
}
