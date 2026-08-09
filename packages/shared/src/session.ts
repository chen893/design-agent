import { z } from 'zod'
import { RUNTIME_PROTOCOL_LIMITS } from './runtime-limits.js'

export const MessageOutcomeSchema = z.enum(['ok', 'aborted', 'error'])
export type MessageOutcome = z.infer<typeof MessageOutcomeSchema>

/** Current occupancy is independent from the result of the most recent turn. */
export const SessionActivitySchema = z.enum(['idle', 'running'])
export type SessionActivity = z.infer<typeof SessionActivitySchema>

export const SessionResultReasonSchema = z.enum([
  'success',
  'user_stop',
  'shutdown',
  'superseded',
  'interrupted',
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
export type SessionResultReason = z.infer<typeof SessionResultReasonSchema>

export const SessionResultSchema = z.object({
  outcome: MessageOutcomeSchema,
  reason: SessionResultReasonSchema,
  message: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.failureMessageCharacters).optional(),
  completedAt: z.number().int().nonnegative(),
}).strict()
export type SessionResult = z.infer<typeof SessionResultSchema>

export const SessionRecoverySchema = z.object({
  turnId: z.string().uuid(),
  mode: z.enum(['resume', 'restart_with_context']),
}).strict()
export type SessionRecovery = z.infer<typeof SessionRecoverySchema>

/** Browser-safe session projection. Server-owned paths and provider IDs cannot be represented. */
export const ChatSessionSchema = z.object({
  id: z.string().uuid(),
  title: z.string().max(RUNTIME_PROTOCOL_LIMITS.sessionTitleCharacters),
  activity: SessionActivitySchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  designLibrary: z.string().min(1).optional(),
  designSkillId: z.string().min(1).optional(),
  latestTurnId: z.string().uuid().optional(),
  activeTurnId: z.string().uuid().optional(),
  lastResult: SessionResultSchema.optional(),
  recovery: SessionRecoverySchema.optional(),
}).strict()
export type ChatSession = z.infer<typeof ChatSessionSchema>

export function hasFailedLastResult(session: ChatSession | null | undefined): boolean {
  return session?.lastResult?.outcome === 'error'
}
