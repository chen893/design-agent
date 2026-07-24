import { memo, useMemo } from 'react'
import type { Part } from '../../../types'
import { buildBlocks, hasConclusionText } from './buildBlocks'
import { AgentCard } from './AgentCard'
import { MarkdownBody } from '../MarkdownBody'
import { splitTaskActivity } from './splitTaskActivity'
import { TaskActivityCard } from './TaskActivityCard'
import type { Block } from './types'

interface AssistantTurnProps {
  parts: Part[]
  streaming?: boolean
  /** 回合失败（outcome === 'error'） */
  failed?: boolean
  startedAt?: number
  endedAt?: number
  /** 嵌套在 AgentCard 内时跳过外层间距 */
  nested?: boolean
}

/**
 * 新消息展示入口（对齐 open-design AssistantMessage 信息架构）：
 * TaskActivity（思考+工具）→ 正文 / Agent 卡
 */
export const AssistantTurn = memo(function AssistantTurn({
  parts,
  streaming,
  failed,
  startedAt,
  endedAt,
  nested,
}: AssistantTurnProps) {
  const blocks = useMemo(() => buildBlocks(parts), [parts])
  const { contentBlocks, taskActivity } = useMemo(() => splitTaskActivity(blocks), [blocks])
  const hasConclusion = hasConclusionText(blocks)

  if (parts.length === 0 && !streaming) return null
  if (blocks.length === 0 && !streaming) return null

  return (
    <div
      className={nested ? 'space-y-1' : 'space-y-1.5'}
      data-component="assistant-turn"
    >
      {taskActivity && (
        <TaskActivityCard
          activity={taskActivity}
          hasConclusion={hasConclusion}
          streaming={streaming}
          failed={failed}
          startedAt={startedAt}
          endedAt={endedAt}
        />
      )}

      {contentBlocks.map((block, i) => (
        <ContentBlock
          key={contentKey(block, i)}
          block={block}
          allParts={parts}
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
  if (block.kind === 'agent') return `agent-${block.part.id}`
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
  allParts,
  streaming,
  showCursor,
}: {
  block: Block
  allParts: Part[]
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
  if (block.kind === 'agent') {
    return (
      <AgentCard
        part={block.part}
        allParts={allParts}
        streaming={streaming}
        renderNested={(childParts, nestedStreaming) => (
          <AssistantTurn parts={childParts} streaming={nestedStreaming} nested />
        )}
      />
    )
  }
  return null
}
