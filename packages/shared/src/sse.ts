import { z } from 'zod'
import { MessageOutcomeSchema } from './session.js'
import { AgentPartSchema, MessageSchema, PartSchema } from './message.js'
import { AppErrorBodySchema, ToolErrorBodySchema } from './errors.js'
import { DesignDeviceTypeSchema, DesignPreviewFrameSchema } from './host-contract.js'
import { RUNTIME_PROTOCOL_LIMITS } from './runtime-limits.js'
import {
  CanvasFrameSchema,
  CanvasGenerationBatchSchema,
  CanvasSectionSchema,
} from './canvas.js'

export type { DesignDeviceType } from './host-contract.js'

const SHA256_HEX_RE = /^[a-f0-9]{64}$/
export const CanvasProjectRevisionSchema = z.string().regex(SHA256_HEX_RE)
export type CanvasProjectRevision = z.infer<typeof CanvasProjectRevisionSchema>

/** Agent-owned canvas discovery input. This type never crosses the HTTP boundary directly. */
export const PageGeneratingDataSchema = z.object({
  pageId: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasPageIdCharacters),
  title: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasTitleCharacters),
  description: z.string().max(RUNTIME_PROTOCOL_LIMITS.canvasDescriptionCharacters).optional(),
  path: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasPathCharacters).optional(),
  deviceType: DesignDeviceTypeSchema.optional(),
  previewFrame: DesignPreviewFrameSchema.optional(),
}).strict()
export type PageGeneratingData = z.infer<typeof PageGeneratingDataSchema>

/** Agent-owned canvas completion input. Server derives the public content URL. */
export const PageGeneratedDataSchema = z.object({
  pageId: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasPageIdCharacters),
  path: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasPathCharacters),
  title: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasTitleCharacters),
  revision: CanvasProjectRevisionSchema,
  deviceType: DesignDeviceTypeSchema.optional(),
  previewFrame: DesignPreviewFrameSchema.optional(),
}).strict()
export type PageGeneratedData = z.infer<typeof PageGeneratedDataSchema>

export const AskUserQuestionOptionSchema = z.object({
  label: z.string().trim().min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.questionOptionLabelCharacters),
  description: z.string().trim().min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.questionOptionDescriptionCharacters)
    .optional(),
  preview: z.string()
    .max(RUNTIME_PROTOCOL_LIMITS.questionOptionPreviewCharacters)
    .optional(),
}).strict()
export type AskUserQuestionOption = z.infer<typeof AskUserQuestionOptionSchema>

export const AskUserQuestionItemSchema = z.object({
  question: z.string().trim().min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.questionTextCharacters),
  header: z.string().trim().min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.questionHeaderCharacters)
    .optional(),
  multiSelect: z.boolean().optional(),
  options: z.array(AskUserQuestionOptionSchema)
    .min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.questionOptionsPerItem),
}).strict()
export type AskUserQuestionItem = z.infer<typeof AskUserQuestionItemSchema>

export const AskUserQuestionItemsSchema = z.array(AskUserQuestionItemSchema)
  .min(1)
  .max(RUNTIME_PROTOCOL_LIMITS.questionItems)

export const AskUserQuestionCloseReasonSchema = z.enum([
  'answered',
  'cancelled',
  'timeout',
  'superseded',
])
export type AskUserQuestionCloseReason = z.infer<typeof AskUserQuestionCloseReasonSchema>

export const DesignLibrarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  thumbnailUrl: z.string().min(1).optional(),
  prefix: z.string(),
}).strict()
export type DesignLibrary = z.infer<typeof DesignLibrarySchema>
export const DesignLibraryListSchema = z.array(DesignLibrarySchema)

export const AskUserQuestionItemWithIdSchema = AskUserQuestionItemSchema.extend({
  id: z.string().uuid(),
}).strict()

const MessageUpsertEventSchema = z.object({
  type: z.literal('message.upsert'),
  data: z.object({ message: MessageSchema }).strict(),
}).strict()

const PartUpsertEventSchema = z.object({
  type: z.literal('part.upsert'),
  data: z.object({
    messageId: z.string().uuid(),
    part: PartSchema,
  }).strict(),
}).strict()

const AgentPartUpsertEventSchema = z.object({
  type: z.literal('part.upsert'),
  data: z.object({
    messageId: z.string().uuid(),
    part: AgentPartSchema,
  }).strict(),
}).strict()

const PartDeltaEventSchema = z.object({
  type: z.literal('part.delta'),
  data: z.object({
    messageId: z.string().uuid(),
    partId: z.string().min(1),
    field: z.enum(['text', 'reasoning']),
    delta: z.string(),
  }).strict(),
}).strict()

const TurnFinishEventSchema = z.object({
  type: z.literal('turn.finish'),
  data: z.object({
    messageId: z.string().uuid(),
    summary: z.string().max(RUNTIME_PROTOCOL_LIMITS.summaryCharacters).optional(),
    outcome: MessageOutcomeSchema,
    continued: z.boolean().optional(),
  }).strict(),
}).strict()

const AskUserQuestionEventSchema = z.object({
  type: z.literal('ask_user_question'),
  data: z.object({
    questionId: z.string().uuid(),
    questions: z.array(AskUserQuestionItemWithIdSchema)
      .min(1)
      .max(RUNTIME_PROTOCOL_LIMITS.questionItems),
    expiresAt: z.number().int().nonnegative(),
  }).strict(),
}).strict()

const AskUserQuestionClosedEventSchema = z.object({
  type: z.literal('ask_user_question.closed'),
  data: z.object({
    questionId: z.string().uuid(),
    reason: AskUserQuestionCloseReasonSchema,
  }).strict(),
}).strict()

