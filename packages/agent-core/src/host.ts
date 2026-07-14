import type { AskUserQuestionItem, SSEEvent } from '@design-agent/shared'

export type AskUserAnswers = string[]

/**
 * Host bridge between agent-core and the transport layer (HTTP SSE, tests, future CLI).
 * Core must not import express; it talks only through this interface.
 */
export interface AgentHost {
  emit(event: SSEEvent): void
  waitForUserAnswers(questions: AskUserQuestionItem[], timeoutMs?: number): Promise<AskUserAnswers>
}

/** In-memory host for unit tests */
export class MemoryAgentHost implements AgentHost {
  readonly events: SSEEvent[] = []
  private answers: AskUserAnswers = []

  emit(event: SSEEvent): void {
    this.events.push(event)
  }

  setAnswers(answers: AskUserAnswers): void {
    this.answers = answers
  }

  async waitForUserAnswers(
    _questions: AskUserQuestionItem[],
    _timeoutMs?: number,
  ): Promise<AskUserAnswers> {
    return this.answers
  }
}
