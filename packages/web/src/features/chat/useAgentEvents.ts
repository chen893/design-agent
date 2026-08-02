import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { api } from '../../shared/api/client'
import type {
  AskUserQuestionItem,
  CanvasPage,
  DesignDeviceType,
  Message,
  Part,
  SSEEvent,
  AssistantMessage,
  ToolErrorBody,
} from '../../types'
import { isHtmlContentReady, mergeToolErrorState } from '@design-agent/shared'
import { parseDesignDeviceType } from '../../device'
import { errorToastMessage } from '../../shared/lib/errors'

function isTempMessageId(id: string): boolean {
  return id.startsWith('temp-')
}

function upsertMessage(list: Message[], message: Message): Message[] {
  let base = list
  // SSE 真实 user 到达时去掉乐观 temp 气泡，避免同文案双条
  if (message.role === 'user') {
    base = list.filter(
      (m) => !(m.role === 'user' && isTempMessageId(m.id) && m.text === message.text),
    )
  }
  const idx = base.findIndex((m) => m.id === message.id)
  let next: Message[]
  if (idx < 0) {
    next = [...base, message]
  } else {
    next = [...base]
    const prev = next[idx]!
    // SSE 晚连时 transcript hydrate 可能先带 parts；空占位 upsert 不要抹掉
    if (
      message.role === 'assistant'
      && prev.role === 'assistant'
      && message.parts.length === 0
      && prev.parts.length > 0
    ) {
      next[idx] = { ...message, parts: prev.parts }
    } else if (message.role === 'user' && prev.role === 'user') {
      // 保留更「未完成」的 delivery（queued），避免空缺字段冲掉排队态
      const delivery = message.delivery ?? prev.delivery
      next[idx] = { ...message, ...(delivery ? { delivery } : {}) }
    } else {
      next[idx] = message
    }
  }
  if (message.role === 'assistant') {
    next = dropPoorerOverlappingAssistants(next, message.id)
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

function dropPoorerOverlappingAssistants(list: Message[], keepId: string): Message[] {
  const keep = list.find((m): m is AssistantMessage => m.id === keepId && m.role === 'assistant')
  if (!keep || keep.parts.length === 0) return list
  // keepId 是当前 SSE 目标：重叠的另一条（常为 Claude transcript UUID）一律丢掉，
  // 不能因对方 parts 更多而保留，否则会与后续 part.* 分叉成双时间线。
  return list.filter((m) => {
    if (m.role !== 'assistant' || m.id === keepId) return true
    return !assistantsOverlap(keep, m)
  })
}

function upsertPart(
  list: Message[],
  messageId: string,
  part: Part,
  sessionId: string | undefined,
): Message[] {
  const withMsg = ensureAssistant(list, messageId, sessionId)
  const updated = withMsg.map((m) => {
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
      } else if (
        part.type === 'reasoning'
        && prev?.type === 'reasoning'
      ) {
        // 保留更早的 startedAt；endedAt 以新值为准（finalize）
        parts[idx] = {
          ...part,
          startedAt: part.startedAt ?? prev.startedAt,
          endedAt: part.endedAt ?? prev.endedAt,
        }
      } else {
        parts[idx] = part
      }
    } else {
      parts.push(part)
    }
    return { ...m, parts }
  })
  return dropPoorerOverlappingAssistants(updated, messageId)
}

function hasMeaningfulToolInput(input: Record<string, unknown> | undefined): boolean {
  if (!input) return false
  return Object.keys(input).some((k) => k !== '_partial')
}

function applyToolError(list: Message[], toolUseId: string, error: ToolErrorBody): Message[] {
  return list.map((message) => {
    if (message.role !== 'assistant') return message
    let changed = false
    const parts = message.parts.map((part) => {
      if (part.type !== 'tool' || part.toolUseId !== toolUseId) return part
      changed = true
      return {
        ...part,
        state: mergeToolErrorState(part.state, error),
      }
    })
    return changed ? { ...message, parts } : message
  })
}

