import { z } from 'zod'
import {
  RecoveryModeSchema,
  RUNTIME_PROTOCOL_LIMITS,
  RuntimeFailureKindSchema,
  SessionResultReasonSchema,
  TurnIntentSchema,
  type RecoveryMode,
  type RuntimeFailureKind,
  type SessionResultReason,
  type TurnIntent,
  type TurnState,
} from '@design-agent/shared'

export interface RuntimeSessionRecord {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  workspacePath: string
  designLibrary?: string
  designSkillId?: string
}

export interface RuntimeTurnFailure {
  kind: RuntimeFailureKind
  message: string
  detail?: string
}

export const RuntimeStopReasonSchema = z.enum([
  'user',
  'superseded',
  'shutdown',
  'question_timeout',
])
export type RuntimeStopReason = z.infer<typeof RuntimeStopReasonSchema>

export interface RuntimeTurn {
  id: string
  sessionId: string
  admissionSeq: number
  predecessorTurnId?: string
  requestId: string
  intent: TurnIntent
  state: TurnState
  stopReason?: RuntimeStopReason
  userMessageId?: string
  assistantMessageId: string
  providerSessionId?: string
  traceId?: string
  rootSpanId?: string
  recoveryMode: RecoveryMode
  failure?: RuntimeTurnFailure
  resultReason?: SessionResultReason
  createdAt: number
  startedAt?: number
  completedAt?: number
}

export const RuntimeTurnFailureSchema = z.object({
  kind: RuntimeFailureKindSchema,
  message: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.failureMessageCharacters),
  detail: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.failureDetailCharacters).optional(),
}).strict()

export const RuntimeTurnSchema: z.ZodType<RuntimeTurn> = z.object({
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  admissionSeq: z.number().int().positive(),
  predecessorTurnId: z.string().uuid().optional(),
  requestId: z.string().min(1),
  intent: TurnIntentSchema,
  state: z.enum([
    'queued',
    'starting',
    'running',
    'waiting_for_user',
    'stopping',
    'succeeded',
    'cancelled',
    'failed',
    'interrupted',
  ]),
  stopReason: RuntimeStopReasonSchema.optional(),
  userMessageId: z.string().uuid().optional(),
  assistantMessageId: z.string().uuid(),
  providerSessionId: z.string().min(1).optional(),
  traceId: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  rootSpanId: z.string().regex(/^[0-9a-f]{16}$/).optional(),
  recoveryMode: RecoveryModeSchema,
  failure: RuntimeTurnFailureSchema.optional(),
  resultReason: SessionResultReasonSchema.optional(),
  createdAt: z.number().int().nonnegative(),
  startedAt: z.number().int().nonnegative().optional(),
  completedAt: z.number().int().nonnegative().optional(),
}).strict().superRefine((turn, context) => {
  const active = turn.state === 'starting'
    || turn.state === 'running'
    || turn.state === 'waiting_for_user'
    || turn.state === 'stopping'
  const terminal = turn.state === 'succeeded'
    || turn.state === 'cancelled'
    || turn.state === 'failed'
    || turn.state === 'interrupted'

  if (turn.state === 'queued' && (turn.startedAt || turn.completedAt)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Queued turn has terminal timestamps' })
  }
  if ((active || terminal) && turn.startedAt === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Started turn is missing startedAt' })
  }
  if (terminal !== (turn.completedAt !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Terminal timestamp does not match state' })
  }
  if (terminal !== (turn.resultReason !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Terminal reason does not match state' })
  }
  if ((turn.state === 'failed') !== (turn.failure !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Failure does not match state' })
  }
  if ((turn.state === 'stopping') !== (turn.stopReason !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Stop reason does not match state' })
  }
  if (!terminal && turn.recoveryMode !== 'none') {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Non-terminal turn cannot recover' })
  }
  if ((turn.state === 'succeeded' || turn.state === 'cancelled') && turn.recoveryMode !== 'none') {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Completed turn cannot recover' })
  }
  if (turn.state === 'succeeded' && turn.resultReason !== 'success') {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Succeeded turn must use success reason' })
  }
  if (turn.state === 'cancelled' && turn.resultReason !== 'user_stop') {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Cancelled turn must use user_stop reason' })
  }
  if (turn.state === 'failed' && turn.resultReason !== turn.failure?.kind) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Failed turn reason must match failure kind' })
  }
})

export type RuntimeQuestionStatus = 'pending' | 'answered' | 'closed'

export interface RuntimeQuestionAnswer {
  itemId: string
  values: string[]
}

export interface RuntimeAnsweredQuestion {
  id: string
  turnId: string
  items: Array<{ id: string; question: string }>
  answers: RuntimeQuestionAnswer[]
}
