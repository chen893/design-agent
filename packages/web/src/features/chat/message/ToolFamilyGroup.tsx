import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { ToolPart } from '../../../types'
import { familySummaryLabel } from './buildBlocks'
import type { ToolFamily } from './constants'
import { TOOL_LABELS } from './constants'
import { ToolRow, toolHasError } from './ToolRow'

/**
 * 同族工具折叠组：上下文 / 写入 / 编辑 / 命令。
 * 多个时默认收起为摘要 pill，展开看明细。
 */
export function ToolFamilyGroup({
  items,
  family,
  streaming,
}: {
  items: ToolPart[]
  family: ToolFamily
  streaming?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const running = items.some((p) => {
    const s = p.state.status
    return s === 'pending' || s === 'running'
  })
  const hasError = items.some((p) => toolHasError(p, streaming))
  const allDone = !running && !hasError && items.every((p) =>
    p.state.status === 'completed' || p.state.status === 'stopped',
  )

  const head = familySummaryLabel(family, items.length)
  const detail = family === 'context' ? contextSummary(items) : null

  const tail = streaming && running
    ? '进行中'
    : hasError
      ? '失败'
      : allDone
        ? '完成'
        : null

  const title = expanded && family === 'context' ? '已收集上下文' : head

  return (
    <div className="py-0.5" data-component="tool-family-group" data-family={family}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        data-component="context-tool-group-trigger"
        className="w-full text-left"
      >
        <span data-slot="context-tool-group-arrow" aria-hidden>
          <ChevronDown size={11} className={`transition-transform ${expanded ? 'rotate-90' : ''}`} />
        </span>
        <span data-slot="context-tool-group-title">
          <span className={streaming && running ? 'shimmer-text' : undefined}>{title}</span>
          {detail && (
            <>
              <span className="text-[var(--color-text-faint)]">·</span>
              <span className="truncate text-[var(--color-text-muted)]">{detail}</span>
            </>
          )}
          {tail && !detail && (
            <>
              <span className="text-[var(--color-text-faint)]">·</span>
              <span className={hasError ? 'text-[var(--color-state-danger-fg)]' : 'text-[var(--color-text-muted)]'}>
                {tail}
              </span>
            </>
          )}
          {tail && detail && !expanded && (
            <>
              <span className="text-[var(--color-text-faint)]">·</span>
              <span className={hasError ? 'text-[var(--color-state-danger-fg)]' : 'text-[var(--color-text-muted)]'}>
                {tail}
              </span>
            </>
          )}
        </span>
      </button>
      {expanded && (
        <div data-component="context-tool-group-list">
          {items.map((part) => (
            <ToolRow key={part.id} part={part} streaming={streaming} compact />
          ))}
        </div>
      )}
    </div>
  )
}

function contextSummary(items: ToolPart[]): string {
  const counts: Record<string, number> = {}
  for (const part of items) {
    counts[part.name] = (counts[part.name] || 0) + 1
  }
  return Object.entries(counts)
    .map(([name, count]) => `${count} ${TOOL_LABELS[name] || name}`)
    .join(' · ')
}
