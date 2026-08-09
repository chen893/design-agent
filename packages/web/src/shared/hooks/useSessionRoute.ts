import { useCallback, useEffect, useRef } from 'react'
import { api, ApiError } from '../api/client'
import type { ChatSession } from '../../types'
import { errorToastMessage } from '../lib/errors'
import { boundedExponentialDelay } from '../lib/retry'

export type SessionRouteFailureAction = 'not_found' | 'retry'

export function sessionRouteFailureAction(error: unknown): SessionRouteFailureAction {
  return error instanceof ApiError && error.status === 404 ? 'not_found' : 'retry'
}

export function sessionRouteRetryDelay(attempt: number): number {
  return boundedExponentialDelay(attempt)
}

/**
 * 基于 hash 的会话路由：#\/session\/:id
 *
 * 职责（SRP）：将 URL hash 与 currentSession 双向同步，不关心其他 UI 状态。
 */
export function useSessionRoute(opts: {
  isDemo: boolean
  setCurrentSession: (s: ChatSession | null) => void
  showToast: (type: 'error' | 'success' | 'info', message: string, detail?: string) => void
}) {
  const { isDemo, setCurrentSession, showToast } = opts
  const routeLoadRef = useRef(0)

  const pushSessionRoute = useCallback((sessionId: string) => {
    if (isDemo) return
    window.history.pushState(null, '', `#/session/${sessionId}`)
  }, [isDemo])

  useEffect(() => {
    if (isDemo) return

    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let retryAttempt = 0

    const clearRetry = () => {
      if (retryTimer) clearTimeout(retryTimer)
      retryTimer = undefined
    }

    const loadSessionFromHash = (isRetry = false) => {
      clearRetry()
      if (!isRetry) retryAttempt = 0
      const generation = ++routeLoadRef.current
      const match = window.location.hash.match(/^#\/session\/(.+)$/)
      if (!match) {
        setCurrentSession(null)
        return
      }
      const sid = match[1]
      api.getSession(sid)
        .then(s => {
          if (generation !== routeLoadRef.current) return
          retryAttempt = 0
          setCurrentSession(s)
        })
        .catch((err) => {
          if (generation !== routeLoadRef.current) return
          if (sessionRouteFailureAction(err) === 'not_found') {
            window.history.replaceState(null, '', window.location.pathname)
            setCurrentSession(null)
            retryAttempt = 0
            return
          }
          if (retryAttempt === 0) {
            showToast('error', errorToastMessage(err, '加载会话失败'))
          }
          const expectedHash = window.location.hash
          const delay = sessionRouteRetryDelay(retryAttempt)
          retryAttempt += 1
          retryTimer = setTimeout(() => {
            retryTimer = undefined
            if (
              generation !== routeLoadRef.current
              || window.location.hash !== expectedHash
            ) return
            loadSessionFromHash(true)
          }, delay)
        })
    }

    const handleRouteChange = () => loadSessionFromHash()

    handleRouteChange()
    // 同时监听 popstate 和 hashchange，确保手动修改 URL hash 也能触发同步
    window.addEventListener('popstate', handleRouteChange)
    window.addEventListener('hashchange', handleRouteChange)
    return () => {
      clearRetry()
      window.removeEventListener('popstate', handleRouteChange)
      window.removeEventListener('hashchange', handleRouteChange)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return { pushSessionRoute }
}
