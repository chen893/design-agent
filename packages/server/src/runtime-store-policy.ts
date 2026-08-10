import type {
  AgentEvent,
  PendingQuestion,
  QuestionAnswer,
  TurnIntent,
} from '@design-agent/shared'
import type { RuntimeTurn } from './runtime-records.js'

const GENERATED_SESSION_TITLE_CHARACTERS = 24

export function generatedSessionTitle(prompt: string): string {
  const title = prompt.trim()
  if (title.length <= GENERATED_SESSION_TITLE_CHARACTERS) return title
  return `${title.slice(0, GENERATED_SESSION_TITLE_CHARACTERS)}...`
}

export function textForIntent(intent: TurnIntent): string {
  if (intent.type === 'steer') return intent.text
  if (intent.type === 'prompt') return intent.task.prompt
  return ''
}

export function byteLengthOfJson(value: unknown): number {
  const serialized = JSON.stringify(value)
  if (serialized === undefined) throw new Error('Agent event is not JSON serializable')
  return Buffer.byteLength(serialized, 'utf8')
}

export function assertAgentEventOwnership(turn: RuntimeTurn, event: AgentEvent): void {
  if (event.type === 'part.upsert' || event.type === 'part.delta') {
    if (event.data.messageId !== turn.assistantMessageId) {
      throw new Error('Agent part event does not belong to the active turn')
    }
  }
}

export function validateQuestionAnswers(
  answers: QuestionAnswer[],
  items: PendingQuestion['items'],
): string[][] | undefined {
  if (!Array.isArray(answers) || answers.length !== items.length) return undefined
  const byItem = new Map<string, string[]>()
  for (const answer of answers) {
    if (!answer || typeof answer.itemId !== 'string' || byItem.has(answer.itemId)) {
      return undefined
    }
    if (!Array.isArray(answer.values) || answer.values.length === 0) return undefined
    const values = answer.values.map((value) => typeof value === 'string' ? value.trim() : '')
    if (values.some((value) => !value) || new Set(values).size !== values.length) {
      return undefined
    }
    byItem.set(answer.itemId, values)
  }

  const ordered: string[][] = []
  for (const item of items) {
    const values = byItem.get(item.id)
    if (!values || (!item.multiSelect && values.length !== 1)) return undefined
    ordered.push(values)
  }
  return ordered
}
