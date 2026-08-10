import {
  TurnSchema,
  type MessageOutcome,
  type RecoveryMode,
  type SessionResultReason,
  type Turn,
  type TurnState,
} from '@design-agent/shared'
import {
  RuntimeTurnFailureSchema,
  type RuntimeTurn,
} from './runtime-records.js'
import {
  publicRuntimeFailureMessage,
  recoveryModeForResult,
} from './runtime-terminal-policy.js'

export const ACTIVE_STATES: readonly TurnState[] = [
  'starting',
  'running',
  'waiting_for_user',
  'stopping',
]

export const TERMINAL_STATES: readonly TurnState[] = [
  'succeeded',
  'cancelled',
  'failed',
  'interrupted',
]

export interface FinishTurnInput {
  state: Extract<TurnState, 'succeeded' | 'cancelled' | 'failed' | 'interrupted'>
  providerSessionId?: string | null
  recoveryMode: RecoveryMode
  resultReason: SessionResultReason
  summary?: string
  failure?: RuntimeTurn['failure']
}

export function reconciliationResultFor(turn: RuntimeTurn): FinishTurnInput {
  const reason = turn.stopReason ?? 'shutdown'
  if (reason === 'user') {
    return {
      state: 'cancelled',
      recoveryMode: recoveryModeForResult({ state: 'cancelled' }),
      resultReason: 'user_stop',
    }
  }
  if (reason === 'question_timeout') {
    return {
      state: 'failed',
      recoveryMode: recoveryModeForResult({
        state: 'failed',
        providerSessionId: turn.providerSessionId,
        failureKind: 'question_timeout',
      }),
      resultReason: 'question_timeout',
      failure: {
        kind: 'question_timeout',
        message: publicRuntimeFailureMessage('question_timeout'),
      },
    }
  }
  return {
    state: 'interrupted',
    recoveryMode: recoveryModeForResult({
      state: 'interrupted',
      providerSessionId: turn.providerSessionId,
    }),
    resultReason: reason,
    ...(reason === 'shutdown' ? { summary: '服务重启，当前回合已中断' } : {}),
  }
}

export function outcomeForState(state: FinishTurnInput['state']): MessageOutcome {
  if (state === 'succeeded') return 'ok'
  if (state === 'failed') return 'error'
  return 'aborted'
}

export function toPublicTurn(turn: RuntimeTurn): Turn {
  const base = {
    id: turn.id,
    sessionId: turn.sessionId,
    state: turn.state,
    recoveryMode: turn.recoveryMode,
    createdAt: turn.createdAt,
  }
  if (turn.state === 'queued') return TurnSchema.parse(base)
  if (turn.startedAt === undefined) throw new Error(`Started turn is missing startedAt: ${turn.id}`)
  const started = { ...base, startedAt: turn.startedAt }
  if (ACTIVE_STATES.includes(turn.state)) return TurnSchema.parse(started)
  if (turn.completedAt === undefined) {
    throw new Error(`Terminal turn is missing completedAt: ${turn.id}`)
  }
  const terminal = { ...started, completedAt: turn.completedAt }
  if (turn.state !== 'failed') return TurnSchema.parse(terminal)
  if (!turn.failure) throw new Error(`Failed turn is missing failure: ${turn.id}`)
  return TurnSchema.parse({
    ...terminal,
    failure: { kind: turn.failure.kind, message: turn.failure.message },
  })
}

export function assertFinishTurnInput(input: FinishTurnInput): void {
  if (input.state === 'succeeded') {
    if (input.resultReason !== 'success' || input.recoveryMode !== 'none' || input.failure) {
      throw new Error('Succeeded turns require success, no recovery, and no failure')
    }
    return
  }
  if (input.state === 'cancelled') {
    if (input.resultReason !== 'user_stop' || input.recoveryMode !== 'none' || input.failure) {
      throw new Error('Cancelled turns require user_stop, no recovery, and no failure')
    }
    return
  }
  if (input.state === 'failed') {
    const failure = RuntimeTurnFailureSchema.parse(input.failure)
    if (input.resultReason !== failure.kind) {
      throw new Error('Failed turn result reason must match its failure kind')
    }
    return
  }
  if (
    input.failure
    || (input.resultReason !== 'shutdown'
      && input.resultReason !== 'superseded'
      && input.resultReason !== 'interrupted')
    || (input.recoveryMode !== 'resume' && input.recoveryMode !== 'restart_with_context')
  ) {
    throw new Error('Interrupted turn result is inconsistent')
  }
}

export function monotonicTimestamp(...floors: Array<number | undefined>): number {
  return Math.max(Date.now(), ...floors.filter((value): value is number => value !== undefined))
}
