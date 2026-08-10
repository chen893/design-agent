import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Loader2, X } from 'lucide-react'
import type { AskUserQuestionItem } from '../../types.js'
import { CUSTOM_OPTION, hasQuestionAnswer } from './question-answer.js'

const CUSTOM_MAX_LEN = 500

interface Props {
  questions: AskUserQuestionItem[]
  answers: string[][]
  customTexts: string[]
  onSelect: (questionIndex: number, label: string, multiSelect: boolean) => void
  onCustomText: (questionIndex: number, text: string) => void
  onSubmit: () => void
  onCancel: () => void
  canSubmit: boolean
  submitting?: boolean
}

export function QuestionsPanel({
  questions,
  answers,
  customTexts,
  onSelect,
  onCustomText,
  onSubmit,
  onCancel,
  canSubmit,
  submitting,
}: Props) {
  const [tab, setTab] = useState(0)
  const [focusIndex, setFocusIndex] = useState(0)
  const panelRef = useRef<HTMLDivElement>(null)
  const otherInputRef = useRef<HTMLInputElement>(null)
  const total = questions.length

  useEffect(() => {
    setTab(0)
    setFocusIndex(0)
  }, [questions])

  const current = Math.min(tab, total - 1)
  const question = questions[current]
  const multiSelect = question?.multiSelect ?? false
  const selected = answers[current] ?? []
  const customText = customTexts[current] ?? ''
  const customPicked = selected.includes(CUSTOM_OPTION) || customText.trim().length > 0
  const optionCount = question?.options.length ?? 0
  const rowCount = optionCount + 1
  const isLast = current >= total - 1
  const currentAnswered = question
    ? hasQuestionAnswer(selected, customText)
    : false

  const goNext = useCallback(() => {
    if (isLast) {
      if (canSubmit && !submitting) onSubmit()
      return
    }
    if (!currentAnswered) return
    setTab((value) => Math.min(value + 1, total - 1))
    setFocusIndex(0)
  }, [canSubmit, currentAnswered, isLast, onSubmit, submitting, total])

  const goPrevious = useCallback(() => {
    setTab((value) => Math.max(value - 1, 0))
    setFocusIndex(0)
  }, [])

  const pickFocused = useCallback(() => {
    if (!question) return
    if (focusIndex >= optionCount) {
      otherInputRef.current?.focus()
      return
    }
    const option = question.options[focusIndex]
    if (option) onSelect(current, option.label, multiSelect)
  }, [current, focusIndex, multiSelect, onSelect, optionCount, question])

  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true })
  }, [current, questions])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (submitting) return
      const target = event.target as HTMLElement | null
      const inOtherInput = target === otherInputRef.current
        || otherInputRef.current?.contains(target ?? null)

      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
        return
      }

      if (event.key === 'Enter' && !event.shiftKey) {
        if (inOtherInput && !customText.trim() && !currentAnswered) return
        event.preventDefault()
        goNext()
        return
      }

      if (inOtherInput) return

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setFocusIndex((index) => Math.min(index + 1, rowCount - 1))
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setFocusIndex((index) => Math.max(index - 1, 0))
        return
      }
      if (event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault()
        pickFocused()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    currentAnswered,
    customText,
    goNext,
    onCancel,
    pickFocused,
    rowCount,
    submitting,
  ])

  useEffect(() => {
    setFocusIndex((index) => Math.min(index, Math.max(0, rowCount - 1)))
  }, [current, rowCount])

  if (!question) return null

  const primaryLabel = submitting ? '提交中…' : isLast ? '提交' : '下一步'
  const primaryDisabled = submitting || (isLast ? !canSubmit : !currentAnswered)

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      data-component="ask-user-card"
      className="ask-user-card animate-slide-in outline-none"
      role="dialog"
      aria-label={question.question}
    >
      <div data-slot="ask-user-header">
        <div data-slot="ask-user-title-block">
          {question.header && <div data-slot="ask-user-header-label">{question.header}</div>}
          <h2 data-slot="ask-user-question">{question.question}</h2>
          {multiSelect && <div data-slot="ask-user-hint">可多选</div>}
        </div>
        <div data-slot="ask-user-header-actions">
          {total > 1 && (
            <div data-slot="ask-user-stepper" role="group" aria-label="问题进度">
              <button
                type="button"
                data-slot="ask-user-step-btn"
                onClick={goPrevious}
                disabled={current <= 0}
                aria-label="上一题"
              >
                <ChevronUp size={14} aria-hidden="true" />
              </button>
              <span data-slot="ask-user-step-label">{current + 1} of {total}</span>
              <button
                type="button"
                data-slot="ask-user-step-btn"
                onClick={() => {
                  if (currentAnswered) goNext()
                }}
                disabled={current >= total - 1 || !currentAnswered}
                aria-label="下一题"
              >
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            </div>
          )}
          <button
            type="button"
            data-slot="ask-user-close"
            onClick={onCancel}
            disabled={Boolean(submitting)}
            aria-label="取消提问"
          >
            <X size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div
        data-slot="ask-user-options"
        role="listbox"
        aria-multiselectable={multiSelect || undefined}
      >
        {question.options.map((option, index) => {
          const picked = selected.includes(option.label)
          const focused = focusIndex === index
          return (
            <button
              key={option.label}
              type="button"
              role="option"
              aria-selected={picked}
              data-slot="ask-user-option"
              data-picked={picked ? 'true' : undefined}
              data-focused={focused ? 'true' : undefined}
              onClick={() => {
                setFocusIndex(index)
                onSelect(current, option.label, multiSelect)
              }}
              onMouseEnter={() => setFocusIndex(index)}
            >
              <span data-slot="ask-user-option-main">
                <span data-slot="ask-user-option-label">{option.label}</span>
                {option.description && (
                  <span data-slot="ask-user-option-desc" title={option.description}>
                    {option.description}
                  </span>
                )}
              </span>
              {multiSelect && picked && (
                <Check size={14} data-slot="ask-user-option-check" aria-hidden="true" />
              )}
              {focused && !multiSelect && (
                <span data-slot="ask-user-option-keys" aria-hidden="true">
                  <span data-slot="ask-kbd-mini">↑</span>
                  <span data-slot="ask-kbd-mini">↓</span>
                </span>
              )}
            </button>
          )
        })}
      </div>

      <div
        data-slot="ask-user-other"
        data-focused={focusIndex === optionCount ? 'true' : undefined}
        data-picked={customPicked ? 'true' : undefined}
        onClick={() => {
          setFocusIndex(optionCount)
          otherInputRef.current?.focus()
        }}
      >
        <span data-slot="ask-user-other-label">其他</span>
        <input
          ref={otherInputRef}
          id={`ask-user-other-${current}`}
          name="ask-user-other"
          data-slot="ask-user-other-input"
          type="text"
          value={customText}
          maxLength={CUSTOM_MAX_LEN}
          placeholder="请输入"
          aria-label="其他答案"
          onChange={(event) => onCustomText(current, event.target.value)}
          onFocus={() => setFocusIndex(optionCount)}
        />
        <span data-slot="ask-user-other-count">
          {customText.length}/{CUSTOM_MAX_LEN}
        </span>
      </div>

      <div data-slot="ask-user-footer">
        <button
          type="button"
          data-slot="ask-user-btn-cancel"
          onClick={onCancel}
          disabled={Boolean(submitting)}
        >
          取消
          <kbd data-slot="ask-kbd">ESC</kbd>
        </button>
        <button
          type="button"
          data-slot="ask-user-btn-primary"
          onClick={goNext}
          disabled={primaryDisabled}
        >
          {submitting && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
          {primaryLabel}
          {!submitting && <kbd data-slot="ask-kbd" data-on-dark="true">↵</kbd>}
        </button>
      </div>
    </div>
  )
}
