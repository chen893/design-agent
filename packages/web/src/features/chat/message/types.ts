import type { ToolPart } from '../../../types'
import type { ToolFamily } from './constants'

export type Block =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string; startedAt?: number; endedAt?: number }
  | { kind: 'tool-group'; items: ToolPart[]; family: ToolFamily }
  | { kind: 'agent'; part: ToolPart }

export type TaskActivityEntry =
  | { kind: 'thinking'; text: string; startedAt?: number; endedAt?: number }
  | { kind: 'tool'; part: ToolPart }
  | { kind: 'tool-group'; items: ToolPart[]; family: ToolFamily }

export type TaskActivity = {
  entries: TaskActivityEntry[]
  trailingThinking: boolean
}
