import type { RuntimeAnsweredQuestion, RuntimeTurn } from './runtime-records.js'
import {
  agentTaskSelectionFor,
  type AgentTaskSelection,
} from './agent-task-selection.js'

export type AgentTask = AgentTaskSelection & {
  prompt: string
}

export type { AgentTaskSelection } from './agent-task-selection.js'
export interface AgentTaskBuildOptions {
  maxRestartContextBytes: number
  sourceTruncated?: boolean
}

export const RESTART_CONTEXT_TRUNCATION_MARKER =
  '[Runtime context truncated: older task-chain turns or details were omitted by platform limits.]'

type PromptRuntimeTurn = RuntimeTurn & {
  intent: Extract<RuntimeTurn['intent'], { type: 'prompt' }>
}

interface AgentTaskContext {
  source: RuntimeTurn
  sourceIndex: number
  promptTurn: PromptRuntimeTurn
  promptIndex: number
  selection: AgentTaskSelection
}

export function resolveAgentTaskSelection(
  turn: RuntimeTurn,
  turns: readonly RuntimeTurn[],
): AgentTaskSelection {
  return resolveAgentTaskContext(turn, turns).selection
}

export function buildAgentTask(
  turn: RuntimeTurn,
  turns: readonly RuntimeTurn[],
  answeredQuestions: readonly RuntimeAnsweredQuestion[] = [],
  options: AgentTaskBuildOptions = { maxRestartContextBytes: Number.MAX_SAFE_INTEGER },
): AgentTask {
  const {
    source,
    sourceIndex,
    promptTurn,
    promptIndex,
    selection,
  } = resolveAgentTaskContext(turn, turns)

  const task = promptTurn.intent.task
  if (turn.intent.type === 'prompt') {
    return { ...selection, prompt: task.prompt }
  }
  if (turn.intent.type === 'steer' && turn.providerSessionId) {
    return { ...selection, prompt: turn.intent.text }
  }

  if (turn.intent.type === 'recover' && turn.providerSessionId) {
    return {
      ...selection,
      prompt: [
        '<runtime_recovery>',
        'Continue the interrupted work from the current conversation and workspace state.',
        'Inspect what is already complete, preserve it, and only finish the remaining work.',
        '</runtime_recovery>',
      ].join('\n'),
    }
  }

  assertRestartContextBudget(options.maxRestartContextBytes)

  const directions = turns
    .slice(promptIndex + 1, sourceIndex + 1)
    .filter((candidate): candidate is RuntimeTurn & { intent: { type: 'steer'; text: string } } => (
      candidate.intent.type === 'steer'
    ))
    .map((candidate) => candidate.intent.text)
  const failureContext = source.failure
    ? `Previous failure (${source.failure.kind}): ${source.failure.message}`
    : undefined
  const contextTurnIds = new Set(
    turns.slice(promptIndex, sourceIndex + 1).map((candidate) => candidate.id),
  )
  const decisions = answeredQuestions
    .filter((question) => contextTurnIds.has(question.turnId))
    .flatMap((question) => question.items.map((item) => ({
      question: item.question,
      answers: question.answers.find((answer) => answer.itemId === item.id)?.values ?? [],
    })))
  const fullPrompt = renderRestartContext({
    originalPrompt: task.prompt,
    directions,
    decisions,
    failureContext,
    truncated: false,
  })
  if (!options.sourceTruncated && utf8Bytes(fullPrompt) <= options.maxRestartContextBytes) {
    return { ...selection, prompt: fullPrompt }
  }

  const selectedDirections = directions.length > 0 ? [directions.at(-1)!] : []
  const selectedDecisions: typeof decisions = []
  const renderSelected = () => renderRestartContext({
    originalPrompt: task.prompt,
    directions: selectedDirections,
    decisions: selectedDecisions,
    failureContext,
    truncated: true,
  })
  if (utf8Bytes(renderSelected()) > options.maxRestartContextBytes) {
    throw new Error(
      'Restart context byte limit cannot preserve the original request and latest direction',
    )
  }

  // Explicit user decisions outrank older free-form directions once mandatory context is retained.
  for (const decision of [...decisions].reverse()) {
    selectedDecisions.unshift(decision)
    if (utf8Bytes(renderSelected()) > options.maxRestartContextBytes) {
      selectedDecisions.shift()
    }
  }
  for (const direction of directions.slice(0, -1).reverse()) {
    selectedDirections.unshift(direction)
    if (utf8Bytes(renderSelected()) > options.maxRestartContextBytes) {
      selectedDirections.shift()
    }
  }

  return {
    ...selection,
    prompt: renderSelected(),
  }
}

interface RestartContextContent {
  originalPrompt: string
  directions: readonly string[]
  decisions: readonly { question: string; answers: string[] }[]
  failureContext?: string
  truncated: boolean
}

function renderRestartContext(content: RestartContextContent): string {
  const directionContext = content.directions.length > 0
    ? `Subsequent directions:\n${content.directions
        .map((text, index) => `${index + 1}. ${text}`)
        .join('\n')}`
    : undefined
  const decisionContext = content.decisions.length > 0
    ? `Answered user decisions:\n${JSON.stringify(content.decisions, null, 2)}`
    : undefined
  return [
    '<runtime_task_context>',
    `Original request:\n${content.originalPrompt}`,
    directionContext,
    decisionContext,
    content.failureContext,
    content.truncated ? RESTART_CONTEXT_TRUNCATION_MARKER : undefined,
    'Continue from the current workspace state. Preserve valid completed work and address the unfinished task.',
    '</runtime_task_context>',
  ].filter(Boolean).join('\n')
}

function assertRestartContextBudget(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error('maxRestartContextBytes must be a positive integer')
  }
}

function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

function resolveAgentTaskContext(
  turn: RuntimeTurn,
  turns: readonly RuntimeTurn[],
): AgentTaskContext {
  const byId = new Map(turns.map((candidate) => [candidate.id, candidate]))
  const source = turn.intent.type === 'recover'
    ? byId.get(turn.intent.sourceTurnId)
    : turn
  if (!source) throw new Error(`Recovery source not found: ${turn.id}`)

  const sourceIndex = turns.findIndex((candidate) => candidate.id === source.id)
  const promptTurn = [...turns]
    .slice(0, sourceIndex + 1)
    .reverse()
    .find((candidate): candidate is PromptRuntimeTurn => candidate.intent.type === 'prompt')
  if (!promptTurn) {
    throw new Error(`Turn has no prompt context: ${turn.id}`)
  }

  const selection = agentTaskSelectionFor(promptTurn.intent.task)
  const promptIndex = turns.findIndex((candidate) => candidate.id === promptTurn.id)
  return { source, sourceIndex, promptTurn, promptIndex, selection }
}
