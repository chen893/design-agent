import { describe, expect, it } from 'vitest'
import {
  ChatSessionSchema,
  PendingQuestionSchema,
  TurnSchema,
} from '@design-agent/shared'

const SESSION_ID = '00000000-0000-4000-8000-000000000001'
const TURN_ID = '00000000-0000-4000-8000-000000000002'

describe('public runtime schemas', () => {
  it('rejects server-owned session paths and provider identity', () => {
    const parsed = ChatSessionSchema.safeParse({
      id: SESSION_ID,
      title: 'Public session',
      activity: 'idle',
      createdAt: 100,
      updatedAt: 100,
      workspacePath: '/private/workspace',
      claudeSessionId: 'provider-session',
    })

    expect(parsed.success).toBe(false)
  })

  it('rejects request intent, provider identity, and internal failure detail on a public turn', () => {
    const parsed = TurnSchema.safeParse({
      id: TURN_ID,
      sessionId: SESSION_ID,
      state: 'failed',
      recoveryMode: 'resume',
      createdAt: 100,
      startedAt: 101,
      completedAt: 102,
      requestId: 'request-1',
      intent: { type: 'prompt' },
      providerSessionId: 'provider-session',
      failure: {
        kind: 'provider_error',
        message: 'Provider request failed',
        detail: 'request_id=private-provider-id',
      },
    })

    expect(parsed.success).toBe(false)
  })

  it('rejects the removed question version field', () => {
    const parsed = PendingQuestionSchema.safeParse({
      id: '00000000-0000-4000-8000-000000000003',
      sessionId: SESSION_ID,
      turnId: TURN_ID,
      items: [{
        id: '00000000-0000-4000-8000-000000000004',
        question: 'Choose one',
        options: [{ label: 'A' }],
      }],
      expiresAt: 200,
      version: 1,
    })

    expect(parsed.success).toBe(false)
  })
})