function applyPartDelta(
  list: Message[],
  messageId: string,
  partId: string,
  field: 'text' | 'reasoning',
  delta: string,
  sessionId: string | undefined,
): Message[] {
  let withMsg = ensureAssistant(list, messageId, sessionId)
  const target = withMsg.find((m) => m.id === messageId && m.role === 'assistant')
  if (target && target.role === 'assistant' && !target.parts.some((p) => p.id === partId)) {
    // 无 preceding upsert 时：text/reasoning 也允许先建空 part（与后端 ensureStreamPart 对齐）
    if (field === 'text') {
      const seed: Part = { id: partId, type: 'text', text: '', parentToolUseId: null }
      withMsg = upsertPart(withMsg, messageId, seed, sessionId)
    } else if (field === 'reasoning') {
      const seed: Part = {
        id: partId,
        type: 'reasoning',
        text: '',
        parentToolUseId: null,
        startedAt: Date.now(),
      }
      withMsg = upsertPart(withMsg, messageId, seed, sessionId)
    } else {
      return withMsg
    }
  }
  return withMsg.map((m) => {
    if (m.id !== messageId || m.role !== 'assistant') return m
    const parts = m.parts.map((p) => {
      if (p.id !== partId) return p
      if (field === 'text' && p.type === 'text') {
        return { ...p, text: p.text + delta }
      }
      if (field === 'reasoning' && p.type === 'reasoning') {
        return {
          ...p,
          text: p.text + delta,
          // 首个 delta 时补 startedAt，避免整块下发前没有计时锚点
          startedAt: p.startedAt ?? Date.now(),
        }
      }
      return p
    })
    return { ...m, parts }
  })
}

/** 按 messageId+partId+field 合并 text/reasoning delta，每帧 flush 一次，减轻高频 setState */
function createPartDeltaBuffer(
  apply: (
    messageId: string,
    partId: string,
    field: 'text' | 'reasoning',
    delta: string,
  ) => void,
) {
  const pending = new Map<string, { messageId: string; partId: string; field: 'text' | 'reasoning'; delta: string }>()
  let raf: number | null = null

  const keyOf = (messageId: string, partId: string, field: string) =>
    `${messageId}\0${partId}\0${field}`

  const flush = () => {
    raf = null
    if (pending.size === 0) return
    const batch = [...pending.values()]
    pending.clear()
    for (const item of batch) {
      apply(item.messageId, item.partId, item.field, item.delta)
    }
  }

  const schedule = () => {
    if (raf != null) return
    raf = requestAnimationFrame(flush)
  }

  return {
    push(messageId: string, partId: string, field: 'text' | 'reasoning', delta: string) {
      const key = keyOf(messageId, partId, field)
      const prev = pending.get(key)
      if (prev) {
        prev.delta += delta
      } else {
        pending.set(key, { messageId, partId, field, delta })
      }
      schedule()
    },
    flushNow() {
      if (raf != null) {
        cancelAnimationFrame(raf)
        raf = null
      }
      flush()
    },
    dispose() {
      if (raf != null) {
        cancelAnimationFrame(raf)
        raf = null
      }
      pending.clear()
    },
  }
}

/** 内容质量分：优先更长正文/更完整工具，避免「碎片 part 多」赢过干净 transcript */
function assistantContentScore(m: AssistantMessage): number {
  let score = 0
  for (const p of m.parts) {
    if (p.type === 'text' || p.type === 'reasoning') {
      score += p.text.length
    } else if (p.type === 'tool') {
      score += 100
      if (p.state.status === 'completed' || p.state.status === 'error') score += 40
      if (hasMeaningfulToolInput(p.state.input)) score += 20
    }
  }
  return score
}

function pickRicherAssistant(a: AssistantMessage, b: AssistantMessage): AssistantMessage {
  const sa = assistantContentScore(a)
  const sb = assistantContentScore(b)
  if (sa !== sb) return sa > sb ? a : b
  // 同分时 part 更少者更可能是已合并的干净投影（而非流式碎片）
  return a.parts.length <= b.parts.length ? a : b
}

function assistantsOverlap(a: AssistantMessage, b: AssistantMessage): boolean {
  const aTools = new Set(
    a.parts.filter((p): p is Extract<Part, { type: 'tool' }> => p.type === 'tool').map((p) => p.toolUseId),
  )
  for (const p of b.parts) {
    if (p.type === 'tool' && aTools.has(p.toolUseId)) return true
  }
  const aTexts = a.parts.filter((p) => p.type === 'text').map((p) => p.text)
  const bTexts = b.parts.filter((p) => p.type === 'text').map((p) => p.text)
  for (const at of aTexts) {
    for (const bt of bTexts) {
      if (!at || !bt) continue
      const n = Math.min(80, at.length, bt.length)
      if (n >= 20 && at.slice(0, n) === bt.slice(0, n)) return true
    }
  }
  const aReason = a.parts.filter((p) => p.type === 'reasoning').map((p) => p.text)
  const bReason = b.parts.filter((p) => p.type === 'reasoning').map((p) => p.text)
  for (const at of aReason) {
    for (const bt of bReason) {
      if (!at || !bt) continue
      const n = Math.min(80, at.length, bt.length)
      if (n >= 40 && at.slice(0, n) === bt.slice(0, n)) return true
    }
  }
  return false
}

