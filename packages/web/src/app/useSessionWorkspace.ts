import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from '../shared/api/client'
import type {
  AskUserQuestionItem,
  CanvasPage,
  ChatSession,
  DesignLibrary,
  Message,
  SSEEvent,
} from '../types'
import { getMockData } from '../features/chat/fixtures/mock-data'
import { codeToastMessage, errorToastMessage } from '../shared/lib/errors'
import { mergeMessages } from '../features/chat/useAgentEvents'
import { isCreateDesignSkillDraft } from '../features/skills/createSkillDraft'

export type ToastShow = (
  type: 'error' | 'success' | 'info',
  message: string,
  detail?: string,
) => void

/** Agent 能力切片：会话动作需要的画布 / SSE 接口（由 App 注入） */
export type SessionAgentApi = {
  clearCanvas: () => void
  setPreviewHtml: (html: string) => void
  setCanvasPages: (pages: CanvasPage[]) => void
  setPendingQuestion: (
    q: { messageId: string; questions: AskUserQuestionItem[] } | null,
  ) => void
  getPendingQuestion: () => { messageId: string; questions: AskUserQuestionItem[] } | null
  restoreCanvasFromWorkspace: (sessionId: string) => void | Promise<void>
  handleSSEEvent: (event: SSEEvent) => void
}

/** 应用内确认弹窗请求（替代 window.confirm） */
export type PendingConfirm = {
  title: string
  message: string
  confirmLabel?: string
  danger?: boolean
  action: 'stop-and-new-session'
}

