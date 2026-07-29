import { useCallback, useEffect, useRef } from 'react'
import { api, ApiError } from '../api/client'
import type { ChatSession } from '../../types'
import { errorToastMessage } from '../lib/errors'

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

    const loadSessionFromHash = () => {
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
          setCurrentSession(s)
        })
        .catch((err) => {
          if (generation !== routeLoadRef.current) return
          window.history.replaceState(null, '', window.location.pathname)
          setCurrentSession(null)
          if (!(err instanceof ApiError && err.status === 404)) {
            showToast('error', errorToastMessage(err, '加载会话失败'))
          }
        })
    }

    loadSessionFromHash()
    // 同时监听 popstate 和 hashchange，确保手动修改 URL hash 也能触发同步
    window.addEventListener('popstate', loadSessionFromHash)
    window.addEventListener('hashchange', loadSessionFromHash)
    return () => {
      window.removeEventListener('popstate', loadSessionFromHash)
      window.removeEventListener('hashchange', loadSessionFromHash)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return { pushSessionRoute }
}
