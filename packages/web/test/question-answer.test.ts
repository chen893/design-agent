import { describe, expect, it } from 'vitest'
import type { PendingQuestion } from '../src/types.js'
import {
  areAllQuestionsAnswered,
  CUSTOM_OPTION,
  hasQuestionAnswer,
  normalizeQuestionAnswers,
} from '../src/features/chat/question-answer.js'

const questions: PendingQuestion['items'] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    question: 'Choose colors',
    multiSelect: true,
    options: [{ label: 'Blue' }, { label: 'Green' }],
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    question: 'Choose density',
    options: [{ label: 'Compact' }, { label: 'Comfortable' }],
  },
]

describe('question answers', () => {
  it('requires text when only the custom option is selected', () => {
    expect(hasQuestionAnswer([CUSTOM_OPTION], '  ')).toBe(false)
    expect(hasQuestionAnswer([CUSTOM_OPTION], 'Custom answer')).toBe(true)
    expect(hasQuestionAnswer(['Blue'], '')).toBe(true)
  })

  it('checks every question with the same validity rule', () => {
    expect(areAllQuestionsAnswered(
      questions,
      [['Blue'], [CUSTOM_OPTION]],
      ['', ' Dense '],
    )).toBe(true)
    expect(areAllQuestionsAnswered(questions, [['Blue'], [CUSTOM_OPTION]], ['', ''])).toBe(false)
  })

  it('normalizes custom text and enforces single-select cardinality', () => {
    expect(normalizeQuestionAnswers(
      questions,
      [['Blue', CUSTOM_OPTION], ['Compact', 'Comfortable']],
      ['  Violet  ', ''],
    )).toEqual([
      {
        itemId: '00000000-0000-4000-8000-000000000001',
        values: ['Blue', 'Violet'],
      },
      {
        itemId: '00000000-0000-4000-8000-000000000002',
        values: ['Compact'],
      },
    ])
  })
})