export function useSessionWorkspace(opts: {
  isDemo: boolean
  isEmptyMode: boolean
  showToast: ToastShow
  agent: SessionAgentApi
  pushSessionRoute: (id: string) => void
  setMobileSidebarOpen?: (open: boolean) => void
  /** 新建/删除会话时重置右栏等面板状态（hadCanvasContent、rightPanelOpen） */
  onResetPanels?: () => void
}) {
  const {
    isDemo,
    isEmptyMode,
    showToast,
    agent,
    pushSessionRoute,
    setMobileSidebarOpen,
    onResetPanels,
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

  const [sessions, setSessions] = useState<ChatSession[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(!isDemo)
  const [currentSession, setCurrentSession] = useState<ChatSession | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [messagesLoading, setMessagesLoading] = useState(false)
  const [libraries, setLibraries] = useState<DesignLibrary[]>([])
  const [selectedLibrary, setSelectedLibrary] = useState<string | undefined>()
  const [designSkills, setDesignSkills] = useState<import('../types').DesignSkillInfo[]>([])
  const [selectedDesignSkill, setSelectedDesignSkill] = useState<string | undefined>()
  const [sending, setSending] = useState(false)
  const [stopping, setStopping] = useState(false)
  /** 空白草稿：已点「新建」但尚未发首条消息，列表不出现记录 */
  const [draftMode, setDraftMode] = useState(false)
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null)
  const [confirming, setConfirming] = useState(false)
  /** 递增以作废过期的 getMessages，修复「停止并新建」后旧消息回灌 */
  const sessionLoadGenRef = useRef(0)
  /** 发送「创建自定义 Skill」草稿后，turn.finish 时 diff 并自动选用新 skill */
  const expectNewDesignSkillRef = useRef(false)
  const knownDesignSkillIdsRef = useRef<Set<string>>(new Set())

  const clearWorkspaceView = useCallback(() => {
    agentRef.current.clearCanvas()
    onResetPanelsRef.current?.()
  }, [])

  const bumpSessionLoadGen = useCallback(() => {
    sessionLoadGenRef.current += 1
    return sessionLoadGenRef.current
  }, [])

  const applySessionSnapshot = useCallback((session: ChatSession) => {
    setCurrentSession(session)
    setSessions(prev => prev.map(s => s.id === session.id ? session : s))
  }, [])

  const refreshSessions = useCallback(() => {
    if (isDemo) return
    api.listSessions()
      .then(setSessions)
      .catch(err => showToast('error', errorToastMessage(err, '加载会话失败')))
  }, [isDemo, showToast])

  const refreshCurrentSession = useCallback(() => {
    if (!currentSession || isDemo) return
    const gen = sessionLoadGenRef.current
    const sessionId = currentSession.id
    // 运行中消息由 SSE part.* 维护；用 transcript 全量覆盖会抹掉 live upsert/delta
    const shouldReloadMessages = currentSession.status !== 'running'
    if (shouldReloadMessages) {
      api.getMessages(sessionId)
        .then(msgs => {
          if (gen !== sessionLoadGenRef.current) return
          setMessages(msgs)
        })
        .catch(err => showToast('error', errorToastMessage(err, '加载消息失败')))
    }
    api.getSession(sessionId).then(session => {
      if (gen !== sessionLoadGenRef.current) return
      applySessionSnapshot(session)
    }).catch(err => showToast('error', errorToastMessage(err, '刷新会话失败')))
  }, [currentSession, isDemo, showToast, applySessionSnapshot])

  const handleAgentFinish = useCallback((outcome?: 'ok' | 'aborted' | 'error') => {
    refreshSessions()
    if (currentSession) {
      setCurrentSession(prev => {
        if (!prev) return prev
        if (outcome === 'aborted') {
          return { ...prev, status: 'idle', endedReason: 'user_stop', endedAt: Date.now() }
        }
        if (outcome === 'error') {
          return { ...prev, status: 'error' }
        }
        return { ...prev, status: 'completed', endedReason: 'success', endedAt: Date.now() }
      })
    }
    void (async () => {
      try {
        const list = await api.listDesignSkills()
        setDesignSkills(list)
        if (!expectNewDesignSkillRef.current) {
          knownDesignSkillIdsRef.current = new Set(list.map(s => s.id))
          return
        }
        expectNewDesignSkillRef.current = false
        const added = list.filter(
          (s) => s.source === 'user' && !knownDesignSkillIdsRef.current.has(s.id),
        )
        knownDesignSkillIdsRef.current = new Set(list.map(s => s.id))
        if (added.length === 0 || outcome !== 'ok') return
        const pick = added[added.length - 1]!
        setSelectedDesignSkill(pick.id)
        if (currentSession && !isDemo) {
          try {
            const updated = await api.updateSession(currentSession.id, { designSkillId: pick.id })
            setCurrentSession(updated)
            setSessions(prev => prev.map(s => s.id === updated.id ? updated : s))
          } catch {
            /* 选用失败不挡主流程 */
          }
        }
        showToast('success', `已安装「${pick.label || pick.name}」，已为你选用`)
      } catch {
        expectNewDesignSkillRef.current = false
      }
    })()
  }, [currentSession, isDemo, refreshSessions, showToast])

  // 初始加载会话 / 设计系统（demo 注入 mock）
  useEffect(() => {
    if (isDemo) {
      const mock = getMockData()
      setSessions(mock.sessions)
      setLibraries(mock.libraries)
      setSessionsLoading(false)
      if (!isEmptyMode) {
        setCurrentSession(mock.sessions[0])
        setMessages(mock.messages)
        // 延后一帧：等 App 把 agentRef 接到 useAgentEvents 后再注入画布
        queueMicrotask(() => {
          agentRef.current.setPreviewHtml(mock.previewHtml)
          agentRef.current.setCanvasPages([{
            pageId: 'demo-preview',
            title: '商品详情预览',
            status: 'done',
            html: mock.previewHtml,
            path: 'demo/index.html',
            timestamp: Date.now(),
          }])
        })
      }
      return
    }
    setSessionsLoading(true)
    api.listSessions()
      .then(setSessions)
      .catch(err => showToast('error', errorToastMessage(err, '加载会话失败')))
      .finally(() => setSessionsLoading(false))
    api.listDesignLibraries()
      .then(setLibraries)
      .catch(err => showToast('error', errorToastMessage(err, '加载设计系统失败')))
    api.listDesignSkills()
      .then((list) => {
        setDesignSkills(list)
        knownDesignSkillIdsRef.current = new Set(list.map(s => s.id))
      })
      .catch(err => showToast('error', errorToastMessage(err, '加载设计 Skill 失败')))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 切换会话时：恢复该会话的设计系统 / 设计 Skill 选择 + 加载消息 + 画布
  useEffect(() => {
    setSelectedLibrary(currentSession?.designLibrary)
    setSelectedDesignSkill(currentSession?.designSkillId)
    if (!currentSession || isDemo) return
    const sessionId = currentSession.id
    const gen = bumpSessionLoadGen()
    setMessagesLoading(true)
    // 同会话乐观消息（首条发送刚创建会话）不要清空；切到其他会话则先清空
    setMessages(prev =>
      prev.length > 0 && prev.every(m => m.sessionId === sessionId) ? prev : [],
    )
    api.getMessages(sessionId)
      .then(msgs => {
        if (gen !== sessionLoadGenRef.current) return
        setMessages(prev => {
          if (msgs.length === 0) {
            // 服务端尚无消息时保留本地乐观气泡
            if (prev.length > 0 && prev.every(m => m.sessionId === sessionId)) return prev
            return msgs
          }
          // 运行中可能已有 live parts；与 transcript 合并，避免空/短快照抹掉流式内容
          if (prev.some(m => m.sessionId === sessionId && m.role === 'assistant' && m.parts.length > 0)) {
            return mergeMessages(prev, msgs)
          }
          return msgs
        })
      })
      .catch(err => {
        if (gen !== sessionLoadGenRef.current) return
        showToast('error', errorToastMessage(err, '加载消息失败'))
      })
      .finally(() => {
        if (gen === sessionLoadGenRef.current) setMessagesLoading(false)
      })
    void agentRef.current.restoreCanvasFromWorkspace(sessionId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSession?.id])

  // 会话状态变化时（running → idle/completed）重新拉取最终消息（草稿态跳过）
  useEffect(() => {
    if (!currentSession || isDemo || draftMode) return
    if (currentSession.status === 'running') return
    const sessionId = currentSession.id
    const gen = sessionLoadGenRef.current
    api.getMessages(sessionId)
      .then(msgs => {
        if (gen !== sessionLoadGenRef.current) return
        setMessages(msgs)
      })
      .catch(err => {
        if (gen !== sessionLoadGenRef.current) return
        showToast('error', errorToastMessage(err, '加载消息失败'))
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSession?.status, draftMode])

  // SSE 订阅：订阅前先核对权威状态，避免列表缓存的僵尸 running 挂起假流
  useEffect(() => {
    if (!currentSession || currentSession.status !== 'running' || isDemo) return
    let cancelled = false
    let unsubscribe: (() => void) | undefined
    let receivedFinish = false
    const sessionId = currentSession.id
    const genAtSubscribe = sessionLoadGenRef.current

    void api.getSession(sessionId).then(fresh => {
      if (cancelled || genAtSubscribe !== sessionLoadGenRef.current) return
      applySessionSnapshot(fresh)
      if (fresh.status !== 'running') {
        agentRef.current.setPendingQuestion(null)
        return
      }
      unsubscribe = api.subscribeEvents(
        fresh.id,
        event => {
          if (event.type === 'turn.finish') receivedFinish = true
          if (event.type === 'session_status') {
            const data = event.data as { session?: ChatSession }
            if (data.session && data.session.id === fresh.id) {
              applySessionSnapshot(data.session)
            }
          }
          agentRef.current.handleSSEEvent(event)
        },
        err => {
          console.error('SSE error:', err)
          // 断线 ≠ agent 已停；温和提示并拉权威快照
          showToast(
            'info',
            codeToastMessage('SSE_DISCONNECTED'),
            '后台可能仍在执行，正在同步状态…',
          )
          agentRef.current.setPendingQuestion(null)
          void api.getSession(fresh.id).then(s => {
            if (cancelled || genAtSubscribe !== sessionLoadGenRef.current) return
            applySessionSnapshot(s)
          }).catch(() => { /* ignore */ })
        },
        () => {
          if (receivedFinish) return
          api.getSession(fresh.id).then(s => {
            if (cancelled || genAtSubscribe !== sessionLoadGenRef.current) return
            applySessionSnapshot(s)
            if (s.status !== 'running') {
              agentRef.current.setPendingQuestion(null)
              void agentRef.current.restoreCanvasFromWorkspace(s.id)
            }
          }).catch(err => showToast('error', errorToastMessage(err, '同步会话状态失败')))
        },
      )
      // SSE 无 replay：订阅后立刻用 transcript 追平已错过的 message/part
      void api.getMessages(fresh.id).then(msgs => {
        if (cancelled || genAtSubscribe !== sessionLoadGenRef.current) return
        if (msgs.length === 0) return
        setMessages(prev => mergeMessages(prev, msgs))
      }).catch(() => { /* ignore — live stream 仍可继续 */ })
    }).catch(err => showToast('error', errorToastMessage(err, '同步会话状态失败')))

    return () => {
      cancelled = true
      unsubscribe?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSession?.id, currentSession?.status])

  /** 按会话持久化设计系统选择（无会话时仅记本地，创建会话后写入） */
  async function handleSelectLibrary(id: string | undefined) {
    setSelectedLibrary(id)
    if (!currentSession || isDemo) return
    try {
      const updated = await api.updateSession(currentSession.id, { designLibrary: id ?? null })
      setCurrentSession(updated)
      setSessions(prev => prev.map(s => s.id === updated.id ? updated : s))
    } catch (err) {
      showToast('error', errorToastMessage(err, '保存设计系统失败'))
    }
  }

  async function handleSelectDesignSkill(id: string | undefined) {
    setSelectedDesignSkill(id)
    if (!currentSession || isDemo) return
    try {
      const updated = await api.updateSession(currentSession.id, { designSkillId: id ?? null })
      setCurrentSession(updated)
      setSessions(prev => prev.map(s => s.id === updated.id ? updated : s))
    } catch (err) {
      showToast('error', errorToastMessage(err, '保存设计 Skill 失败'))
    }
  }

  async function refreshDesignSkills() {
    try {
      const list = await api.listDesignSkills()
      setDesignSkills(list)
      knownDesignSkillIdsRef.current = new Set(list.map(s => s.id))
    } catch (err) {
      showToast('error', errorToastMessage(err, '刷新设计 Skill 失败'))
    }
  }

  async function ensureSession(): Promise<ChatSession | null> {
    if (currentSession) return currentSession
    if (isDemo) return null
    try {
      // 仅在用户真正发消息时才创建会话并进入列表
      let session = await api.createSession()
      const patch: { designLibrary?: string; designSkillId?: string } = {}
      if (selectedLibrary) patch.designLibrary = selectedLibrary
      if (selectedDesignSkill) patch.designSkillId = selectedDesignSkill
      if (Object.keys(patch).length > 0) {
        session = await api.updateSession(session.id, patch)
      }
      setSessions(prev => [session, ...prev])
      setCurrentSession(session)
      setDraftMode(false)
      pushSessionRouteRef.current(session.id)
      return session
    } catch (err) {
      showToast('error', errorToastMessage(err, '创建会话失败，请稍后重试'))
      return null
    }
  }

  /** 进入空白草稿态：不调用 API，列表不新增项；首条消息发出时再 ensureSession */
  function enterDraftSession() {
    bumpSessionLoadGen()
    setDraftMode(true)
    setCurrentSession(null)
    setSelectedLibrary(undefined)
    setSelectedDesignSkill(undefined)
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
    if (currentSession?.status === 'running') {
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
        const runningId = currentSession?.status === 'running' ? currentSession.id : null
        // 先作废旧会话的 getMessages，再 stop，避免 idle 状态变更回灌旧消息
        bumpSessionLoadGen()
        if (runningId) {
          setStopping(true)
          try {
            await api.stopSession(runningId)
            setSessions(prev => prev.map(s =>
              s.id === runningId
                ? { ...s, status: 'idle', endedReason: 'user_stop', endedAt: Date.now() }
                : s,
            ))
            agentRef.current.setPendingQuestion(null)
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
      if (currentSession?.id === id) {
        setCurrentSession(null)
        setSelectedLibrary(undefined)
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
    setStopping(true)
    try {
      await api.stopSession(currentSession.id)
      applySessionSnapshot({
        ...currentSession,
        status: 'idle',
        endedReason: 'user_stop',
        endedAt: Date.now(),
        endedMessage: '已停止执行',
      })
      agentRef.current.setPendingQuestion(null)
      void agentRef.current.restoreCanvasFromWorkspace(currentSession.id)
      // 状态由 SessionStatusBanner 表达，避免与 toast 重复
    } catch (err) {
      showToast('error', errorToastMessage(err, '停止失败'))
    } finally {
      setStopping(false)
      setSending(false)
    }
  }

  async function handleSend(text: string, resourcePack?: string) {
    if (isDemo) {
      showToast('info', '演示模式下无法发送消息')
      return
    }

    // 创建 Skill 草稿：本轮结束后 diff 列表并自动选用新用户 skill
    if (isCreateDesignSkillDraft(text)) {
      knownDesignSkillIdsRef.current = new Set(designSkills.map(s => s.id))
      expectNewDesignSkillRef.current = true
    }

    const session = await ensureSession()
    if (!session) return

    // 运行中：每条独立排队（对标 OpenCode 多条 QUEUED），不合并
    if (session.status === 'running') {
      const tempId = `temp-steer-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      setMessages((prev) => [...prev, {
        id: tempId,
        sessionId: session.id,
        role: 'user' as const,
        text,
        createdAt: Date.now(),
        delivery: 'queued' as const,
      }])
      try {
        const { messageId } = await api.steerSession(session.id, text)
        setMessages((prev) => prev.map((m) => (
          m.id === tempId
            ? { ...m, id: messageId, delivery: 'queued' as const }
            : m
        )))
      } catch (err) {
        setMessages((prev) => prev.filter((m) => m.id !== tempId))
        showToast('error', errorToastMessage(err, '追加指令未能加入排队'))
        throw err
      }
      return
    }

    if (sending) return

    setSending(true)
    setCurrentSession({ ...session, status: 'running' })
    setSessions(prev => prev.map(s => s.id === session.id ? { ...s, status: 'running' } : s))

    const lib = resourcePack || selectedLibrary
    const skillId = selectedDesignSkill

    setMessages(prev => [...prev, {
      id: `temp-${Date.now()}`,
      sessionId: session.id,
      role: 'user',
      text,
      createdAt: Date.now(),
    }])

    try {
      const { userMessageId } = await api.sendMessage(session.id, text, lib, skillId)
      // 若 SSE 尚未到达，把乐观气泡换成权威 id；若已到达则只清掉残留 temp
      setMessages((prev) => {
        const withoutTemp = prev.filter((m) => !(m.role === 'user' && m.id.startsWith('temp-')))
        if (withoutTemp.some((m) => m.id === userMessageId)) return withoutTemp
        const temp = prev.find((m) => m.role === 'user' && m.id.startsWith('temp-'))
        if (temp && temp.role === 'user') {
          return [...withoutTemp, { ...temp, id: userMessageId }]
        }
        return withoutTemp
      })
      if (lib !== session.designLibrary || skillId !== session.designSkillId) {
        setCurrentSession(prev => prev
          ? { ...prev, designLibrary: lib, designSkillId: skillId, status: 'running' }
          : prev)
        setSessions(prev => prev.map(s => s.id === session.id
          ? { ...s, designLibrary: lib, designSkillId: skillId, status: 'running' }
          : s))
      }
    } catch (err) {
      setCurrentSession({ ...session, status: 'idle' })
      setSessions(prev => prev.map(s => s.id === session.id ? { ...s, status: 'idle' } : s))
      setMessages(prev => prev.filter(m => !m.id.startsWith('temp-')))
      if (err instanceof ApiError) {
        showToast('error', err.body?.message ?? err.message)
      } else {
        showToast('error', errorToastMessage(err, '发送失败，请检查网络后重试'))
      }
      throw err
    } finally {
      setSending(false)
    }
  }

  async function handleAnswer(answers: string[]) {
    if (!agentRef.current.getPendingQuestion() || !currentSession) return
    try {
      await api.answerQuestion(currentSession.id, answers)
      agentRef.current.setPendingQuestion(null)
    } catch (err) {
      showToast('error', errorToastMessage(err, '提交答案失败'))
    }
  }

  function handleSelectSession(s: ChatSession) {
    setDraftMode(false)
    setCurrentSession(s)
    setMobileSidebarOpenRef.current?.(false)
    pushSessionRouteRef.current(s.id)
    if (isDemo) {
      const mock = getMockData()
      // 演示：按会话切换示例消息（非当前会话用空消息，避免假共享）
      if (s.id === mock.sessions[0]?.id) {
        setMessages(mock.messages)
        agentRef.current.setPreviewHtml(mock.previewHtml)
        agentRef.current.setCanvasPages([{
          pageId: 'demo-preview',
          title: '商品详情预览',
          status: 'done',
          html: mock.previewHtml,
          path: 'demo/index.html',
          timestamp: Date.now(),
        }])
      } else {
        setMessages([])
        agentRef.current.clearCanvas()
      }
      return
    }
    // 用服务端权威状态覆盖列表缓存，避免僵尸 running 徽章
    void api.getSession(s.id).then(fresh => {
      setCurrentSession(fresh)
      setSessions(prev => prev.map(x => x.id === fresh.id ? fresh : x))
    }).catch(err => showToast('error', errorToastMessage(err, '刷新会话失败')))
  }

  return {
    sessions,
    sessionsLoading,
    currentSession,
    setCurrentSession,
    messages,
    setMessages,
    messagesLoading,
    libraries,
    selectedLibrary,
    setSelectedLibrary: handleSelectLibrary,
    designSkills,
    selectedDesignSkill,
    setSelectedDesignSkill: handleSelectDesignSkill,
    refreshDesignSkills,
    sending,
    stopping,
    draftMode,
    pendingConfirm,
    confirming,
    refreshSessions,
    refreshCurrentSession,
    handleAgentFinish,
    ensureSession,
    handleNewSession,
    handleDeleteSession,
    handleStopSession,
    handleSend,
    handleAnswer,
    handleSelectSession,
    handleConfirmAction,
    handleCancelConfirm,
  }
}
