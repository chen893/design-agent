import type { ChatSession, Message } from '../../types'

const RESUME_PROMPT =
  '继续完成上一轮因系统异常而中断的任务。先检查工作区已有内容，从中断处继续，不要重复已完成的步骤。'
const FALLBACK_PROMPT = '继续完成上一轮未完成的任务。'

export function recoveryPromptForSession(
  session: ChatSession,
  messages: readonly Message[],
): string {
  if (session.claudeSessionId) return RESUME_PROMPT
  const latestUserMessage = [...messages].reverse().find((message) => message.role === 'user')
  return latestUserMessage?.role === 'user' ? latestUserMessage.text : FALLBACK_PROMPT
}

export async function retryInterruptedSession({
  session,
  messages,
  resourcePack,
  onDismiss,
  onFailure,
  onSend,
}: {
  session: ChatSession
  messages: readonly Message[]
  resourcePack?: string
  onDismiss: () => void
  onFailure: () => void
  onSend: (text: string, resourcePack?: string) => void | Promise<void>
}): Promise<boolean> {
  onDismiss()
  try {
    await onSend(recoveryPromptForSession(session, messages), resourcePack)
    return true
  } catch {
    onFailure()
    return false
  }
}
