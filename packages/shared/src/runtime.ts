import { z } from 'zod'
import { MessageSchema } from './message.js'
import { ChatSessionSchema } from './session.js'
import {
  AskUserQuestionItemWithIdSchema,
  ActiveRunStatusSchema,
  SSEEventSchema,
  type SSEEvent,
} from './sse.js'
import { RUNTIME_PROTOCOL_LIMITS } from './runtime-limits.js'
import { CanvasAttachmentListSchema } from './canvas.js'
import {
  CanvasFrameSchema,
  CanvasGenerationBatchSchema,
  CanvasSectionSchema,
} from './canvas.js'

export const TaskSpecSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('design'),
    prompt: z.string().trim().min(1),
    skillId: z.string().trim().min(1),
    designLibraryId: z.string().trim().min(1).optional(),
    canvasAttachments: CanvasAttachmentListSchema.optional(),
  }).strict(),
  z.object({
    kind: z.literal('skill_authoring'),
    prompt: z.string().trim().min(1),
  }).strict(),
])
export type TaskSpec = z.infer<typeof TaskSpecSchema>

export const TurnIntentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('prompt'), task: TaskSpecSchema }).strict(),
  z.object({
    type: z.literal('steer'),
    text: z.string().trim().min(1),
    canvasAttachments: CanvasAttachmentListSchema.optional(),
  }).strict(),
  z.object({ type: z.literal('recover'), sourceTurnId: z.string().uuid() }).strict(),
])
export type TurnIntent = z.infer<typeof TurnIntentSchema>

export const TurnStateSchema = z.enum([
  'queued',
  'starting',
  'running',
  'waiting_for_user',
  'stopping',
  'succeeded',
  'cancelled',
  'failed',
  'interrupted',
])
export type TurnState = z.infer<typeof TurnStateSchema>

export const RecoveryModeSchema = z.enum([
  'resume',
  'restart_with_context',
  'requires_user_input',
  'none',
])
export type RecoveryMode = z.infer<typeof RecoveryModeSchema>

export const RuntimeFailureKindSchema = z.enum([
  'tool_loop',
  'api_error',
  'provider_error',
  'max_turns',
  'max_budget',
  'structured_output',
  'control_stream',
  'question_timeout',
  'watchdog',
  'agent_error',
  'completion_incomplete',
  'start_failed',
])
export type RuntimeFailureKind = z.infer<typeof RuntimeFailureKindSchema>

/** Browser-safe failure. Provider diagnostics are intentionally not representable. */
export const TurnFailureSchema = z.object({
  kind: RuntimeFailureKindSchema,
  message: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.failureMessageCharacters),
}).strict()
export type TurnFailure = z.infer<typeof TurnFailureSchema>

const PublicTurnBaseSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  createdAt: z.number().int().nonnegative(),
})

const QueuedTurnSchema = PublicTurnBaseSchema.extend({
  state: z.literal('queued'),
  recoveryMode: z.literal('none'),
}).strict()

const ActiveTurnSchema = PublicTurnBaseSchema.extend({
  state: z.enum(['starting', 'running', 'waiting_for_user', 'stopping']),
  recoveryMode: z.literal('none'),
  startedAt: z.number().int().nonnegative(),
}).strict()

const SucceededTurnSchema = PublicTurnBaseSchema.extend({
  state: z.literal('succeeded'),
  recoveryMode: z.literal('none'),
  startedAt: z.number().int().nonnegative(),
  completedAt: z.number().int().nonnegative(),
}).strict()

const CancelledTurnSchema = PublicTurnBaseSchema.extend({
  state: z.literal('cancelled'),
  recoveryMode: z.literal('none'),
  startedAt: z.number().int().nonnegative(),
  completedAt: z.number().int().nonnegative(),
}).strict()

const FailedTurnSchema = PublicTurnBaseSchema.extend({
  state: z.literal('failed'),
  recoveryMode: RecoveryModeSchema,
  failure: TurnFailureSchema,
  startedAt: z.number().int().nonnegative(),
  completedAt: z.number().int().nonnegative(),
}).strict()

const InterruptedTurnSchema = PublicTurnBaseSchema.extend({
  state: z.literal('interrupted'),
  recoveryMode: RecoveryModeSchema,
  startedAt: z.number().int().nonnegative(),
  completedAt: z.number().int().nonnegative(),
}).strict()

export const TurnSchema = z.discriminatedUnion('state', [
  QueuedTurnSchema,
  ActiveTurnSchema,
  SucceededTurnSchema,
  CancelledTurnSchema,
  FailedTurnSchema,
  InterruptedTurnSchema,
])
export type Turn = z.infer<typeof TurnSchema>

export const PendingQuestionSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  turnId: z.string().uuid(),
  items: z.array(AskUserQuestionItemWithIdSchema)
    .min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.questionItems),
  expiresAt: z.number().int().nonnegative(),
}).strict()
export type PendingQuestion = z.infer<typeof PendingQuestionSchema>

