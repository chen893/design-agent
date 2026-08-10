import type { PendingQuestion, QuestionAnswer } from '../../types.js'

export const CUSTOM_OPTION = '__custom__'

export function hasQuestionAnswer(
  selected: readonly string[],
  customText: string,
): boolean {
  if (customText.trim()) return true
  return selected.some((label) => label !== CUSTOM_OPTION)
}

export function areAllQuestionsAnswered(
  questions: PendingQuestion['items'],
  answers: readonly string[][],
  customTexts: readonly string[],
): boolean {
  return questions.every((_, index) => (
    hasQuestionAnswer(answers[index] ?? [], customTexts[index] ?? '')
  ))
}

export function normalizeQuestionAnswers(
  questions: PendingQuestion['items'],
  answers: readonly string[][],
  customTexts: readonly string[],
): QuestionAnswer[] {
  return questions.map((question, index) => {
    const customText = (customTexts[index] ?? '').trim()
    const values = (answers[index] ?? [])
      .map((label) => label === CUSTOM_OPTION ? customText : label)
      .filter((value) => value.length > 0)

    return {
      itemId: question.id,
      values: question.multiSelect ? values : values.slice(0, 1),
    }
  })
}
