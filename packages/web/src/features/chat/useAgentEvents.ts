import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { api } from '../../shared/api/client'
import type {
  AskUserQuestionItem,
  CanvasPage,
  DesignDeviceType,
  Message,
  Part,
  SSEEvent,
  AssistantMessage,
} from '../../types'
import { isHtmlContentReady } from '@design-agent/shared'
import { parseDesignDeviceType } from '../../device'

function upsertMessage(list: Message[], message: Message): Message[] {
  const idx = list.findIndex((m) => m.id === message.id)
  if (idx < 0) return [...list, message]
  const next = [...list]
  const prev = next[idx]!
  // SSE 晚连时 transcript hydrate 可能先带 parts；空占位 upsert 不要抹掉
  if (
    message.role === 'assistant'
    && prev.role === 'assistant'
    && message.parts.length === 0
    && prev.parts.length > 0
  ) {
    next[idx] = { ...message, parts: prev.parts }
  } else {
    next[idx] = message
  }
  return next
}

function ensureAssistant(
  list: Message[],
  messageId: string,
  sessionId: string | undefined,
): Message[] {
  if (list.some((m) => m.id === messageId)) return list
  const stub: AssistantMessage = {
    id: messageId,
    sessionId: sessionId || '',
    role: 'assistant',
    parts: [],
    createdAt: Date.now(),
  }
  return [...list, stub]
}

function upsertPart(
  list: Message[],
  messageId: string,
  part: Part,
  sessionId: string | undefined,
): Message[] {
  const withMsg = ensureAssistant(list, messageId, sessionId)
  return withMsg.map((m) => {
    if (m.id !== messageId || m.role !== 'assistant') return m
    const parts = [...m.parts]
    const idx = parts.findIndex((p) => p.id === part.id)
    if (idx >= 0) {
      const prev = parts[idx]
      // Live tool_result may arrive with empty input; keep prior filenames/commands.
      if (
        part.type === 'tool'
        && prev?.type === 'tool'
        && !hasMeaningfulToolInput(part.state.input)
        && hasMeaningfulToolInput(prev.state.input)
      ) {
        parts[idx] = {
          ...part,
          state: { ...part.state, input: prev.state.input },
        } as typeof part
      } else {
        parts[idx] = part
      }
    } else {
      parts.push(part)
    }
    return { ...m, parts }
  })
}

function hasMeaningfulToolInput(input: Record<string, unknown> | undefined): boolean {
  if (!input) return false
  return Object.keys(input).some((k) => k !== '_partial')
}

function applyPartDelta(
  list: Message[],
  messageId: string,
  partId: string,
  field: 'text' | 'reasoning' | 'input',
  delta: string,
  sessionId: string | undefined,
): Message[] {
  let withMsg = ensureAssistant(list, messageId, sessionId)
  const target = withMsg.find((m) => m.id === messageId && m.role === 'assistant')
  if (target && target.role === 'assistant' && !target.parts.some((p) => p.id === partId)) {
    // delta 早于 upsert：先建空 part，再累加
    const seed: Part =
      field === 'reasoning'
        ? { id: partId, type: 'reasoning', text: '' }
        : field === 'text'
          ? { id: partId, type: 'text', text: '' }
          : {
              id: partId,
              type: 'tool',
              toolUseId: partId,
              name: 'unknown',
              state: { status: 'pending', input: {} },
            }
    withMsg = upsertPart(withMsg, messageId, seed, sessionId)
  }
  return withMsg.map((m) => {
    if (m.id !== messageId || m.role !== 'assistant') return m
    const parts = m.parts.map((p) => {
      if (p.id !== partId) return p
      if (field === 'text' && p.type === 'text') {
        return { ...p, text: p.text + delta }
      }
      if (field === 'reasoning' && p.type === 'reasoning') {
        return { ...p, text: p.text + delta }
      }
      if (field === 'input' && p.type === 'tool') {
        // Accumulate partial JSON in a side channel on running/pending input._partial
        const input = { ...p.state.input, _partial: String(p.state.input._partial || '') + delta }
        return { ...p, state: { ...p.state, input } as typeof p.state }
      }
      return p
    })
    return { ...m, parts }
  })
}

/** 合并 transcript 与 live：同 id 取 parts 更多的一侧，避免晚到的空/短快照抹掉流式内容 */
export function mergeMessages(local: Message[], remote: Message[]): Message[] {
  const byId = new Map<string, Message>()
  for (const m of local) byId.set(m.id, m)
  for (const m of remote) {
    const prev = byId.get(m.id)
    if (!prev) {
      byId.set(m.id, m)
      continue
    }
    if (m.role === 'assistant' && prev.role === 'assistant') {
      byId.set(m.id, m.parts.length >= prev.parts.length ? m : prev)
    } else {
      byId.set(m.id, m)
    }
  }
  const order = [...remote.map((m) => m.id), ...local.map((m) => m.id)]
  const seen = new Set<string>()
  const out: Message[] = []
  for (const id of order) {
    if (seen.has(id)) continue
    seen.add(id)
    const msg = byId.get(id)
    if (msg) out.push(msg)
  }
  return out
}

