import { useCallback, useEffect } from 'react'
import { api } from '../api/client'
import type { ChatSession } from '../../types'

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
  const { isDemo, setCurrentSession } = opts

  const pushSessionRoute = useCallback((sessionId: string) => {
    if (isDemo) return
    window.history.pushState(null, '', `#/session/${sessionId}`)
  }, [isDemo])

  useEffect(() => {
    if (isDemo) return

    const loadSessionFromHash = () => {
      const match = window.location.hash.match(/^#\/session\/(.+)$/)
      if (!match) {
        setCurrentSession(null)
        return
      }
      const sid = match[1]
      api.getSession(sid)
        .then(s => setCurrentSession(s))
        .catch(() => {
          // hash 指向不存在的会话，静默清理
          window.history.replaceState(null, '', window.location.pathname)
          setCurrentSession(null)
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
