import {
  PendingQuestionSchema,
  TurnIntentSchema,
  type ChatSession,
  type MessageOutcome,
  type QuestionAnswer,
  type PendingQuestion,
} from '@design-agent/shared'
import {
  RuntimeTurnFailureSchema,
  RuntimeTurnSchema,
  type RuntimeAnsweredQuestion,
  type RuntimeSessionRecord,
  type RuntimeTurn,
} from './runtime-records.js'
import type { QuestionRow, SessionRow, TurnRow } from './runtime-store-rows.js'
import { validateQuestionAnswers } from './runtime-store-policy.js'
import { TERMINAL_STATES } from './runtime-terminal-projection.js'

export function toRuntimeTurn(row: TurnRow): RuntimeTurn {
  return RuntimeTurnSchema.parse({
    id: row.id,
    sessionId: row.session_id,
    admissionSeq: row.admission_seq,
    ...(row.predecessor_turn_id ? { predecessorTurnId: row.predecessor_turn_id } : {}),
    requestId: row.request_id,
    intent: TurnIntentSchema.parse(JSON.parse(row.intent_json)),
    state: row.state,
    ...(row.stop_reason ? { stopReason: row.stop_reason } : {}),
    ...(row.user_message_id ? { userMessageId: row.user_message_id } : {}),
    assistantMessageId: row.assistant_message_id,
    ...(row.provider_session_id ? { providerSessionId: row.provider_session_id } : {}),
    ...(row.trace_id ? { traceId: row.trace_id } : {}),
    ...(row.root_span_id ? { rootSpanId: row.root_span_id } : {}),
    recoveryMode: row.recovery_mode,
    ...(row.failure_json
      ? { failure: RuntimeTurnFailureSchema.parse(JSON.parse(row.failure_json)) }
      : {}),
    ...(row.result_reason ? { resultReason: row.result_reason } : {}),
    createdAt: row.created_at,
    ...(row.started_at !== null ? { startedAt: row.started_at } : {}),
    ...(row.completed_at !== null ? { completedAt: row.completed_at } : {}),
  })
}

export function toPendingQuestion(row: QuestionRow): PendingQuestion {
  return PendingQuestionSchema.parse({
    id: row.id,
    sessionId: row.session_id,
    turnId: row.turn_id,
    items: JSON.parse(row.items_json),
    expiresAt: row.expires_at,
  })
}

export function toRuntimeAnsweredQuestion(row: QuestionRow): RuntimeAnsweredQuestion {
  if (row.status !== 'answered' || !row.answers_json) {
    throw new Error(`Question is not answered: ${row.id}`)
  }
  const question = toPendingQuestion(row)
  const answers = JSON.parse(row.answers_json) as unknown
  const orderedAnswers = validateQuestionAnswers(
    Array.isArray(answers) ? answers as QuestionAnswer[] : [],
    question.items,
  )
  if (!orderedAnswers) throw new Error(`Stored question answers are invalid: ${row.id}`)
  return {
    id: row.id,
    turnId: row.turn_id,
    items: question.items.map((item) => ({ id: item.id, question: item.question })),
    answers: question.items.map((item, index) => ({
      itemId: item.id,
      values: orderedAnswers[index]!,
    })),
  }
}

export function toRuntimeSessionRecord(row: SessionRow): RuntimeSessionRecord {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    workspacePath: row.workspace_path,
    ...(row.design_library_id ? { designLibrary: row.design_library_id } : {}),
    ...(row.design_skill_id ? { designSkillId: row.design_skill_id } : {}),
  }
}

export function publicSessionResult(row: TurnRow): ChatSession['lastResult'] {
  if (!TERMINAL_STATES.includes(row.state) || !row.result_reason || row.completed_at === null) {
    throw new Error(`Terminal session projection is incomplete: ${row.id}`)
  }
  const failure = row.failure_json
    ? RuntimeTurnFailureSchema.parse(JSON.parse(row.failure_json))
    : undefined
  const outcome: MessageOutcome = row.state === 'succeeded'
    ? 'ok'
    : row.state === 'failed'
      ? 'error'
      : 'aborted'
  return {
    outcome,
    reason: row.result_reason,
    ...(failure?.message ? { message: failure.message } : {}),
    completedAt: row.completed_at,
  }
}