/**
 * Agent 事件流与画布状态管理。消息由 setMessages 单源维护（含 live upsert/delta）。
 */
export function useAgentEvents(opts: {
  isDemo: boolean
  currentSessionId: string | undefined
  showToast: (type: 'error' | 'success' | 'info', message: string, detail?: string) => void
  onSessionRefresh: () => void
  onAgentFinish?: (outcome?: 'ok' | 'aborted' | 'error') => void
  setMessages: Dispatch<SetStateAction<Message[]>>
}) {
  const { isDemo, currentSessionId, showToast, onSessionRefresh, onAgentFinish, setMessages } = opts

  const [pendingQuestion, setPendingQuestion] = useState<{ messageId: string; questions: AskUserQuestionItem[] } | null>(null)
  const [canvasPages, setCanvasPages] = useState<CanvasPage[]>([])
  const [previewHtml, setPreviewHtml] = useState<string>('')
  const [restoringCanvas, setRestoringCanvas] = useState<boolean>(false)

  useEffect(() => {
    if (!currentSessionId) return
    if (isDemo) return
    setPendingQuestion(null)
    setPreviewHtml('')
    setCanvasPages([])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSessionId])

  const readWorkspaceDeviceType = useCallback(async (sessionId: string): Promise<DesignDeviceType | undefined> => {
    try {
      const files = await api.getWorkspaceFiles(sessionId, '/workspace')
      const designPath = files.find(f => f.endsWith('.design'))
      if (!designPath) return undefined
      const raw = await api.readFile(sessionId, designPath)
      const json = JSON.parse(raw) as { config?: { deviceType?: string } }
      return parseDesignDeviceType(json.config?.deviceType)
    } catch {
      return undefined
    }
  }, [])

  const restoreCanvasFromWorkspace = useCallback(async (
    sessionId: string,
    opts?: { incompleteStatus?: 'generating' | 'error' },
  ) => {
    const incompleteStatus = opts?.incompleteStatus ?? 'generating'
    setRestoringCanvas(true)
    try {
      const files = await api.getWorkspaceFiles(sessionId, '/workspace')
      const htmlFiles = files.filter(f => f.endsWith('.html')).sort()
      if (htmlFiles.length === 0) return
      const deviceType = await readWorkspaceDeviceType(sessionId)
      const results = await Promise.all(
        htmlFiles.map(async f => {
          try {
            const content = await api.readFile(sessionId, f)
            return { file: f, content }
          } catch {
            return null
          }
        }),
      )
      const pages: CanvasPage[] = []
      let firstHtml = ''
      for (const r of results) {
        if (!r) continue
        pages.push(toCanvasPage(r.file, r.content, deviceType, incompleteStatus))
        if (!firstHtml) firstHtml = r.content
      }
      if (pages.length > 0) {
        setCanvasPages(pages)
        setPreviewHtml(firstHtml)
      }
    } catch {
      // ignore
    } finally {
      setRestoringCanvas(false)
    }
  }, [readWorkspaceDeviceType])

  const markGeneratingPagesAsError = useCallback((error?: string) => {
    setCanvasPages(prev => prev.map(p => p.status === 'generating' ? { ...p, status: 'error' as const, error } : p))
  }, [])

  function handleSSEEvent(event: SSEEvent) {
    switch (event.type) {
      case 'message.upsert':
        setMessages((prev) => upsertMessage(prev, event.data.message))
        break
      case 'part.upsert':
        setMessages((prev) =>
          upsertPart(prev, event.data.messageId, event.data.part, currentSessionId),
        )
        break
      case 'part.delta':
        setMessages((prev) =>
          applyPartDelta(
            prev,
            event.data.messageId,
            event.data.partId,
            event.data.field,
            event.data.delta,
            currentSessionId,
          ),
        )
        break
      case 'ask_user_question':
        setPendingQuestion({
          messageId: 'streaming',
          questions: event.data.questions,
        })
        break
      case 'canvas.page_generating':
        handlePageGenerating(event.data)
        break
      case 'canvas.page_generated':
        handlePageGenerated(event.data)
        break
      case 'turn.finish': {
        const finishData = event.data
        const outcome = finishData.outcome ?? 'ok'
        if (finishData.messageId) {
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== finishData.messageId || m.role !== 'assistant') return m
              const next: AssistantMessage = {
                ...m,
                outcome,
                summary: finishData.summary ?? m.summary,
                completedAt: Date.now(),
              }
              return next
            }),
          )
        }
        onSessionRefresh()
        setPendingQuestion(null)
        if (outcome !== 'ok') {
          markGeneratingPagesAsError(
            outcome === 'aborted' ? '已停止' : (finishData.summary || '生成未完成'),
          )
        }
        if (currentSessionId) {
          void restoreCanvasFromWorkspace(currentSessionId, {
            incompleteStatus: outcome === 'ok' ? 'generating' : 'error',
          })
        }
        onAgentFinish?.(outcome)
        if (outcome === 'ok') {
          showToast('success', 'Agent 执行完成')
        }
        break
      }
      case 'session_status':
        onSessionRefresh()
        break
      case 'error':
        handleError(event.data)
        break
      case 'heartbeat':
        break
    }
  }

  function handlePageGenerating(data: {
    pageId: string
    title: string
    description?: string
    path?: string
    deviceType?: DesignDeviceType
  }) {
    setCanvasPages(prev => {
      const existing = prev.find(p => p.pageId === data.pageId || (data.path && p.path === data.path))
      if (existing) {
        return prev.map(p => p.pageId === existing.pageId
          ? { ...p, deviceType: data.deviceType ?? p.deviceType, title: data.title || p.title, path: data.path || p.path }
          : p)
      }
      return [...prev, {
        pageId: data.pageId,
        title: data.title,
        description: data.description,
        path: data.path,
        deviceType: data.deviceType,
        status: 'generating' as const,
        timestamp: Date.now(),
      }]
    })
  }

  function handlePageGenerated(data: {
    pageId: string
    path: string
    html: string
    title: string
    deviceType?: DesignDeviceType
  }) {
    setCanvasPages(prev => upsertGeneratedPage(prev, data))
    setPreviewHtml(prev => prev || data.html)
  }

  function handleError(errData: {
    error: { code?: string; message?: string; detail?: string }
    toolUseId?: string
  }) {
    const errMsg = errData?.error?.message || '未知错误'
    console.error('Agent error:', JSON.stringify(errData))
    if (
      errData?.error?.code === 'AGENT_STOPPED'
      || /signal is aborted|AbortError|aborted without reason|已停止/i.test(errMsg)
    ) {
      onSessionRefresh()
      setPendingQuestion(null)
      return
    }
    const isToolError = Boolean(errData.toolUseId)
    const detail = [
      `时间: ${new Date().toISOString()}`,
      errData?.error?.detail ? `详情: ${errData.error.detail}` : '',
      `原始: ${JSON.stringify(errData).slice(0, 500)}`,
    ].filter(Boolean).join('\n')
    if (isToolError) {
      showToast('error', errMsg.slice(0, 100), detail)
      markGeneratingPagesAsError(errMsg)
    } else {
      showToast('error', `Agent 错误: ${errMsg.slice(0, 100)}`, detail)
      onSessionRefresh()
      setPendingQuestion(null)
      markGeneratingPagesAsError(errMsg)
    }
  }

  return {
    isDemo,
    pendingQuestion,
    setPendingQuestion,
    canvasPages,
    setCanvasPages,
    previewHtml,
    setPreviewHtml,
    handleSSEEvent,
    restoreCanvasFromWorkspace,
    restoringCanvas,
  }
}

