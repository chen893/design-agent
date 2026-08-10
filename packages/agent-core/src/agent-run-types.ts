import type { AgentRunFailure } from './agent-terminal.js'

export type AbortReason = 'user' | 'superseded' | 'error' | 'watchdog' | 'shutdown'

export interface AgentRunResultBase {
  summary?: string
  providerSessionId?: string
  providerContextIdentity?: string
}

export type AgentRunDoneResult =
  | (AgentRunResultBase & { status: 'succeeded' })
  | (AgentRunResultBase & { status: 'interrupted'; reason: AbortReason })
  | (AgentRunResultBase & { status: 'failed'; failure: AgentRunFailure })
