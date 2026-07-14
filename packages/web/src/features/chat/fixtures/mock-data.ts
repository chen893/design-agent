import type { ChatSession, DesignLibrary, Message, Part } from '../../../types'

/** ?demo fixture — Message + Part shape (no PlanItem) */
export function getMockData(): {
  sessions: ChatSession[]
  messages: Message[]
  libraries: DesignLibrary[]
  canvasPages?: never
  previewHtml: string
} {
  const sessionId = 'demo-session'
  const now = Date.now()

  const sessions: ChatSession[] = [
    {
      id: sessionId,
      title: '演示：品牌落地页',
      status: 'completed',
      mode: 'design',
      createdAt: now - 3600_000,
      updatedAt: now - 60_000,
      workspacePath: '/demo/workspace',
      designLibrary: 'dl_builtin_apple',
      endedReason: 'success',
      endedAt: now - 60_000,
      claudeSessionId: 'demo-claude-session',
    },
  ]

  const parts: Part[] = [
    {
      id: 'p-reason-1',
      type: 'reasoning',
      text: '先确认品牌气质与首屏信息层级，再落到页面结构。',
      parentToolUseId: null,
    },
    {
      id: 'p-tool-read',
      type: 'tool',
      toolUseId: 'tu-read-1',
      name: 'Read',
      parentToolUseId: null,
      state: {
        status: 'completed',
        input: { file_path: 'skills/solo-design/SKILL.md' },
        output: '…skill content…',
      },
    },
    {
      id: 'p-text-1',
      type: 'text',
      text: '已生成首屏与产品区结构，可在右侧画布预览。',
      parentToolUseId: null,
    },
  ]

  const messages: Message[] = [
    {
      id: 'msg-user-1',
      sessionId,
      role: 'user',
      text: '帮我做一版极简品牌落地页',
      createdAt: now - 3500_000,
    },
    {
      id: 'msg-asst-1',
      sessionId,
      role: 'assistant',
      parts,
      outcome: 'ok',
      summary: '已生成首屏与产品区结构，可在右侧画布预览。',
      createdAt: now - 3400_000,
      completedAt: now - 60_000,
    },
  ]

  const libraries: DesignLibrary[] = [
    {
      id: 'dl_builtin_apple',
      name: 'Apple',
      description: '演示库',
      prefix: 'apple',
    },
  ]

  const previewHtml = `<!DOCTYPE html><html><head><title>Demo</title></head><body><main><h1>Demo Landing</h1><p>演示画布</p></main></body></html>`

  return { sessions, messages, libraries, previewHtml }
}
