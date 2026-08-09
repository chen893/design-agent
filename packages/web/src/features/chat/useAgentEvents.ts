import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type {
  CanvasFrame,
  CanvasGenerationBatch,
  CanvasSection,
  Message,
  Part,
  RuntimeEvent,
  SessionBootstrap,
  PendingQuestion,
  AssistantMessage,
  ToolErrorBody,
  ActiveRunStatus,
} from '../../types'
import { mergeToolErrorState } from '@design-agent/shared'
import { reduceCanvasProjection, type CanvasProjection } from '../canvas/canvasReducer'

function upsertMessage(list: Message[], message: Message): Message[] {
  const idx = list.findIndex((candidate) => candidate.id === message.id)
  if (idx < 0) return [...list, message]
  const next = [...list]
  next[idx] = message
  return next
}

function upsertPart(
  list: Message[],
  messageId: string,
  part: Part,
): Message[] {
  const owner = list.find((message) => message.id === messageId)
  if (owner?.role !== 'assistant') {
    throw new Error(`Part event arrived before its assistant message: ${messageId}`)
  }
  return list.map((m) => {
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
): Message[] {
  const target = list.find((message) => message.id === messageId)
  if (target?.role !== 'assistant') {
    throw new Error(`Delta event arrived before its assistant message: ${messageId}`)
  }
  let withPart = list
  const existing = target.parts.find((part) => part.id === partId)
  if (existing && existing.type !== field) {
    throw new Error(`Delta field does not match existing part type: ${partId}`)
  }
  if (!existing) {
    // 无 preceding upsert 时：text/reasoning 也允许先建空 part（与后端 ensureStreamPart 对齐）
    if (field === 'text') {
      const seed: Part = { id: partId, type: 'text', text: '', parentToolUseId: null }
      withPart = upsertPart(withPart, messageId, seed)
    } else if (field === 'reasoning') {
      const seed: Part = {
        id: partId,
        type: 'reasoning',
        text: '',
        parentToolUseId: null,
        startedAt: Date.now(),
      }
      withPart = upsertPart(withPart, messageId, seed)
    }
  }
  return withPart.map((m) => {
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

/**
 * Runtime projection for the selected session. Bootstrap and events share stable IDs.
 */
export function useAgentEvents(opts: {
  isDemo: boolean
  currentSessionId: string | undefined
  showToast: (type: 'error' | 'success' | 'info', message: string, detail?: string) => void
  onTurnFinish?: (event: Extract<RuntimeEvent, { type: 'turn.finish' }>) => void
  messages: Message[]
  setMessages: Dispatch<SetStateAction<Message[]>>
}) {
  const { isDemo, currentSessionId, showToast, onTurnFinish, messages, setMessages } = opts

  const [pendingQuestion, setPendingQuestion] = useState<PendingQuestion | null>(null)
  const [runStatus, setRunStatus] = useState<ActiveRunStatus | null>(null)
  const [canvasProjection, setCanvasProjection] = useState<CanvasProjection>({
    frames: [],
    sections: [],
    generations: [],
  })

  const deltaBufferRef = useRef<ReturnType<typeof createPartDeltaBuffer> | null>(null)
  const messagesRef = useRef(messages)
  const toolErrorsRef = useRef(new Map<string, ToolErrorBody>())
  messagesRef.current = messages

  const commitMessages = (next: Message[]) => {
    messagesRef.current = next
    setMessages(next)
  }

  if (!deltaBufferRef.current) {
    deltaBufferRef.current = createPartDeltaBuffer((messageId, partId, field, delta) => {
      commitMessages(applyPartDelta(messagesRef.current, messageId, partId, field, delta))
    })
  }

  useEffect(() => {
    return () => {
      deltaBufferRef.current?.dispose()
      deltaBufferRef.current = null
    }
  }, [])

  useEffect(() => {
    if (isDemo) return
    toolErrorsRef.current.clear()
    setPendingQuestion(null)
    setRunStatus(null)
    setCanvasProjection({ frames: [], sections: [], generations: [] })
    deltaBufferRef.current?.flushNow()
  }, [currentSessionId, isDemo])

  const applyBootstrap = useCallback((bootstrap: SessionBootstrap) => {
    deltaBufferRef.current?.flushNow()
    toolErrorsRef.current.clear()
    messagesRef.current = bootstrap.messages
    setPendingQuestion(bootstrap.pendingQuestion ?? null)
    setRunStatus(bootstrap.runStatus ?? null)
    setCanvasProjection({
      frames: bootstrap.canvasFrames,
      sections: bootstrap.canvasSections,
      generations: bootstrap.canvasGenerations,
    })
  }, [])

  function handleRuntimeEvent(event: RuntimeEvent) {
    switch (event.type) {
      case 'message.upsert':
        deltaBufferRef.current?.flushNow()
        commitMessages(upsertMessage(messagesRef.current, event.data.message))
        break
      case 'part.upsert':
        deltaBufferRef.current?.flushNow()
        {
          const part = event.data.part
          const next = upsertPart(messagesRef.current, event.data.messageId, part)
          const error = part.type === 'tool'
            ? toolErrorsRef.current.get(part.toolUseId)
            : undefined
          commitMessages(
            part.type === 'tool' && error
              ? applyToolError(next, part.toolUseId, error)
              : next,
          )
        }
        break
      case 'part.delta': {
        const { messageId, partId, field, delta } = event.data
        deltaBufferRef.current?.push(messageId, partId, field, delta)
        break
      }
      case 'ask_user_question':
        if (!event.turnId) throw new Error('Question event is missing its turn identity')
        setPendingQuestion({
          id: event.data.questionId,
          sessionId: event.sessionId,
          turnId: event.turnId,
          items: event.data.questions,
          expiresAt: event.data.expiresAt,
        })
        break
      case 'ask_user_question.closed':
        setPendingQuestion((current) => (
          current?.id === event.data.questionId ? null : current
        ))
        break
      case 'canvas.frame.upsert':
      case 'canvas.frame.remove':
      case 'canvas.section.upsert':
      case 'canvas.section.remove':
      case 'canvas.generation.upsert':
        setCanvasProjection((projection) => reduceCanvasProjection(projection, event))
        break
      case 'run.status':
        if (!event.turnId) throw new Error('Run status event is missing its turn identity')
        setRunStatus({
          turnId: event.turnId,
          updatedAt: event.occurredAt,
          status: event.data,
        })
        break
      case 'turn.finish': {
        deltaBufferRef.current?.flushNow()
        const finishData = event.data
        const outcome = finishData.outcome
        const continued = Boolean(finishData.continued)
        const owner = messagesRef.current.find((message) => message.id === finishData.messageId)
        if (owner?.role !== 'assistant') {
          throw new Error(`Turn finished without its assistant message: ${finishData.messageId}`)
        }
        commitMessages(messagesRef.current.map((message) => {
          if (message.id === finishData.messageId && message.role === 'assistant') {
            return {
                ...message,
                outcome,
                summary: finishData.summary ?? message.summary,
                completedAt: event.occurredAt,
              } satisfies AssistantMessage
            }
          return message
        }))
        setPendingQuestion(null)
        setRunStatus((current) => current?.turnId === event.turnId ? null : current)
        // successor turn 进行中：不算整段对话结束
        if (!continued) {
          if (outcome === 'ok') {
            showToast('success', 'Agent 执行完成')
          }
        }
        onTurnFinish?.(event)
        break
      }
      case 'error':
        handleError(event.data)
        break
    }
  }

  function handleError(errData: Extract<RuntimeEvent, { type: 'error' }>['data']) {
    console.error('Agent error:', JSON.stringify(errData))
    if (errData.scope === 'tool') {
      const previous = toolErrorsRef.current.get(errData.toolUseId)
      const merged: ToolErrorBody = {
        ...errData.error,
        attempt: errData.error.attempt ?? previous?.attempt,
      }
      toolErrorsRef.current.set(errData.toolUseId, merged)
      commitMessages(applyToolError(messagesRef.current, errData.toolUseId, merged))
      return
    }
    // Run errors are terminal signals. The durable turn projection renders the single
    // user-facing explanation after turn.finish; showing another toast duplicates it.
    setPendingQuestion(null)
  }

  return {
    isDemo,
    pendingQuestion,
    runStatus,
    setPendingQuestion,
    canvasFrames: canvasProjection.frames,
    canvasSections: canvasProjection.sections,
    canvasGenerations: canvasProjection.generations,
    setCanvasProjection,
    applyBootstrap,
    handleRuntimeEvent,
    restoringCanvas: false,
  }
}
