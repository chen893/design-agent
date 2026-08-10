import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from '../shared/api/client'
import type {
  ChatSession,
  Message,
  SessionBootstrap,
  Turn,
} from '../types'
import { getMockData } from '../features/chat/fixtures/mock-data'
import { errorToastMessage } from '../shared/lib/errors'
import { startRetriableLoad } from '../shared/lib/retry'
import { resolveActiveDesignSkill } from '../features/skills/designSkillSelection'
import type { RuntimeConnection } from '../features/chat/run-status-presentation'
import type {
  PendingConfirm,
  SessionWorkspaceOptions,
} from './session-workspace-types.js'
import { useRuntimeEventStream } from './use-runtime-event-stream.js'
import { useSessionQuestions } from './use-session-questions.js'
import { useDesignResources } from './use-design-resources.js'
import { isTransientInitialLoadFailure } from './initial-load-retry.js'
import { createPromptTurnIntent, createSteerTurnIntent } from './turn-intent.js'

export type { SessionAgentApi } from './session-workspace-types.js'

export function useSessionWorkspace(opts: SessionWorkspaceOptions) {
  const {
    isDemo,
    isEmptyMode,
    showToast,
    agent,
    pushSessionRoute,
    setMobileSidebarOpen,
    onResetPanels,
    getCanvasAttachments,
  } = opts

  // 始终读最新 agent，避免 handlers 闭包陈旧；也允许 App 用 proxy 打破循环依赖
  const agentRef = useRef(agent)
  agentRef.current = agent
  const onResetPanelsRef = useRef(onResetPanels)
  onResetPanelsRef.current = onResetPanels
  const pushSessionRouteRef = useRef(pushSessionRoute)
  pushSessionRouteRef.current = pushSessionRoute
  const setMobileSidebarOpenRef = useRef(setMobileSidebarOpen)
  setMobileSidebarOpenRef.current = setMobileSidebarOpen
  const getCanvasAttachmentsRef = useRef(getCanvasAttachments)
  getCanvasAttachmentsRef.current = getCanvasAttachments

  const [sessions, setSessions] = useState<ChatSession[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(!isDemo)
  const [currentSession, setCurrentSession] = useState<ChatSession | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [messagesLoading, setMessagesLoading] = useState(false)
  const [runtimeConnection, setRuntimeConnection] = useState<RuntimeConnection>(
    isDemo ? 'connected' : 'offline',
  )
  const currentSessionIdRef = useRef<string | null>(null)
  const activeTurnIdRef = useRef<string | null>(null)
  const recoverableTurnIdRef = useRef<string | null>(null)
  const eventCursorRef = useRef(0)
  const [eventSubscription, setEventSubscription] = useState<{
    sessionId: string
    generation: number
  } | null>(null)
  const [sending, setSending] = useState(false)
  const [stopping, setStopping] = useState(false)
  /** 空白草稿：已点「新建」但尚未发首条消息，列表不出现记录 */
  const [draftMode, setDraftMode] = useState(false)
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null)
  const [confirming, setConfirming] = useState(false)
  /** Invalidate bootstrap and event work when the selected session changes. */
  const sessionLoadGenRef = useRef(0)
  /** 防止旧会话的 send/stop finally 覆盖新会话正在进行的操作状态。 */
  const sendOperationRef = useRef(0)
  const sendAdmissionRef = useRef<symbol | null>(null)
  const stopOperationRef = useRef(0)
  const {
    libraries,
    selectedLibrary,
    setSelectedLibrary,
    designSkills,
    selectedDesignSkill,
    setSelectedDesignSkill,
    refreshDesignSkills,
    beginDesignSkillAuthoring,
    cancelDesignSkillAuthoring,
    reconcileAuthoredDesignSkill,
    clearSelectedResources,
  } = useDesignResources({
    isDemo,
    currentSession,
    currentSessionIdRef,
    sessionLoadGenRef,
    setCurrentSession,
    setSessions,
    showToast,
  })

  const clearWorkspaceView = useCallback(() => {
    agentRef.current.clearCanvas()
    onResetPanelsRef.current?.()
  }, [])

  const bumpSessionLoadGen = useCallback(() => {
    sessionLoadGenRef.current += 1
    return sessionLoadGenRef.current
  }, [])

  const selectCurrentSession = useCallback((session: ChatSession | null) => {
    const nextId = session?.id ?? null
    if (currentSessionIdRef.current !== nextId) {
      currentSessionIdRef.current = nextId
      bumpSessionLoadGen()
      sendOperationRef.current += 1
      stopOperationRef.current += 1
      setSending(false)
      setStopping(false)
      setMessagesLoading(false)
      setMessages([])
      activeTurnIdRef.current = session?.activeTurnId ?? null
      recoverableTurnIdRef.current = session?.recovery?.turnId ?? null
      eventCursorRef.current = 0
      setEventSubscription(null)
      setRuntimeConnection(session ? 'connecting' : 'offline')
      agentRef.current.setPendingQuestion(null)
      clearWorkspaceView()
    }
    setCurrentSession(session)
  }, [bumpSessionLoadGen, clearWorkspaceView])

  const applySessionSnapshot = useCallback((session: ChatSession) => {
    if (currentSessionIdRef.current === session.id) {
      activeTurnIdRef.current = session.activeTurnId ?? null
      recoverableTurnIdRef.current = session.recovery?.turnId ?? null
    }
    setCurrentSession(prev => prev?.id === session.id ? session : prev)
    setSessions(prev => [
      session,
      ...prev.filter(candidate => candidate.id !== session.id),
    ].sort((left, right) => right.updatedAt - left.updatedAt))
  }, [])

  const applyRuntimeBootstrap = useCallback((
    bootstrap: SessionBootstrap,
    generation: number,
    options: { allowCursorRewind?: boolean; restartEvents?: boolean } = {},
  ) => {
    if (
      generation !== sessionLoadGenRef.current
      || currentSessionIdRef.current !== bootstrap.session.id
    ) return false
    if (!options.allowCursorRewind && bootstrap.cursor < eventCursorRef.current) return false

    const active = [...bootstrap.turns].reverse().find((turn) => isActiveTurnState(turn.state))
    activeTurnIdRef.current = active?.id ?? null
    recoverableTurnIdRef.current = bootstrap.session.recovery?.turnId ?? null
    eventCursorRef.current = bootstrap.cursor
    setMessages(bootstrap.messages)
    agentRef.current.applyBootstrap(bootstrap)
    applySessionSnapshot(bootstrap.session)
    setEventSubscription(previous => {
      if (
        !options.restartEvents
        && previous?.sessionId === bootstrap.session.id
        && previous.generation === generation
      ) return previous
      return { sessionId: bootstrap.session.id, generation }
    })
    return true
  }, [applySessionSnapshot])

  const loadRuntimeBootstrap = useCallback(async (
    sessionId: string,
    generation = sessionLoadGenRef.current,
    options?: { allowCursorRewind?: boolean; restartEvents?: boolean },
  ) => {
    const bootstrap = await api.getSessionBootstrap(sessionId)
    return applyRuntimeBootstrap(bootstrap, generation, options)
  }, [applyRuntimeBootstrap])

  const refreshSessions = useCallback(() => {
    if (isDemo) return
    api.listSessions()
      .then(setSessions)
      .catch(err => showToast('error', errorToastMessage(err, '加载会话失败')))
  }, [isDemo, showToast])

  const handleAgentFinish = useCallback((
    outcome: 'ok' | 'aborted' | 'error',
    turnId?: string,
    continued = false,
  ) => {
    const finishGeneration = sessionLoadGenRef.current
    const finishSessionId = currentSession?.id ?? null
    if (turnId && activeTurnIdRef.current === turnId) activeTurnIdRef.current = null
    if (finishSessionId) {
      void loadRuntimeBootstrap(finishSessionId, finishGeneration).catch((error) => {
        if (sessionLoadGenRef.current === finishGeneration) {
          console.error('Failed to reconcile finished turn:', error)
        }
      })
    }
    reconcileAuthoredDesignSkill({
      outcome,
      continued,
      finishGeneration,
      finishSessionId,
    })
  }, [currentSession?.id, loadRuntimeBootstrap, reconcileAuthoredDesignSkill])

  // 初始加载会话 / 设计系统（demo 注入 mock）
  useEffect(() => {
    if (isDemo) {
      const mock = getMockData()
      setSessions(mock.sessions)
      setSessionsLoading(false)
      if (!isEmptyMode) {
        selectCurrentSession(mock.sessions[0])
        setMessages(mock.messages)
        // 延后一帧：等 App 把 agentRef 接到 useAgentEvents 后再注入画布
        queueMicrotask(() => {
          agentRef.current.setCanvasProjection({
            frames: mock.canvasFrames,
            sections: [],
            generations: [],
          })
        })
      }
      return
    }
    setSessionsLoading(true)
    return startRetriableLoad({
      operation: () => api.listSessions(),
      onSuccess: (list) => {
        setSessions(list)
        setSessionsLoading(false)
      },
      onFirstFailure: (error) => {
        setSessionsLoading(false)
        showToast('error', errorToastMessage(error, '加载会话失败'))
      },
      shouldRetry: isTransientInitialLoadFailure,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A bootstrap snapshot and its cursor form the only initial state boundary.
  useEffect(() => {
    if (!currentSession || isDemo) return
    const sessionId = currentSession.id
    const gen = sessionLoadGenRef.current
    setMessagesLoading(true)
    void loadRuntimeBootstrap(sessionId, gen)
      .catch(error => {
        if (gen !== sessionLoadGenRef.current) return
        showToast('error', errorToastMessage(error, '加载会话失败'))
      })
      .finally(() => {
        if (gen === sessionLoadGenRef.current) setMessagesLoading(false)
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSession?.id])

  useRuntimeEventStream({
    eventSubscription,
    isDemo,
    loadRuntimeBootstrap,
    showToast,
    agentRef,
    sessionLoadGenRef,
    currentSessionIdRef,
    activeTurnIdRef,
    eventCursorRef,
    setMessagesLoading,
    setRuntimeConnection,
    setCurrentSession,
  })

  const { handleAnswer, handleCancelQuestion } = useSessionQuestions({
    currentSession,
    currentSessionIdRef,
    agentRef,
    showToast,
  })

  async function ensureSession(): Promise<ChatSession> {
    if (currentSession) return currentSession
    if (isDemo) throw new Error('Demo mode cannot create sessions')
    // 仅在用户真正发消息时才创建会话并进入列表
    let session = await api.createSession()
    const patch: { designLibrary?: string; designSkillId?: string } = {}
    if (selectedLibrary) patch.designLibrary = selectedLibrary
    if (selectedDesignSkill) patch.designSkillId = selectedDesignSkill
    if (Object.keys(patch).length > 0) {
      session = await api.updateSession(session.id, patch)
    }
    setSessions(prev => [session, ...prev])
    selectCurrentSession(session)
    setDraftMode(false)
    pushSessionRouteRef.current(session.id)
    return session
  }

  /** 进入空白草稿态：不调用 API，列表不新增项；首条消息发出时再 ensureSession */
  function enterDraftSession() {
    bumpSessionLoadGen()
    setDraftMode(true)
    selectCurrentSession(null)
    clearSelectedResources()
    setMessages([])
    agentRef.current.setPendingQuestion(null)
    clearWorkspaceView()
    window.history.replaceState(null, '', window.location.pathname)
    setMobileSidebarOpenRef.current?.(false)
  }

  async function handleNewSession() {
    if (confirming) return
    if (isDemo) {
      showToast('info', '演示模式下无法新建任务')
      return
    }
    // 已在空白草稿态：无需重复操作
    if (draftMode && !currentSession && messages.length === 0) {
      setMobileSidebarOpenRef.current?.(false)
      return
    }
    if (currentSession?.activity === 'running') {
      setPendingConfirm({
        title: '任务正在执行',
        message: '当前任务仍在执行中。新建任务将先停止当前任务，再打开空白会话。',
        confirmLabel: '停止并新建',
        danger: true,
        action: 'stop-and-new-session',
      })
      return
    }
    enterDraftSession()
  }

  async function handleConfirmAction() {
    if (!pendingConfirm || confirming) return
    const action = pendingConfirm.action
    setConfirming(true)
    try {
      if (action === 'stop-and-new-session') {
        const runningId = currentSession?.activity === 'running' ? currentSession.id : null
        if (runningId) {
          const turnId = activeTurnIdRef.current
          if (!turnId) {
            showToast('info', '运行状态正在同步，请稍后重试')
            return
          }
          setStopping(true)
          try {
            await api.stopTurn(runningId, turnId)
            refreshSessions()
          } catch (err) {
            showToast('error', errorToastMessage(err, '停止当前任务失败'))
            return
          } finally {
            setStopping(false)
          }
        }
        setPendingConfirm(null)
        enterDraftSession()
      }
    } finally {
      setConfirming(false)
    }
  }

  function handleCancelConfirm() {
    if (confirming) return
    setPendingConfirm(null)
  }

  async function handleDeleteSession(id: string) {
    if (isDemo) {
      showToast('info', '演示模式下无法删除任务')
      return
    }
    // Sidebar 已有二次确认 UI，此处不再 window.confirm
    try {
      await api.deleteSession(id)
      setSessions(prev => prev.filter(s => s.id !== id))
      if (currentSessionIdRef.current === id) {
        selectCurrentSession(null)
        clearSelectedResources()
        setMessages([])
        clearWorkspaceView()
        window.history.replaceState(null, '', window.location.pathname)
      }
      showToast('success', '会话已删除')
    } catch (err) {
      showToast('error', errorToastMessage(err, '删除失败'))
    }
  }

  async function handleStopSession() {
    if (!currentSession || stopping) return
    const stoppingSession = currentSession
    const turnId = activeTurnIdRef.current
    if (!turnId) {
      showToast('info', '当前没有可停止的运行回合')
      return
    }
    const operation = ++stopOperationRef.current
    setStopping(true)
    try {
      await api.stopTurn(stoppingSession.id, turnId)
    } catch (err) {
      if (currentSessionIdRef.current === stoppingSession.id) {
        showToast('error', errorToastMessage(err, '停止失败'))
      }
    } finally {
      if (stopOperationRef.current === operation) setStopping(false)
    }
  }

  async function handleSend(
    text: string,
    resourcePack?: string,
    taskKind?: 'skill_authoring',
  ) {
    if (isDemo) {
      showToast('info', '演示模式下无法发送消息')
      return
    }
    if (sending || sendAdmissionRef.current) {
      throw new Error('A message admission is already in progress')
    }

    const admission = Symbol('send-admission')
    sendAdmissionRef.current = admission
    setSending(true)

    const isSkillAuthoring = taskKind === 'skill_authoring'
    if (isSkillAuthoring) {
      beginDesignSkillAuthoring()
    }

    let session: ChatSession | null = null
    let operation: number | undefined
    let submittingSteer = false
    try {
      session = await ensureSession()
      operation = ++sendOperationRef.current
      setSending(true)

      // Running sessions accept an explicit steer turn. Its durable message arrives through SSE.
      if (session.activity === 'running' && !isSkillAuthoring) {
        submittingSteer = true
        const canvasAttachments = getCanvasAttachmentsRef.current?.() ?? []
        const result = await api.submitTurn(
          session.id,
          crypto.randomUUID(),
          createSteerTurnIntent(text, canvasAttachments),
        )
        applySessionSnapshot(result.session)
        return
      }

      const lib = resourcePack ?? selectedLibrary
      const skillId = resolveActiveDesignSkill(designSkills, selectedDesignSkill)?.id
      const canvasAttachments = isSkillAuthoring
        ? []
        : getCanvasAttachmentsRef.current?.() ?? []
      const intent = createPromptTurnIntent({
        text,
        taskKind,
        skillId,
        designLibraryId: lib,
        canvasAttachments,
      })
      const result = await api.submitTurn(session.id, crypto.randomUUID(), intent)
      applySessionSnapshot(result.session)
    } catch (err) {
      const definitelyRejected = err instanceof ApiError && err.status >= 400 && err.status < 500
      if (!session || definitelyRejected) {
        if (isSkillAuthoring) cancelDesignSkillAuthoring()
      } else if (session) {
        void loadRuntimeBootstrap(session.id).catch(() => {})
      }
      if (!session || currentSessionIdRef.current === session.id) {
        if (err instanceof ApiError) {
          showToast('error', err.body?.message ?? err.message)
        } else {
          showToast('error', errorToastMessage(
            err,
            submittingSteer ? '追加指令未能加入排队' : '发送失败，请检查网络后重试',
          ))
        }
      }
      throw err
    } finally {
      if (sendAdmissionRef.current === admission) sendAdmissionRef.current = null
      if (operation === undefined || sendOperationRef.current === operation) setSending(false)
    }
  }

  async function handleRecover() {
    if (!currentSession || sending) return
    const sourceTurnId = recoverableTurnIdRef.current
    if (!sourceTurnId) {
      showToast('info', '当前没有可恢复的回合')
      return
    }
    const session = currentSession
    const operation = ++sendOperationRef.current
    setSending(true)
    try {
      const result = await api.submitTurn(session.id, crypto.randomUUID(), {
        type: 'recover',
        sourceTurnId,
      })
      applySessionSnapshot(result.session)
    } catch (error) {
      const definitelyRejected = error instanceof ApiError
        && error.status >= 400
        && error.status < 500
      if (!definitelyRejected) {
        void loadRuntimeBootstrap(session.id).catch(() => {})
      }
      if (currentSessionIdRef.current === session.id) {
        showToast('error', errorToastMessage(error, '恢复回合启动失败'))
      }
      throw error
    } finally {
      if (sendOperationRef.current === operation) setSending(false)
    }
  }

  function handleSelectSession(s: ChatSession) {
    setDraftMode(false)
    selectCurrentSession(s)
    setMobileSidebarOpenRef.current?.(false)
    pushSessionRouteRef.current(s.id)
    if (isDemo) {
      const mock = getMockData()
      // 演示：按会话切换示例消息（非当前会话用空消息，避免假共享）
      if (s.id === mock.sessions[0]?.id) {
        setMessages(mock.messages)
        agentRef.current.setCanvasProjection({
          frames: mock.canvasFrames,
          sections: [],
          generations: [],
        })
      } else {
        setMessages([])
        agentRef.current.clearCanvas()
      }
      return
    }
  }

  return {
    sessions,
    sessionsLoading,
    currentSession,
    setCurrentSession: selectCurrentSession,
    messages,
    setMessages,
    messagesLoading,
    libraries,
    selectedLibrary,
    setSelectedLibrary,
    designSkills,
    selectedDesignSkill,
    setSelectedDesignSkill,
    refreshDesignSkills,
    sending,
    stopping,
    runtimeConnection,
    draftMode,
    pendingConfirm,
    confirming,
    refreshSessions,
    handleAgentFinish,
    handleNewSession,
    handleDeleteSession,
    handleStopSession,
    handleSend,
    handleRecover,
    handleAnswer,
    handleCancelQuestion,
    handleSelectSession,
    handleConfirmAction,
    handleCancelConfirm,
  }
}

function isActiveTurnState(state: Turn['state']): boolean {
  return state === 'starting'
    || state === 'running'
    || state === 'waiting_for_user'
    || state === 'stopping'
}
