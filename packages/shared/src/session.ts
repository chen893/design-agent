import { z } from 'zod'

/** 磁盘粗状态：与 occupancy.busy 对齐写入 running，便于 hygiene */
export const SessionStatusSchema = z.enum(['idle', 'running', 'completed', 'error'])
export type SessionStatus = z.infer<typeof SessionStatusSchema>

/**
 * 进程内占用（对标 OpenCode SessionStatus）。
 * 不含 success/error/aborted —— 那些走 endedReason / message.outcome。
 */
export const SessionOccupancySchema = z.union([
  z.literal('idle'),
  z.object({ type: z.literal('busy') }),
  z.object({
    type: z.literal('retry'),
    attempt: z.number(),
    message: z.string(),
    next: z.number().optional(),
    action: z.string().optional(),
  }),
])
export type SessionOccupancy = z.infer<typeof SessionOccupancySchema>

/** 落盘回合结束原因（列表徽章 / banner） */
export const EndedReasonSchema = z.enum([
  'success',
  'user_stop',
  'shutdown',
  'zombie_healed',
  'watchdog',
  'tool_loop',
  'api_error',
  'agent_error',
  'start_failed',
])
export type EndedReason = z.infer<typeof EndedReasonSchema>

/** 单条 assistant 回合结果（停止 ≠ 失败） */
export const MessageOutcomeSchema = z.enum(['ok', 'aborted', 'error'])
export type MessageOutcome = z.infer<typeof MessageOutcomeSchema>

export const TurnResultSchema = z.object({
  /** Live assistant id used by turn.finish; transcript reconstruction can fall back to time. */
  messageId: z.string(),
  outcome: MessageOutcomeSchema,
  summary: z.string().optional(),
  completedAt: z.number(),
})
export type TurnResult = z.infer<typeof TurnResultSchema>

export const ChatSessionSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: SessionStatusSchema,
  mode: z.literal('design'),
  createdAt: z.number(),
  updatedAt: z.number(),
  workspacePath: z.string(),
  /** 该会话选定的设计系统库 ID（如 dl_builtin_apple）；按会话隔离，可为空 */
  designLibrary: z.string().optional(),
  /**
   * 该会话选用的设计 Skill（整包替换默认 claude-design）。
   * 缺省 / 非法时运行时回退为 claude-design。
   */
  designSkillId: z.string().optional(),
  previewUrl: z.string().optional(),
  /** Claude Agent SDK session id — 多轮 resume 主键；权威 transcript 在 .claude/projects */
  claudeSessionId: z.string().optional(),
  /** 最近一次结束原因（刷新后仍可见） */
  endedReason: EndedReasonSchema.optional(),
  endedAt: z.number().optional(),
  endedMessage: z.string().optional(),
  /** Durable per-run outcomes; raw Claude transcripts do not contain app terminal semantics. */
  turnResults: z.array(TurnResultSchema).optional(),
})
export type ChatSession = z.infer<typeof ChatSessionSchema>

/** Chrome：占用非 idle 即 working（含 retry） */
export function isOccupancyWorking(occupancy: SessionOccupancy | undefined | null): boolean {
  if (occupancy == null || occupancy === 'idle') return false
  return typeof occupancy === 'object'
}

/** 失败类 endedReason（红点 / 失败 banner） */
export function isFailureEndedReason(reason: EndedReason | undefined | null): boolean {
  return reason === 'watchdog'
    || reason === 'tool_loop'
    || reason === 'api_error'
    || reason === 'agent_error'
    || reason === 'start_failed'
}

/** endedReason → 磁盘粗 status */
export function statusForEndedReason(reason: EndedReason): SessionStatus {
  switch (reason) {
    case 'success':
      return 'completed'
    case 'user_stop':
    case 'shutdown':
    case 'zombie_healed':
      return 'idle'
    case 'watchdog':
    case 'tool_loop':
    case 'api_error':
    case 'agent_error':
    case 'start_failed':
      return 'error'
  }
}

export function outcomeForEndedReason(reason: EndedReason): MessageOutcome {
  if (reason === 'success') return 'ok'
  if (reason === 'user_stop' || reason === 'shutdown' || reason === 'zombie_healed') {
    return 'aborted'
  }
  return 'error'
}
