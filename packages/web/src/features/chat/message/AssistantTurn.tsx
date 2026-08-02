import { memo, useMemo } from 'react'
import type { MessageOutcome, Part } from '../../../types'
import { buildBlocks, hasConclusionText } from './buildBlocks'
import { MarkdownBody } from '../MarkdownBody'
import { splitTaskActivity } from './splitTaskActivity'
import { TaskActivityCard } from './TaskActivityCard'
import type { Block } from './types'

interface AssistantTurnProps {
  parts: Part[]
  streaming?: boolean
  outcome?: MessageOutcome
  startedAt?: number
  endedAt?: number
}

/**
 * 新消息展示入口（对齐 open-design AssistantMessage 信息架构）：
 * TaskActivity（思考+工具）→ 正文
 */
export const AssistantTurn = memo(function AssistantTurn({
  parts,
  streaming,
  outcome,
  startedAt,
  endedAt,
}: AssistantTurnProps) {
  const blocks = useMemo(() => buildBlocks(parts), [parts])
  const { contentBlocks, taskActivity } = useMemo(() => splitTaskActivity(blocks), [blocks])
  const hasConclusion = hasConclusionText(blocks)

  if (parts.length === 0 && !streaming) return null
  if (blocks.length === 0 && !streaming) return null

  return (
    <div
      className="space-y-1.5"
      data-component="assistant-turn"
    >
      {taskActivity && (
        <TaskActivityCard
          activity={taskActivity}
          streaming={streaming}
          outcome={outcome}
          startedAt={startedAt}
          endedAt={endedAt}
        />
      )}

      {contentBlocks.map((block, i) => (
        <ContentBlock
          key={contentKey(block, i)}
          block={block}
          streaming={streaming}
          showCursor={!!streaming && isLastTextBlock(contentBlocks, i)}
        />
      ))}

      {streaming && !hasConclusion && !taskActivity && (
        <div
          className="flex items-center gap-1 text-[var(--color-text-faint)]"
          role="status"
          aria-live="polite"
          aria-label="执行中"
        >
          <span className="thinking-dots flex gap-0.5" aria-hidden>
            <span className="h-1 w-1 rounded-full bg-current" />
            <span className="h-1 w-1 rounded-full bg-current" />
            <span className="h-1 w-1 rounded-full bg-current" />
          </span>
        </div>
      )}
    </div>
  )
})

function contentKey(block: Block, index: number): string {
  if (block.kind === 'text') return `text-${index}`
  return `${block.kind}-${index}`
}

function isLastTextBlock(blocks: Block[], index: number): boolean {
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i]!.kind === 'text') return i === index
  }
  return false
}

function ContentBlock({
  block,
  streaming,
  showCursor,
}: {
  block: Block
  streaming?: boolean
  showCursor?: boolean
}) {
  if (block.kind === 'text') {
    return (
      <div data-component="text-part" className="my-1.5">
        <MarkdownBody text={block.text} />
        {showCursor && (
          <span className="stream-caret" aria-hidden />
        )}
      </div>
    )
  }
  return null
}
