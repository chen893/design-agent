import type {
  AgentEvent,
  AskUserQuestionItem,
  CanvasGenerationDeclarationResult,
  CanvasGenerationIntent,
} from '@design-agent/shared'

export type AskUserAnswers = string[]

export type AgentHostEmitResult =
  | { accepted: true }
  | {
      accepted: false
      reason: 'event_budget_exceeded' | 'event_rejected'
      detail?: string
    }

/**
 * Host bridge between agent-core and the transport layer (HTTP SSE, tests, future CLI).
 * Core must not import express; it talks only through this interface.
 */
export interface AgentHost {
  emit(event: AgentEvent): AgentHostEmitResult
  waitForUserAnswers(questions: AskUserQuestionItem[], timeoutMs?: number): Promise<AskUserAnswers>
  declareCanvasGenerationIntent?(
    intent: CanvasGenerationIntent,
  ): Promise<CanvasGenerationDeclarationResult>
}

/** In-memory host for unit tests */
export class MemoryAgentHost implements AgentHost {
  readonly events: AgentEvent[] = []
  private answers: AskUserAnswers = []
  private declarationResult: CanvasGenerationDeclarationResult = {
    status: 'rejected',
    reason: 'Canvas generation is not configured for this host.',
  }

  emit(event: AgentEvent): AgentHostEmitResult {
    this.events.push(event)
    return { accepted: true }
  }

  setAnswers(answers: AskUserAnswers): void {
    this.answers = answers
  }

  setCanvasGenerationDeclarationResult(result: CanvasGenerationDeclarationResult): void {
    this.declarationResult = result
  }

  async declareCanvasGenerationIntent(
    _intent: CanvasGenerationIntent,
  ): Promise<CanvasGenerationDeclarationResult> {
    return this.declarationResult
  }

  async waitForUserAnswers(
    _questions: AskUserQuestionItem[],
    _timeoutMs?: number,
  ): Promise<AskUserAnswers> {
    return this.answers
  }
}
