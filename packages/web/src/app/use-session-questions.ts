import { useCallback, type MutableRefObject } from 'react'
import { api } from '../shared/api/client.js'
import { errorToastMessage } from '../shared/lib/errors.js'
import type { ChatSession, QuestionAnswer } from '../types.js'
import type { SessionAgentApi, ToastShow } from './session-workspace-types.js'

export function useSessionQuestions({
  currentSession,
  currentSessionIdRef,
  agentRef,
  showToast,
}: {
  currentSession: ChatSession | null
  currentSessionIdRef: MutableRefObject<string | null>
  agentRef: MutableRefObject<SessionAgentApi>
  showToast: ToastShow
}) {
  const handleAnswer = useCallback(async (answers: QuestionAnswer[]) => {
    const question = agentRef.current.getPendingQuestion()
    if (!question || !currentSession) return
    const sessionId = currentSession.id
    try {
      await api.answerQuestion(sessionId, question.id, answers)
      if (currentSessionIdRef.current === sessionId) {
        agentRef.current.setPendingQuestion(null)
      }
    } catch (error) {
      if (currentSessionIdRef.current === sessionId) {
        showToast('error', errorToastMessage(error, '提交答案失败'))
      }
      throw error
    }
  }, [agentRef, currentSession, currentSessionIdRef, showToast])

  const handleCancelQuestion = useCallback(async () => {
    const question = agentRef.current.getPendingQuestion()
    if (!question || !currentSession) return
    const sessionId = currentSession.id
    try {
      await api.cancelQuestion(sessionId, question.id)
      if (currentSessionIdRef.current === sessionId) {
        agentRef.current.setPendingQuestion(null)
      }
    } catch (error) {
      if (currentSessionIdRef.current === sessionId) {
        showToast('error', errorToastMessage(error, '取消问题失败'))
      }
      throw error
    }
  }, [agentRef, currentSession, currentSessionIdRef, showToast])

  return { handleAnswer, handleCancelQuestion }
}