export const QuestionAnswerSchema = z.object({
  itemId: z.string().uuid(),
  values: z.array(z.string().trim().min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.answerValueCharacters))
    .min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.answerValuesPerQuestion),
}).strict()
export type QuestionAnswer = z.infer<typeof QuestionAnswerSchema>

export const QuestionAnswerSubmissionSchema = z.object({
  answers: z.array(QuestionAnswerSchema)
    .min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.questionAnswers),
}).strict()

export type RuntimeEvent = SSEEvent extends infer Event
  ? Event extends { type: string; data: unknown }
    ? Event & {
        seq: number
        sessionId: string
        turnId?: string
        occurredAt: number
      }
    : never
  : never

const RuntimeEventEnvelopeSchema = z.object({
  seq: z.number().int().positive(),
  sessionId: z.string().uuid(),
  turnId: z.string().uuid().optional(),
  occurredAt: z.number().int().nonnegative(),
  type: z.string(),
  data: z.unknown(),
}).strict()

const SESSION_SCOPED_EVENT_TYPES = new Set<SSEEvent['type']>([
  'canvas.frame.upsert',
  'canvas.frame.remove',
  'canvas.section.upsert',
  'canvas.section.remove',
  'canvas.generation.upsert',
])

export const RuntimeEventSchema = RuntimeEventEnvelopeSchema.transform((envelope, context) => {
  const parsed = SSEEventSchema.safeParse({ type: envelope.type, data: envelope.data })
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      context.addIssue({
        code: 'custom',
        path: issue.path,
        message: issue.message,
      })
    }
    return z.NEVER
  }
  if (!envelope.turnId && !SESSION_SCOPED_EVENT_TYPES.has(parsed.data.type)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['turnId'],
      message: `${parsed.data.type} requires a turnId`,
    })
    return z.NEVER
  }
  return { ...envelope, ...parsed.data } as RuntimeEvent
})

export const StreamControlFrameSchema = z.object({
  type: z.literal('stream.reset'),
  data: z.object({
    reason: z.enum(['cursor_expired', 'cursor_ahead', 'invalid_cursor']),
    cursor: z.number().int().nonnegative(),
  }).strict(),
  sessionId: z.string().uuid(),
  occurredAt: z.number().int().nonnegative(),
}).strict()
export type StreamControlFrame = z.infer<typeof StreamControlFrameSchema>
export const RuntimeStreamFrameSchema = z.union([
  RuntimeEventSchema,
  StreamControlFrameSchema,
])
export type RuntimeStreamFrame = RuntimeEvent | StreamControlFrame

/** Native EventSource listens by wire name; runtime `error` avoids the reserved transport event. */
export const RUNTIME_STREAM_WIRE_EVENT_NAMES = {
  'message.upsert': 'message.upsert',
  'part.upsert': 'part.upsert',
  'part.delta': 'part.delta',
  'turn.finish': 'turn.finish',
  ask_user_question: 'ask_user_question',
  'ask_user_question.closed': 'ask_user_question.closed',
  'canvas.frame.upsert': 'canvas.frame.upsert',
  'canvas.frame.remove': 'canvas.frame.remove',
  'canvas.section.upsert': 'canvas.section.upsert',
  'canvas.section.remove': 'canvas.section.remove',
  'canvas.generation.upsert': 'canvas.generation.upsert',
  'run.status': 'run.status',
  error: 'runtime.error',
  'stream.reset': 'stream.reset',
} as const satisfies Record<RuntimeStreamFrame['type'], string>

export const RUNTIME_STREAM_WIRE_EVENTS = Object.values(RUNTIME_STREAM_WIRE_EVENT_NAMES)

export const SessionBootstrapSchema = z.object({
  session: ChatSessionSchema,
  turns: z.array(TurnSchema),
  messages: z.array(MessageSchema),
  pendingQuestion: PendingQuestionSchema.optional(),
  runStatus: ActiveRunStatusSchema.optional(),
  canvasFrames: z.array(CanvasFrameSchema),
  canvasSections: z.array(CanvasSectionSchema),
  canvasGenerations: z.array(CanvasGenerationBatchSchema),
  cursor: z.number().int().nonnegative(),
}).strict()
export type SessionBootstrap = z.infer<typeof SessionBootstrapSchema>

export const ChatSessionListSchema = z.array(ChatSessionSchema)

export const SubmitTurnResponseSchema = z.object({
  turn: TurnSchema,
  admitted: z.boolean(),
  session: ChatSessionSchema,
}).strict()
export type SubmitTurnResponse = z.infer<typeof SubmitTurnResponseSchema>

export const OkResponseSchema = z.object({ ok: z.boolean() }).strict()
export const WorkspaceFilesResponseSchema = z.object({
  files: z.array(z.string()),
  truncated: z.boolean(),
}).strict()
