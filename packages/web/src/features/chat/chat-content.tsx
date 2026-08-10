import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, Check, Copy, Layers, Monitor } from 'lucide-react'
import type { Message } from '../../types.js'
import { messagePreviewText } from '../../types.js'
import { BrandMark } from '../../shared/ui/BrandMark.js'
import { AssistantTurn } from './message/index.js'

interface Props {
  messages: Message[]
  isRunning: boolean
  canvasTitleById: ReadonlyMap<string, string>
}

export function ChatContent({ messages, isRunning, canvasTitleById }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [showScrollButton, setShowScrollButton] = useState(false)
  const userScrolledUp = useRef(false)

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior })
  }, [])

  function handleScroll() {
    const element = scrollRef.current
    if (!element) return
    const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight
    const atBottom = distanceFromBottom < 40
    userScrolledUp.current = !atBottom
    setShowScrollButton(!atBottom)
  }

  useEffect(() => {
    if (!userScrolledUp.current) scrollToBottom('smooth')
  }, [messages, scrollToBottom])

  useEffect(() => {
    if (!isRunning) return
    userScrolledUp.current = false
    scrollToBottom('auto')
  }, [isRunning, scrollToBottom])

  return (
    <div className="relative flex-1 overflow-hidden">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="h-full overflow-y-auto overscroll-contain px-4 py-6 sm:px-6"
        role="region"
        aria-label="对话消息"
        aria-live="polite"
      >
        <div className="mx-auto max-w-[720px]">
          {messages.length === 0 && (
            <div className="flex h-40 items-center justify-center text-[13px] text-[var(--color-text-faint)]">
              发送消息开始设计
            </div>
          )}

          {messages.map((message, index) => {
            const isLastAssistant = message.role === 'assistant' && index === messages.length - 1
            return (
              <MessageRow
                key={message.id}
                message={message}
                streaming={isLastAssistant && isRunning}
                canvasTitleById={canvasTitleById}
              />
            )
          })}
        </div>
      </div>

      {showScrollButton && (
        <button
          onClick={() => {
            userScrolledUp.current = false
            scrollToBottom('smooth')
          }}
          className="absolute bottom-4 left-1/2 z-20 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-[var(--radius-lg)] border border-[var(--color-border-base)] bg-[var(--color-bg-base)] shadow-[var(--elevation-floating)] transition-opacity hover:bg-[var(--color-bg-layer-1)]"
          title="滚动到底部"
          aria-label="滚动到底部"
        >
          <ArrowDown size={14} className="text-[var(--color-text-muted)]" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

const MessageRow = memo(function MessageRow({
  message,
  streaming,
  canvasTitleById,
}: {
  message: Message
  streaming?: boolean
  canvasTitleById: ReadonlyMap<string, string>
}) {
  const [copied, setCopied] = useState(false)
  const preview = useMemo(() => messagePreviewText(message), [message])

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(preview)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {}
  }

  if (message.role === 'user') {
    const delivery = message.delivery
    const isDropped = delivery === 'dropped'
    return (
      <div className="mb-5" data-component="session-turn">
        <div data-component="user-message" data-delivery={delivery || 'accepted'}>
          <div data-slot="user-message-body">
            {isDropped && (
              <div
                data-slot="user-message-delivery"
                className="mb-1.5 flex items-center justify-end gap-1.5 text-[11px] text-[var(--color-text-faint)]"
                role="status"
              >
                <span>未执行</span>
              </div>
            )}
            <div data-slot="user-message-text">{message.text}</div>
            {message.canvasAttachments?.length ? (
              <div
                className="mt-2 flex flex-wrap justify-end gap-1.5"
                aria-label="本轮画布上下文"
              >
                {message.canvasAttachments.map((attachment) => {
                  const id = attachment.kind === 'canvas_section'
                    ? attachment.sectionId
                    : attachment.frameId
                  const title = canvasTitleById.get(id)
                    ?? (attachment.kind === 'canvas_section' ? 'Section' : 'Frame')
                  return (
                    <span
                      key={`${attachment.kind}:${id}`}
                      className="flex h-6 max-w-48 items-center gap-1 border border-[var(--color-border-base)] px-2 text-[10px] text-[var(--color-text-faint)]"
                      title={title}
                    >
                      {attachment.kind === 'canvas_section'
                        ? <Layers size={10} />
                        : <Monitor size={10} />}
                      <span className="truncate">{title}</span>
                    </span>
                  )
                })}
              </div>
            ) : null}
            <div data-slot="user-message-copy-wrapper">
              <button
                onClick={handleCopy}
                className="flex items-center gap-1 text-[11px] text-[var(--color-text-faint)] hover:text-[var(--color-text-muted)]"
                aria-label="复制消息"
              >
                {copied
                  ? <Check size={11} aria-hidden="true" />
                  : <Copy size={11} aria-hidden="true" />}
                {copied ? '已复制' : '复制'}
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const parts = message.parts
  if (parts.length === 0 && !streaming) return null

  return (
    <div className="mb-10" data-component="session-turn">
      <div data-component="assistant-message">
        <div data-slot="turn-avatar" aria-hidden="true">
          <BrandMark size={11} />
        </div>
        <div data-slot="session-turn-assistant-content" className="w-full">
          <AssistantTurn
            parts={parts}
            streaming={streaming}
            outcome={message.outcome}
            startedAt={message.createdAt}
            endedAt={message.completedAt}
          />
        </div>
      </div>
    </div>
  )
})
