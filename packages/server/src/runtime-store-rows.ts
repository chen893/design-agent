import type {
  Message,
  RecoveryMode,
  SSEEvent,
  SessionResultReason,
  TurnState,
} from '@design-agent/shared'
import type { RuntimeStopReason } from './runtime-records.js'

export type SessionRow = {
  id: string
  title: string
  title_is_auto: number
  created_at: number
  updated_at: number
  workspace_path: string
  design_library_id: string | null
  design_skill_id: string | null
  last_event_seq: number
  next_admission_seq: number
}

export type TurnRow = {
  id: string
  session_id: string
  admission_seq: number
  predecessor_turn_id: string | null
  request_id: string
  intent_json: string
  state: TurnState
  stop_reason: RuntimeStopReason | null
  user_message_id: string | null
  assistant_message_id: string
  provider_session_id: string | null
  trace_id: string | null
  root_span_id: string | null
  recovery_mode: RecoveryMode
  failure_json: string | null
  result_reason: SessionResultReason | null
  agent_event_bytes: number
  run_status_json: string | null
  created_at: number
  started_at: number | null
  completed_at: number | null
}

export type MessageRow = {
  id: string
  session_id: string
  turn_id: string
  role: Message['role']
  body_json: string
}

export type CanvasOperationRow = {
  operation_id: string
  session_id: string
  sequence: number
  state: 'applied' | 'undone' | 'discarded'
  body_json: string
  created_at: number
}

export type QuestionRow = {
  id: string
  session_id: string
  turn_id: string
  items_json: string
  status: 'pending' | 'answered' | 'closed'
  answers_json: string | null
  expires_at: number
}

export type EventRow = {
  seq: number
  session_id: string
  turn_id: string | null
  type: SSEEvent['type']
  data_json: string
  occurred_at: number
}

export type RunDiagnosticRow = {
  id: number
  session_id: string
  turn_id: string
  data_json: string
  occurred_at: number
  trace_id: string | null
  span_id: string | null
}

export type MessagePartChunkRow = {
  part_id: string
  field: 'text' | 'reasoning'
  delta: string
}

export type ToolErrorRow = {
  tool_use_id: string
  body_json: string
}

export type CanvasProjectionRow = {
  body_json: string
}
