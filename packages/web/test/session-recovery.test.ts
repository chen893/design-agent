import { describe, expect, it, vi } from 'vitest'
import type { ChatSession, Message } from '../src/types'
import {
  recoveryPromptForSession,
  retryInterruptedSession,
} from '../src/features/chat/sessionRecovery'

function session(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'session-1',
    title: 'Test',
    status: 'error',
    mode: 'design',
    createdAt: 1,
    updatedAt: 2,
    workspacePath: '/tmp/session-1',
    endedReason: 'api_error',
    ...overrides,
  }
}

function userMessage(text: string, createdAt: number): Message {
  return {
    id: `user-${createdAt}`,
    sessionId: 'session-1',
    role: 'user',
    text,
    createdAt,
  }
}

describe('session recovery', () => {
  it('sends a resume instruction for a resumable Claude session', async () => {
    const onSend = vi.fn(async () => {})
    const onDismiss = vi.fn()
    const onFailure = vi.fn()

    const started = await retryInterruptedSession({
      session: session({ claudeSessionId: 'claude-1' }),
      messages: [userMessage('original request', 1)],
      resourcePack: 'library-1',
      onDismiss,
      onFailure,
      onSend,
    })

    expect(started).toBe(true)
    expect(onDismiss).toHaveBeenCalledOnce()
    expect(onFailure).not.toHaveBeenCalled()
    expect(onSend).toHaveBeenCalledWith(
      expect.stringContaining('从中断处继续'),
      'library-1',
    )
  })

  it('replays the latest user instruction when no Claude session can resume', () => {
    expect(recoveryPromptForSession(session(), [
      userMessage('first request', 1),
      userMessage('latest request', 2),
    ])).toBe('latest request')
  })

  it('restores the banner when starting the recovery turn fails', async () => {
    const onFailure = vi.fn()
    const started = await retryInterruptedSession({
      session: session({ claudeSessionId: 'claude-1' }),
      messages: [],
      onDismiss: vi.fn(),
      onFailure,
      onSend: vi.fn(async () => { throw new Error('network') }),
    })

    expect(started).toBe(false)
    expect(onFailure).toHaveBeenCalledOnce()
  })
})