/** 合并 transcript 与 live：同 id 取 parts 更多的一侧；ID 不同但内容重叠的 assistant 折叠成一条 */
export function mergeMessages(local: Message[], remote: Message[]): Message[] {
  const remoteUserTexts = new Set(
    remote.filter((m): m is Extract<Message, { role: 'user' }> => m.role === 'user').map((m) => m.text),
  )
  const locals = local.filter((m) => {
    if (m.role === 'user' && isTempMessageId(m.id) && remoteUserTexts.has(m.text)) return false
    return true
  })

  const byId = new Map<string, Message>()
  for (const m of locals) byId.set(m.id, m)
  for (const m of remote) {
    const prev = byId.get(m.id)
    if (!prev) {
      byId.set(m.id, m)
      continue
    }
    if (m.role === 'assistant' && prev.role === 'assistant') {
      byId.set(m.id, pickRicherAssistant(prev, m))
    } else {
      byId.set(m.id, m)
    }
  }

  // live UUID ≠ Claude transcript UUID：按 toolUseId / 文本前缀折叠
  const assistants = [...byId.values()].filter((m): m is AssistantMessage => m.role === 'assistant')
  for (let i = 0; i < assistants.length; i++) {
    for (let j = i + 1; j < assistants.length; j++) {
      const a = assistants[i]!
      const b = assistants[j]!
      if (!byId.has(a.id) || !byId.has(b.id)) continue
      if (!assistantsOverlap(a, b)) continue
      const richer = pickRicherAssistant(a, b)
      const localA = locals.some((m) => m.id === a.id)
      const localB = locals.some((m) => m.id === b.id)
      // 必须保留 live（local）id：SSE part.* 仍指向本轮 assistantMsgId，
      // 即使 transcript UUID 一侧 parts 更多也不能丢掉 live id。
      const keepId =
        localA !== localB
          ? (localA ? a.id : b.id)
          : richer.id
      const dropId = keepId === a.id ? b.id : a.id
      byId.set(keepId, { ...richer, id: keepId })
      byId.delete(dropId)
    }
  }

  const order = [...remote.map((m) => m.id), ...locals.map((m) => m.id)]
  const seen = new Set<string>()
  const out: Message[] = []
  for (const id of order) {
    if (seen.has(id)) continue
    seen.add(id)
    const msg = byId.get(id)
    if (msg) out.push(msg)
  }
  // remote/local 都未列出、但折叠后仍留在 byId 的（理论上不应发生）
  for (const m of byId.values()) {
    if (seen.has(m.id)) continue
    out.push(m)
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
  const [restoringCanvas, setRestoringCanvas] = useState<boolean>(false)

  const deltaBufferRef = useRef<ReturnType<typeof createPartDeltaBuffer> | null>(null)
  const sessionIdRef = useRef(currentSessionId)
  const restoreGenerationRef = useRef(0)
  const toolErrorsRef = useRef(new Map<string, ToolErrorBody>())
  sessionIdRef.current = currentSessionId

  if (!deltaBufferRef.current) {
    deltaBufferRef.current = createPartDeltaBuffer((messageId, partId, field, delta) => {
      setMessages((prev) =>
        applyPartDelta(prev, messageId, partId, field, delta, sessionIdRef.current),
      )
    })
  }

  useEffect(() => {
    return () => {
      deltaBufferRef.current?.dispose()
      deltaBufferRef.current = null
    }
  }, [])

  const readWorkspaceDeviceType = useCallback(async (
    sessionId: string,
    files: string[],
  ): Promise<DesignDeviceType | undefined> => {
    const designPath = files.find(f => f.endsWith('.design'))
    if (!designPath) return undefined
    const raw = await api.readFile(sessionId, designPath)
    const json = JSON.parse(raw) as { config?: { deviceType?: string } }
    return parseDesignDeviceType(json.config?.deviceType)
  }, [])

  const restoreCanvasFromWorkspace = useCallback(async (
    sessionId: string,
    opts?: { incompleteStatus?: 'generating' | 'error'; errorMessage?: string },
  ) => {
    const incompleteStatus = opts?.incompleteStatus ?? 'generating'
    const errorMessage = opts?.errorMessage ?? '页面内容为空（生成可能未完成）'
    const generation = ++restoreGenerationRef.current
    const isCurrent = () => (
      sessionIdRef.current === sessionId && restoreGenerationRef.current === generation
    )
    setRestoringCanvas(true)
    try {
      const files = await api.getWorkspaceFiles(sessionId, '/workspace')
      if (!isCurrent()) return
      const htmlFiles = files.filter(f => f.endsWith('.html')).sort()
      const deviceType = await readWorkspaceDeviceType(sessionId, files)
      if (!isCurrent()) return
      const results = await Promise.all(
        htmlFiles.map(async f => {
          try {
            const content = await api.readFile(sessionId, f)
            return { file: f, content }
          } catch (error) {
            return { file: f, error }
          }
        }),
      )
      if (!isCurrent()) return
      const fromWorkspace: CanvasPage[] = []
      const failedFiles: string[] = []
      for (const r of results) {
        if ('error' in r) {
          failedFiles.push(r.file)
          continue
        }
        fromWorkspace.push(toCanvasPage(r.file, r.content, deviceType, incompleteStatus, errorMessage))
      }
      if (failedFiles.length > 0) {
        showToast('error', `有 ${failedFiles.length} 个页面文件读取失败`, failedFiles.join('\n'))
      }
      setCanvasPages(prev => mergeWorkspacePages(prev, fromWorkspace, incompleteStatus, errorMessage))
    } catch (error) {
      if (isCurrent()) showToast('error', errorToastMessage(error, '恢复画布失败'))
    } finally {
      if (isCurrent()) setRestoringCanvas(false)
    }
  }, [readWorkspaceDeviceType])

  useEffect(() => {
    if (isDemo) return
    restoreGenerationRef.current += 1
    toolErrorsRef.current.clear()
    setPendingQuestion(null)
    setCanvasPages([])
    setRestoringCanvas(false)
    deltaBufferRef.current?.flushNow()
    if (currentSessionId) void restoreCanvasFromWorkspace(currentSessionId)
  }, [currentSessionId, isDemo, restoreCanvasFromWorkspace])

  const markGeneratingPagesAsError = useCallback((error?: string) => {
    setCanvasPages(prev => prev.map(p => (
      p.status === 'generating' ? { ...p, status: 'error' as const, error } : p
    )))
  }, [])

  function handleSSEEvent(event: SSEEvent) {
    switch (event.type) {
      case 'message.upsert':
        deltaBufferRef.current?.flushNow()
        setMessages((prev) => upsertMessage(prev, event.data.message))
        break
      case 'part.upsert':
        deltaBufferRef.current?.flushNow()
        setMessages((prev) => {
          const next = upsertPart(prev, event.data.messageId, event.data.part, currentSessionId)
          const part = event.data.part
          const error = part.type === 'tool' ? toolErrorsRef.current.get(part.toolUseId) : undefined
          return part.type === 'tool' && error ? applyToolError(next, part.toolUseId, error) : next
        })
        break
      case 'part.delta': {
        const { messageId, partId, field, delta } = event.data
        if (field === 'text' || field === 'reasoning') {
          deltaBufferRef.current?.push(messageId, partId, field, delta)
        } else {
          setMessages((prev) =>
            applyPartDelta(prev, messageId, partId, field, delta, currentSessionId),
          )
        }
        break
      }
      case 'ask_user_question':
        setPendingQuestion({
          messageId: 'streaming',
          questions: event.data.questions,
        })
        break
      case 'ask_user_question.closed':
        setPendingQuestion(null)
        break
      case 'canvas.page_generating':
        handlePageGenerating(event.data)
        break
      case 'canvas.page_generated':
        handlePageGenerated(event.data)
        break
      case 'turn.finish': {
        deltaBufferRef.current?.flushNow()
        const finishData = event.data
        const outcome = finishData.outcome ?? 'ok'
        const continued = Boolean(finishData.continued)
        const nextDelivery = outcome === 'ok' ? 'accepted' as const : 'dropped' as const
        const promoteIds = finishData.promoteMessageIds
          ? new Set(finishData.promoteMessageIds)
          : null
        setMessages((prev) =>
          prev.map((m) => {
            if (m.role === 'user' && m.delivery === 'queued') {
              // continued：还有 successor，保留排队态
              if (continued) return m
              if (promoteIds && !promoteIds.has(m.id)) return m
              return { ...m, delivery: nextDelivery }
            }
            if (finishData.messageId && m.id === finishData.messageId && m.role === 'assistant') {
              const next: AssistantMessage = {
                ...m,
                outcome,
                summary: finishData.summary ?? m.summary,
                completedAt: Date.now(),
              }
              return next
            }
            return m
          }),
        )
        onSessionRefresh()
        setPendingQuestion(null)
        const terminalError =
          outcome === 'aborted' ? '已停止' : (finishData.summary || '生成未完成')
        if (outcome === 'error') {
          markGeneratingPagesAsError(terminalError)
        }
        if (currentSessionId) {
          void restoreCanvasFromWorkspace(currentSessionId, {
            incompleteStatus: outcome === 'error' ? 'error' : 'generating',
            ...(outcome === 'error' ? { errorMessage: terminalError } : {}),
          })
        }
        // successor turn 进行中：不算整段对话结束
        if (!continued) {
          onAgentFinish?.(outcome)
          if (outcome === 'ok') {
            showToast('success', 'Agent 执行完成')
          }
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
    setCanvasPages(prev => upsertGeneratingPage(prev, data))
  }

  function handlePageGenerated(data: {
    pageId: string
    path: string
    html: string
    title: string
    deviceType?: DesignDeviceType
  }) {
    setCanvasPages(prev => upsertGeneratedPage(prev, data))
  }

  function handleError(errData: Extract<SSEEvent, { type: 'error' }>['data']) {
    const errMsg = errData?.error?.message || '未知错误'
    console.error('Agent error:', JSON.stringify(errData))
    if (errData.scope === 'tool') {
      const previous = toolErrorsRef.current.get(errData.toolUseId)
      const merged: ToolErrorBody = {
        ...errData.error,
        attempt: errData.error.attempt ?? previous?.attempt,
      }
      toolErrorsRef.current.set(errData.toolUseId, merged)
      setMessages((prev) => applyToolError(prev, errData.toolUseId, merged))
      return
    }
    if (
      errData?.error?.code === 'AGENT_STOPPED'
      || errData?.error?.code === 'ASK_USER_CANCELLED'
    ) {
      onSessionRefresh()
      setPendingQuestion(null)
      return
    }
    const detail = [
      `时间: ${new Date().toISOString()}`,
      errData?.error?.detail ? `详情: ${errData.error.detail}` : '',
      `原始: ${JSON.stringify(errData).slice(0, 500)}`,
    ].filter(Boolean).join('\n')
    showToast('error', `Agent 错误: ${errMsg.slice(0, 100)}`, detail)
    onSessionRefresh()
    setPendingQuestion(null)
  }

  return {
    isDemo,
    pendingQuestion,
    setPendingQuestion,
    canvasPages,
    setCanvasPages,
    handleSSEEvent,
    restoreCanvasFromWorkspace,
    restoringCanvas,
  }
}

/** Normalize workspace-relative HTML paths for stable canvas identity. */
function normalizePagePath(path?: string): string | undefined {
  if (!path) return undefined
  const cleaned = path
    .replace(/^\/workspace\//, '')
    .replace(/^\.\//, '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .trim()
  return cleaned || undefined
}

/** Identity keys so page-index ↔ index ↔ pages/index.html collapse to one card. */
function pageIdentityKeys(page: {
  pageId: string
  path?: string
  description?: string
}): Set<string> {
  const keys = new Set<string>()
  const add = (raw?: string) => {
    if (!raw) return
    const v = raw.trim()
    if (!v) return
    keys.add(v)
    const noHtml = v.replace(/\.html$/i, '')
    if (noHtml !== v) keys.add(noHtml)
    const base = v.split('/').pop()
    if (base) {
      keys.add(base)
      keys.add(base.replace(/\.html$/i, ''))
    }
    const m = v.match(/^page-(.+)$/i)
    if (m?.[1]) keys.add(m[1])
    else if (!v.includes('/')) keys.add(`page-${v.replace(/\.html$/i, '')}`)
  }
  add(page.pageId)
  add(normalizePagePath(page.path))
  add(normalizePagePath(page.description))
  return keys
}

function findCanvasPage(
  pages: CanvasPage[],
  probe: { pageId: string; path?: string; description?: string },
): CanvasPage | undefined {
  const probeKeys = pageIdentityKeys(probe)
  return pages.find((p) => {
    for (const k of pageIdentityKeys(p)) {
      if (probeKeys.has(k)) return true
    }
    return false
  })
}

function toCanvasPage(
  filePath: string,
  content: string,
  deviceType?: DesignDeviceType,
  incompleteStatus: 'generating' | 'error' = 'generating',
  errorMessage = '页面内容为空（生成可能未完成）',
): CanvasPage {
  const path = normalizePagePath(filePath) || filePath
  const slug = path.split('/').pop()?.replace(/\.html$/i, '') || path
  const pageId = slug.startsWith('page-') ? slug : `page-${slug}`
  const titleMatch = content.match(/<title>(.*?)<\/title>/)
  const ready = isHtmlContentReady(content)
  return {
    pageId,
    title: titleMatch?.[1] || slug,
    status: ready ? 'done' as const : incompleteStatus,
    html: content,
    path,
    deviceType,
    timestamp: Date.now(),
    error: ready || incompleteStatus !== 'error' ? undefined : errorMessage,
  }
}

function upsertGeneratingPage(
  prev: CanvasPage[],
  data: {
    pageId: string
    title: string
    description?: string
    path?: string
    deviceType?: DesignDeviceType
  },
): CanvasPage[] {
  const path = normalizePagePath(data.path) || normalizePagePath(data.description)
  const existing = findCanvasPage(prev, { pageId: data.pageId, path, description: data.description })
  if (existing) {
    return prev.map((p) => (
      p.pageId === existing.pageId
        ? {
            ...p,
            // Regenerating: always leave done → generating so canvas stops showing stale preview
            status: 'generating' as const,
            error: undefined,
            deviceType: data.deviceType ?? p.deviceType,
            title: data.title || p.title,
            path: path || p.path,
            description: data.description ?? p.description,
          }
        : p
    ))
  }
  return [...prev, {
    pageId: data.pageId,
    title: data.title,
    description: data.description,
    path,
    deviceType: data.deviceType,
    status: 'generating' as const,
    timestamp: Date.now(),
  }]
}

function upsertGeneratedPage(
  prev: CanvasPage[],
  data: { pageId: string; path: string; html: string; title: string; deviceType?: DesignDeviceType },
): CanvasPage[] {
  const ready = isHtmlContentReady(data.html)
  const status = ready ? 'done' as const : 'generating' as const
  const path = normalizePagePath(data.path) || data.path
  const existing = findCanvasPage(prev, { pageId: data.pageId, path })
  if (existing) {
    return prev.map((p) => (
      p.pageId === existing.pageId
        ? {
            ...p,
            status,
            html: data.html,
            path,
            title: data.title || p.title,
            deviceType: data.deviceType ?? p.deviceType,
            error: undefined,
          }
        : p
    ))
  }
  return [...prev, {
    pageId: data.pageId,
    title: data.title,
    status,
    html: data.html,
    path,
    deviceType: data.deviceType,
    timestamp: Date.now(),
  }]
}

/** Merge disk HTML into live canvas cards by identity — never stack a second project. */
function mergeWorkspacePages(
  prev: CanvasPage[],
  fromWorkspace: CanvasPage[],
  incompleteStatus: 'generating' | 'error',
  errorMessage: string,
): CanvasPage[] {
  let next = [...prev]
  for (const wp of fromWorkspace) {
    const existing = findCanvasPage(next, wp)
    if (existing) {
      next = next.map((p) => (
        p.pageId === existing.pageId
          ? {
              ...p,
              status: wp.status,
              html: wp.html ?? p.html,
              path: wp.path || p.path,
              title: wp.title || p.title,
              deviceType: wp.deviceType ?? p.deviceType,
              error: wp.status === 'error' ? (wp.error || errorMessage) : undefined,
              timestamp: wp.timestamp,
            }
          : p
      ))
    } else {
      next = [...next, wp]
    }
  }
  if (incompleteStatus === 'error') {
    next = next.map((p) => (
      p.status === 'generating' || (p.status !== 'done' && !isHtmlContentReady(p.html))
        ? { ...p, status: 'error' as const, error: p.error || errorMessage }
        : p
    ))
  }
  return next
}