const CanvasFrameUpsertEventSchema = z.object({
  type: z.literal('canvas.frame.upsert'),
  data: z.object({ frame: CanvasFrameSchema }).strict(),
}).strict()

const CanvasFrameRemoveEventSchema = z.object({
  type: z.literal('canvas.frame.remove'),
  data: z.object({ frameId: z.string().uuid() }).strict(),
}).strict()

const CanvasSectionUpsertEventSchema = z.object({
  type: z.literal('canvas.section.upsert'),
  data: z.object({ section: CanvasSectionSchema }).strict(),
}).strict()

const CanvasSectionRemoveEventSchema = z.object({
  type: z.literal('canvas.section.remove'),
  data: z.object({ sectionId: z.string().uuid() }).strict(),
}).strict()

const CanvasGenerationUpsertEventSchema = z.object({
  type: z.literal('canvas.generation.upsert'),
  data: z.object({ generation: CanvasGenerationBatchSchema }).strict(),
}).strict()

const ErrorEventSchema = z.object({
  type: z.literal('error'),
  data: z.discriminatedUnion('scope', [
    z.object({
      scope: z.literal('tool'),
      toolUseId: z.string().min(1),
      error: ToolErrorBodySchema,
    }).strict(),
    z.object({
      scope: z.literal('run'),
      error: AppErrorBodySchema,
    }).strict(),
  ]),
}).strict()

export const RunPhaseSchema = z.enum([
  'connecting',
  'requesting',
  'thinking',
  'generating',
  'tool_running',
  'retrying',
  'waiting_for_user',
  'stalled',
])
export type RunPhase = z.infer<typeof RunPhaseSchema>

export const RunHealthSchema = z.enum(['healthy', 'degraded', 'stalled'])
export type RunHealth = z.infer<typeof RunHealthSchema>

export const RunRetryReasonSchema = z.enum([
  'connection',
  'timeout',
  'rate_limit',
  'overloaded',
  'server_error',
  'unknown',
])
export type RunRetryReason = z.infer<typeof RunRetryReasonSchema>

export const RunStatusDataSchema = z.object({
  phase: RunPhaseSchema,
  health: RunHealthSchema,
  lastTransportAt: z.number().int().nonnegative(),
  lastProgressAt: z.number().int().nonnegative(),
  retry: z.object({
    attempt: z.number().int().positive(),
    maxRetries: z.number().int().positive(),
    retryAt: z.number().int().nonnegative(),
    reason: RunRetryReasonSchema,
    status: z.number().int().min(100).max(599).optional(),
  }).strict().optional(),
}).strict()
export type RunStatusData = z.infer<typeof RunStatusDataSchema>

export const ActiveRunStatusSchema = z.object({
  turnId: z.string().uuid(),
  updatedAt: z.number().int().nonnegative(),
  status: RunStatusDataSchema,
}).strict()
export type ActiveRunStatus = z.infer<typeof ActiveRunStatusSchema>

const RunStatusEventSchema = z.object({
  type: z.literal('run.status'),
  data: RunStatusDataSchema,
}).strict()

export const RunDiagnosticDataSchema = z.object({
  source: z.enum(['sdk', 'cli', 'watchdog', 'telemetry']),
  kind: z.enum([
    'api_retry',
    'status',
    'assistant_error',
    'stderr',
    'exit',
    'spawn_error',
    'soft_stall',
    'hard_stall',
    'export_error',
  ]),
  severity: z.enum(['info', 'warning', 'error']),
  occurredAt: z.number().int().nonnegative(),
  message: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.failureDetailCharacters),
  attempt: z.number().int().positive().optional(),
  maxRetries: z.number().int().positive().optional(),
  status: z.number().int().min(100).max(599).optional(),
  exitCode: z.number().int().optional(),
  signal: z.string().min(1).max(100).optional(),
}).strict()
export type RunDiagnosticData = z.infer<typeof RunDiagnosticDataSchema>

const RunDiagnosticEventSchema = z.object({
  type: z.literal('run.diagnostic'),
  data: RunDiagnosticDataSchema,
}).strict()

/** Persisted, browser-visible domain events. */
export const SSEEventSchema = z.discriminatedUnion('type', [
  MessageUpsertEventSchema,
  PartUpsertEventSchema,
  PartDeltaEventSchema,
  TurnFinishEventSchema,
  AskUserQuestionEventSchema,
  AskUserQuestionClosedEventSchema,
  CanvasFrameUpsertEventSchema,
  CanvasFrameRemoveEventSchema,
  CanvasSectionUpsertEventSchema,
  CanvasSectionRemoveEventSchema,
  CanvasGenerationUpsertEventSchema,
  RunStatusEventSchema,
  ErrorEventSchema,
])
export type SSEEvent = z.infer<typeof SSEEventSchema>

const AgentCanvasPageGeneratingEventSchema = z.object({
  type: z.literal('canvas.page_generating'),
  data: PageGeneratingDataSchema,
}).strict()

const AgentCanvasPageGeneratedEventSchema = z.object({
  type: z.literal('canvas.page_generated'),
  data: PageGeneratedDataSchema,
}).strict()

/** Events accepted from Agent Core. Server maps these to public events explicitly. */
export const AgentEventSchema = z.discriminatedUnion('type', [
  AgentPartUpsertEventSchema,
  PartDeltaEventSchema,
  AgentCanvasPageGeneratingEventSchema,
  AgentCanvasPageGeneratedEventSchema,
  RunStatusEventSchema,
  RunDiagnosticEventSchema,
  ErrorEventSchema,
])
export type AgentEvent = z.infer<typeof AgentEventSchema>
