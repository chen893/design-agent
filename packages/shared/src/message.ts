import { z } from 'zod'
import { MessageOutcomeSchema } from './session.js'
import { ToolErrorCodeSchema, type ToolErrorBody } from './errors.js'
import { RUNTIME_PROTOCOL_LIMITS } from './runtime-limits.js'
import { CanvasAttachmentListSchema } from './canvas.js'

const PublicToolInputValueSchema = z.union([
  z.string().max(RUNTIME_PROTOCOL_LIMITS.toolInputTextCharacters),
  z.number().finite(),
  z.boolean(),
  z.null(),
])

export const PUBLIC_TOOL_INPUT_KEYS: ReadonlySet<string> = new Set([
  'file_path',
  'path',
  'output_path',
  'pattern',
  'include',
  'description',
  'offset',
  'limit',
  'skill',
  'name',
  'prompt',
  'project_name',
  'device_type',
  'role',
  'aspect_ratio',
  'prompt_optimizer',
  'subject',
  'taskId',
  'status',
] as const)

export const PublicToolInputSchema = z.record(z.string(), PublicToolInputValueSchema).superRefine(
  (input, context) => {
    for (const key of Object.keys(input)) {
      if (!PUBLIC_TOOL_INPUT_KEYS.has(key)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: 'Tool input field is not public',
        })
      }
    }
  },
)
export type PublicToolInput = z.infer<typeof PublicToolInputSchema>

/** Browser-safe tool state. Raw SDK input/output is not representable here. */
export const ToolStatePendingSchema = z.object({
  status: z.literal('pending'),
  input: PublicToolInputSchema,
}).strict()
export const ToolStateRunningSchema = z.object({
  status: z.literal('running'),
  input: PublicToolInputSchema,
  progress: z.string().max(RUNTIME_PROTOCOL_LIMITS.toolProgressCharacters).optional(),
}).strict()
export const ToolStateCompletedSchema = z.object({
  status: z.literal('completed'),
  input: PublicToolInputSchema,
  output: z.string().max(RUNTIME_PROTOCOL_LIMITS.toolOutputSummaryCharacters).optional(),
}).strict()
export const ToolStateErrorSchema = z.object({
  status: z.literal('error'),
  input: PublicToolInputSchema,
  code: ToolErrorCodeSchema,
  error: z.string().trim().min(1).max(RUNTIME_PROTOCOL_LIMITS.toolErrorCharacters),
  attempt: z.number().int().positive().optional(),
}).strict()
export const ToolStateStoppedSchema = z.object({
  status: z.literal('stopped'),
  input: PublicToolInputSchema,
}).strict()

export const ToolStateSchema = z.discriminatedUnion('status', [
  ToolStatePendingSchema,
  ToolStateRunningSchema,
  ToolStateCompletedSchema,
  ToolStateErrorSchema,
  ToolStateStoppedSchema,
])
export type ToolState = z.infer<typeof ToolStateSchema>

export function mergeToolErrorState(
  state: ToolState,
  error: ToolErrorBody,
): z.infer<typeof ToolStateErrorSchema> {
  return {
    status: 'error',
    input: state.input,
    code: error.code,
    error: error.message,
    attempt: error.attempt ?? (state.status === 'error' ? state.attempt : undefined),
  }
}

export const TextPartSchema = z.object({
  id: z.string(),
  type: z.literal('text'),
  text: z.string(),
  parentToolUseId: z.string().nullable().optional(),
}).strict()
export type TextPart = z.infer<typeof TextPartSchema>

export const ReasoningPartSchema = z.object({
  id: z.string(),
  type: z.literal('reasoning'),
  text: z.string(),
  parentToolUseId: z.string().nullable().optional(),
  /** 思考开始（客户端或 transcript 投影）；用于「思考了 Ns」刷新后仍可读 */
  startedAt: z.number().optional(),
  /** 思考结束 */
  endedAt: z.number().optional(),
}).strict()
export type ReasoningPart = z.infer<typeof ReasoningPartSchema>

export const ToolPartSchema = z.object({
  id: z.string(),
  type: z.literal('tool'),
  toolUseId: z.string(),
  name: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.toolNameCharacters),
  parentToolUseId: z.string().nullable().optional(),
  state: ToolStateSchema,
}).strict()
export type ToolPart = z.infer<typeof ToolPartSchema>

/** Internal Agent-to-Server tool state. It never crosses HTTP/SSE unchanged. */
const AgentToolStateSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending'), input: z.record(z.string(), z.unknown()) }).strict(),
  z.object({
    status: z.literal('running'),
    input: z.record(z.string(), z.unknown()),
    progress: z.string().optional(),
  }).strict(),
  z.object({
    status: z.literal('completed'),
    input: z.record(z.string(), z.unknown()),
    output: z.unknown(),
  }).strict(),
  z.object({
    status: z.literal('error'),
    input: z.record(z.string(), z.unknown()),
    error: z.string().trim().min(1),
    attempt: z.number().int().positive().optional(),
  }).strict(),
  z.object({ status: z.literal('stopped'), input: z.record(z.string(), z.unknown()) }).strict(),
])
export type AgentToolState = z.infer<typeof AgentToolStateSchema>

export const AgentToolPartSchema = z.object({
  id: z.string(),
  type: z.literal('tool'),
  toolUseId: z.string(),
  name: z.string(),
  parentToolUseId: z.string().nullable().optional(),
  state: AgentToolStateSchema,
}).strict()
export type AgentToolPart = z.infer<typeof AgentToolPartSchema>

export const AgentPartSchema = z.discriminatedUnion('type', [
  TextPartSchema,
  ReasoningPartSchema,
  AgentToolPartSchema,
])
export type AgentPart = z.infer<typeof AgentPartSchema>

export const PartSchema = z.discriminatedUnion('type', [
  TextPartSchema,
  ReasoningPartSchema,
  ToolPartSchema,
])
export type Part = z.infer<typeof PartSchema>

/** 用户消息投递态：steer 追加指令在被本轮消费前为 queued */
export const UserMessageDeliverySchema = z.enum(['queued', 'accepted', 'dropped'])
export type UserMessageDelivery = z.infer<typeof UserMessageDeliverySchema>

export const UserMessageSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  role: z.literal('user'),
  text: z.string(),
  createdAt: z.number(),
  canvasAttachments: CanvasAttachmentListSchema.optional(),
  /** 缺省 / accepted = 已进入会话；queued = 排队中（等待当前 turn 采纳） */
  delivery: UserMessageDeliverySchema.optional(),
}).strict()
export type UserMessage = z.infer<typeof UserMessageSchema>

export const AssistantMessageSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  role: z.literal('assistant'),
  parts: z.array(PartSchema),
  outcome: MessageOutcomeSchema.optional(),
  summary: z.string().max(RUNTIME_PROTOCOL_LIMITS.summaryCharacters).optional(),
  createdAt: z.number(),
  completedAt: z.number().optional(),
}).strict()
export type AssistantMessage = z.infer<typeof AssistantMessageSchema>

export const MessageSchema = z.discriminatedUnion('role', [
  UserMessageSchema,
  AssistantMessageSchema,
])
export type Message = z.infer<typeof MessageSchema>

/** Display helpers */
export function messagePreviewText(msg: Message): string {
  if (msg.role === 'user') return msg.text
  if (msg.summary) return msg.summary
  for (let i = msg.parts.length - 1; i >= 0; i--) {
    const p = msg.parts[i]
    if (p?.type === 'text' && p.text.trim()) return p.text
  }
  return ''
}
