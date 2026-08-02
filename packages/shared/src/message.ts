import { z } from 'zod'
import { MessageOutcomeSchema } from './session.js'
import type { ToolErrorBody } from './errors.js'

/** Tool part state machine — result is folded onto the same part (no separate tool_result row). */
export const ToolStatePendingSchema = z.object({
  status: z.literal('pending'),
  input: z.record(z.unknown()),
})
export const ToolStateRunningSchema = z.object({
  status: z.literal('running'),
  input: z.record(z.unknown()),
  progress: z.string().optional(),
})
export const ToolStateCompletedSchema = z.object({
  status: z.literal('completed'),
  input: z.record(z.unknown()),
  output: z.unknown(),
})
export const ToolStateErrorSchema = z.object({
  status: z.literal('error'),
  input: z.record(z.unknown()),
  error: z.string(),
  output: z.unknown().optional(),
  attempt: z.number().int().positive().optional(),
})
export const ToolStateStoppedSchema = z.object({
  status: z.literal('stopped'),
  input: z.record(z.unknown()),
})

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
    error: error.message,
    ...('output' in state ? { output: state.output } : {}),
    attempt: error.attempt ?? (state.status === 'error' ? state.attempt : undefined),
  }
}

export const TextPartSchema = z.object({
  id: z.string(),
  type: z.literal('text'),
  text: z.string(),
  parentToolUseId: z.string().nullable().optional(),
})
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
})
export type ReasoningPart = z.infer<typeof ReasoningPartSchema>

export const ToolPartSchema = z.object({
  id: z.string(),
  type: z.literal('tool'),
  toolUseId: z.string(),
  name: z.string(),
  parentToolUseId: z.string().nullable().optional(),
  state: ToolStateSchema,
})
export type ToolPart = z.infer<typeof ToolPartSchema>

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
  /** 缺省 / accepted = 已进入会话；queued = 排队中（等待当前 turn 采纳） */
  delivery: UserMessageDeliverySchema.optional(),
})
export type UserMessage = z.infer<typeof UserMessageSchema>

export const AssistantMessageSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  role: z.literal('assistant'),
  parts: z.array(PartSchema),
  outcome: MessageOutcomeSchema.optional(),
  summary: z.string().optional(),
  createdAt: z.number(),
  completedAt: z.number().optional(),
})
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
