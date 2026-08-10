import {
  useEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react'
import { api } from '../shared/api/client.js'
import { codeToastMessage } from '../shared/lib/errors.js'
import type { ChatSession } from '../types.js'
import type { RuntimeConnection } from '../features/chat/run-status-presentation.js'
import type { SessionAgentApi, ToastShow } from './session-workspace-types.js'

const EVENT_RECONNECT_BASE_MS = 1_000
const EVENT_RECONNECT_MAX_MS = 10_000

type RuntimeBootstrapLoader = (
  sessionId: string,
  generation?: number,
  options?: { allowCursorRewind?: boolean; restartEvents?: boolean },
) => Promise<boolean>

export function runtimeReconnectDelay(attempt: number): number {
  return Math.min(
    EVENT_RECONNECT_BASE_MS * (2 ** attempt),
    EVENT_RECONNECT_MAX_MS,
  )
}

export function useRuntimeEventStream({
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
}: {
  eventSubscription: { sessionId: string; generation: number } | null
  isDemo: boolean
  loadRuntimeBootstrap: RuntimeBootstrapLoader
  showToast: ToastShow
  agentRef: MutableRefObject<SessionAgentApi>
  sessionLoadGenRef: MutableRefObject<number>
  currentSessionIdRef: MutableRefObject<string | null>
  activeTurnIdRef: MutableRefObject<string | null>
  eventCursorRef: MutableRefObject<number>
  setMessagesLoading: Dispatch<SetStateAction<boolean>>
  setRuntimeConnection: Dispatch<SetStateAction<RuntimeConnection>>
  setCurrentSession: Dispatch<SetStateAction<ChatSession | null>>
}) {
  useEffect(() => {
    if (!eventSubscription || isDemo) return
    let cancelled = false
    let unsubscribe: (() => void) | undefined
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    let reconnectAttempt = 0
    let disconnectToastShown = false
    const { sessionId, generation } = eventSubscription

    const isCurrent = () => !cancelled
      && generation === sessionLoadGenRef.current
      && currentSessionIdRef.current === sessionId

    const scheduleReconnect = () => {
      if (!isCurrent() || reconnectTimer) return
      const delay = runtimeReconnectDelay(reconnectAttempt)
      reconnectAttempt += 1
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined
        connect()
      }, delay)
    }

    const handleDisconnect = (error?: Error) => {
      if (!isCurrent()) return
      if (error) console.error('Runtime event connection error:', error)
      unsubscribe?.()
      unsubscribe = undefined
      setRuntimeConnection(navigator.onLine ? 'reconnecting' : 'offline')
      if (!disconnectToastShown) {
        disconnectToastShown = true
        showToast(
          'info',
          codeToastMessage('SSE_DISCONNECTED'),
          '后台可能仍在执行，正在从已确认的事件位置重连…',
        )
      }
      scheduleReconnect()
    }

    function connect() {
      if (!isCurrent()) return
      unsubscribe?.()
      setRuntimeConnection(reconnectAttempt > 0 ? 'reconnecting' : 'connecting')
      unsubscribe = api.subscribeEvents(
        sessionId,
        eventCursorRef.current,
        event => {
          if (!isCurrent()) return
          if (event.type === 'stream.reset') {
            unsubscribe?.()
            unsubscribe = undefined
            setMessagesLoading(true)
            void loadRuntimeBootstrap(sessionId, generation, {
              allowCursorRewind: true,
              restartEvents: true,
            })
              .catch((error) => {
                if (!isCurrent()) return
                console.error('Runtime bootstrap reset failed:', error)
                scheduleReconnect()
              })
              .finally(() => {
                if (isCurrent()) setMessagesLoading(false)
              })
            return
          }
          if (event.seq <= eventCursorRef.current) return
          if (event.seq !== eventCursorRef.current + 1) {
            handleDisconnect(new Error(
              `运行时事件序号不连续: expected=${eventCursorRef.current + 1} actual=${event.seq}`,
            ))
            return
          }
          agentRef.current.handleRuntimeEvent(event)
          eventCursorRef.current = event.seq
          if (
            event.type === 'message.upsert'
            && event.data.message.role === 'assistant'
            && event.turnId
          ) {
            activeTurnIdRef.current = event.turnId
            setCurrentSession(previous => previous?.id === sessionId
              ? { ...previous, activity: 'running' }
              : previous)
          }
        },
        handleDisconnect,
        () => {
          if (!isCurrent()) return
          setRuntimeConnection('connected')
          if (reconnectAttempt > 0) {
            showToast('info', codeToastMessage('SSE_RECONNECT'))
          }
          reconnectAttempt = 0
          disconnectToastShown = false
        },
      )
    }

    connect()

    return () => {
      cancelled = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      unsubscribe?.()
    }
  }, [
    agentRef,
    activeTurnIdRef,
    currentSessionIdRef,
    eventCursorRef,
    eventSubscription,
    isDemo,
    loadRuntimeBootstrap,
    sessionLoadGenRef,
    setCurrentSession,
    setMessagesLoading,
    setRuntimeConnection,
    showToast,
  ])
}