function toCanvasPage(
  filePath: string,
  content: string,
  deviceType?: DesignDeviceType,
  incompleteStatus: 'generating' | 'error' = 'generating',
): CanvasPage {
  const pageId = filePath.replace('/workspace/', '').replace(/\.html$/, '')
  const titleMatch = content.match(/<title>(.*?)<\/title>/)
  const ready = isHtmlContentReady(content)
  return {
    pageId,
    title: titleMatch?.[1] || pageId,
    status: ready ? 'done' as const : incompleteStatus,
    html: content,
    path: filePath.replace('/workspace/', ''),
    deviceType,
    timestamp: Date.now(),
    error: ready || incompleteStatus !== 'error'
      ? undefined
      : '页面内容为空（生成可能未完成）',
  }
}

function upsertGeneratedPage(
  prev: CanvasPage[],
  data: { pageId: string; path: string; html: string; title: string; deviceType?: DesignDeviceType },
): CanvasPage[] {
  const ready = isHtmlContentReady(data.html)
  const status = ready ? 'done' as const : 'generating' as const
  const byId = prev.find(p => p.pageId === data.pageId)
  const byPath = data.path
    ? prev.find(p => p.path === data.path || p.description === data.path)
    : undefined
  const existing = byId || byPath
  if (existing) {
    return prev.map(p => p.pageId === existing.pageId ? {
      ...p,
      status,
      html: data.html,
      path: data.path,
      title: data.title || p.title,
      deviceType: data.deviceType ?? p.deviceType,
      error: undefined,
    } : p)
  }
  const lastGenerating = [...prev].reverse().find(p => p.status === 'generating')
  if (lastGenerating) {
    return prev.map(p => p.pageId === lastGenerating.pageId ? {
      ...p,
      status,
      html: data.html,
      path: data.path,
      title: data.title || p.title,
      deviceType: data.deviceType ?? p.deviceType,
      error: undefined,
    } : p)
  }
  return [...prev, {
    pageId: data.pageId,
    title: data.title,
    status,
    html: data.html,
    path: data.path,
    deviceType: data.deviceType,
    timestamp: Date.now(),
  }]
}
