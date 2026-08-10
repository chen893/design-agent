import { describe, expect, it } from 'vitest'
import type { RuntimeTurn } from '../src/runtime-records.js'
import {
  assertFinishTurnInput,
  reconciliationResultFor,
  toPublicTurn,
} from '../src/runtime-terminal-projection.js'

const runningTurn = (overrides: Partial<RuntimeTurn> = {}): RuntimeTurn => ({
  id: '00000000-0000-4000-8000-000000000001',
  sessionId: '00000000-0000-4000-8000-000000000002',
  admissionSeq: 1,
  requestId: 'request-1',
  intent: {
    type: 'prompt',
    task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' },
  },
  state: 'running',
  assistantMessageId: '00000000-0000-4000-8000-000000000003',
  recoveryMode: 'none',
  createdAt: 1,
  startedAt: 2,
  ...overrides,
})

describe('runtime terminal projection', () => {
  it('restarts interrupted work with context when no provider session exists', () => {
    expect(reconciliationResultFor(runningTurn())).toEqual({
      state: 'interrupted',
      recoveryMode: 'restart_with_context',
      resultReason: 'shutdown',
      summary: '服务重启，当前回合已中断',
    })
  })

  it('rejects a failure whose public reason does not match its kind', () => {
    expect(() => assertFinishTurnInput({
      state: 'failed',
      recoveryMode: 'restart_with_context',
      resultReason: 'start_failed',
      failure: { kind: 'agent_error', message: 'Agent failed' },
    })).toThrow('Failed turn result reason must match its failure kind')
  })

  it('projects only browser-safe turn fields', () => {
    expect(toPublicTurn(runningTurn({
      providerSessionId: 'provider-secret',
      traceId: '0'.repeat(32),
      rootSpanId: '0'.repeat(16),
    }))).toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      sessionId: '00000000-0000-4000-8000-000000000002',
      state: 'running',
      recoveryMode: 'none',
      createdAt: 1,
      startedAt: 2,
    })
  })
})
