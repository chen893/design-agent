export type AgentRunFailureKind =
  | 'tool_loop'
  | 'api_error'
  | 'provider_error'
  | 'max_turns'
  | 'max_budget'
  | 'structured_output'
  | 'control_stream'
  | 'question_timeout'
  | 'watchdog'
  | 'agent_error'
  | 'completion_incomplete'

export interface AgentRunFailure {
  kind: AgentRunFailureKind
  message: string
  detail?: string
}

export type AgentTerminalDecision =
  | { status: 'succeeded'; summary?: string }
  | { status: 'failed'; failure: AgentRunFailure }

/** First terminal decision wins for one SDK query. */
export class AgentTerminalLatch {
  private decision: AgentTerminalDecision | null = null

  succeed(summary?: string): boolean {
    if (this.decision) return false
    this.decision = { status: 'succeeded', ...(summary ? { summary } : {}) }
    return true
  }

  fail(failure: AgentRunFailure): boolean {
    if (this.decision) return false
    this.decision = { status: 'failed', failure }
    return true
  }

  get current(): AgentTerminalDecision | null {
    return this.decision
  }
}
