import type { CanvasPage, ChatSession, DesignLibrary, Message, Part } from '../../../types'

/** ?demo fixture — 覆盖思考折叠、上下文工具组、正文结论 */
export function getMockData(): {
  sessions: ChatSession[]
  messages: Message[]
  libraries: DesignLibrary[]
  canvasPages: CanvasPage[]
} {
  const sessionId = 'demo-session'
  const now = Date.now()
  const startedAt = now - 48_000
  const completedAt = now - 30_000

  const sessions: ChatSession[] = [
    {
      id: sessionId,
      title: '演示：品牌落地页',
      status: 'completed',
      mode: 'design',
      createdAt: now - 3600_000,
      updatedAt: completedAt,
      workspacePath: '/demo/workspace',
      designLibrary: 'dl_builtin_apple',
      endedReason: 'success',
      endedAt: completedAt,
      claudeSessionId: 'demo-claude-session',
    },
  ]

  const parts: Part[] = [
    {
      id: 'p-reason-1',
      type: 'reasoning',
      text: '用户要极简品牌落地页。先确认气质：克制、留白、强品牌名；再落到首屏信息层级与产品区结构。',
      parentToolUseId: null,
    },
    {
      id: 'p-reason-2',
      type: 'reasoning',
      text: '读取 skill 规范，确认 .design + pages 交付方式，再写页面。',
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
        input: { file_path: 'skills/claude-design/SKILL.md' },
        output: '…skill content…',
      },
    },
    {
      id: 'p-tool-glob',
      type: 'tool',
      toolUseId: 'tu-glob-1',
      name: 'Glob',
      parentToolUseId: null,
      state: {
        status: 'completed',
        input: { pattern: 'pages/*.html', path: 'workspace' },
        output: 'pages/home.html',
      },
    },
    {
      id: 'p-tool-write',
      type: 'tool',
      toolUseId: 'tu-write-1',
      name: 'Write',
      parentToolUseId: null,
      state: {
        status: 'completed',
        input: {
          file_path: 'workspace/pages/home.html',
          content: '<!DOCTYPE html><html><body><h1>Brand</h1></body></html>',
        },
        output: 'File written',
      },
    },
    {
      id: 'p-text-1',
      type: 'text',
      text: '已生成首屏与产品区结构，可在右侧画布预览。展开上方「已完成」可回看思考与工具轨迹。',
      parentToolUseId: null,
    },
  ]

  const messages: Message[] = [
    {
      id: 'msg-user-1',
      sessionId,
      role: 'user',
      text: '帮我做一版极简品牌落地页',
      createdAt: startedAt - 5_000,
    },
    {
      id: 'msg-asst-1',
      sessionId,
      role: 'assistant',
      parts,
      outcome: 'ok',
      summary: '已生成首屏与产品区结构，可在右侧画布预览。',
      createdAt: startedAt,
      completedAt,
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

  return {
    sessions,
    messages,
    libraries,
    canvasPages: [{
      pageId: 'demo-preview',
      title: '商品详情预览',
      status: 'done',
      html: previewHtml,
      path: 'demo/index.html',
      timestamp: now,
    }],
  }
}
