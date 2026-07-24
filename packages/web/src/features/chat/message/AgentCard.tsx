import { useMemo, useState, type ReactNode } from 'react'
import { AlertCircle, CheckCircle2, ChevronDown, Loader2, Square } from 'lucide-react'
import type { Part, ToolPart, ToolState } from '../../../types'
import { nestedPartsFor } from './buildBlocks'
import { TOOL_LABELS } from './constants'

type DisplayStatus = ToolState['status']

function displayStatus(state: ToolState, streaming?: boolean): DisplayStatus {
  if (!streaming && (state.status === 'pending' || state.status === 'running')) return 'stopped'
  return state.status
}

function findLastPreviewText(parts: Part[]): string | undefined {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]!
    if (p.type === 'text' || p.type === 'reasoning') {
      const text = p.text.trim()
      if (text) return text
    }
  }
  return undefined
}

export function AgentCard({
  part,
  allParts,
  streaming,
  renderNested,
}: {
  part: ToolPart
  allParts: Part[]
  streaming?: boolean
  /** 由父级注入，避免与 AssistantTurn 循环依赖 */
  renderNested: (childParts: Part[], nestedStreaming?: boolean) => ReactNode
}) {
  const status = displayStatus(part.state, streaming)
  const input = (part.state.input || {}) as Record<string, unknown>
  const description = (input.description as string) || (input.prompt as string) || '执行子任务'
  const subagentType = (input.subagent_type as string) || (input.agent_type as string) || (TOOL_LABELS[part.name] || '子 Agent')
  const progress = part.state.status === 'running' ? part.state.progress : undefined

  const childParts = useMemo(() => nestedPartsFor(allParts, part.toolUseId), [allParts, part.toolUseId])
  const [expanded, setExpanded] = useState(false)

  const isError = status === 'error'
  const isStopped = status === 'stopped'
  const isPending = status === 'pending' || status === 'running'
  const isSuccess = status === 'completed'
  const hasBody = childParts.length > 0 || !!progress || isPending
  const statusLabel = isError ? '失败' : isSuccess ? '已完成' : isStopped ? '已停止' : '执行中'
  const previewText = !expanded && isPending ? (progress || findLastPreviewText(childParts)) : undefined

  return (
    <div className="my-2 w-full min-w-0" role="group" aria-label={`子 Agent：${description}`}>
      <div data-component="task-tool-card">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          data-component="task-tool-surface"
          className="w-full !items-start text-left"
        >
          <span data-component="task-tool-icon" className="mt-0.5">
            {isError ? (
              <AlertCircle size={13} className="text-[var(--color-state-danger-fg)]" aria-hidden />
            ) : isSuccess ? (
              <CheckCircle2 size={13} className="text-[var(--color-text-muted)]" aria-hidden />
            ) : isStopped ? (
              <Square size={11} className="fill-[var(--color-text-faint)] text-[var(--color-text-faint)]" aria-hidden />
            ) : (
              <span data-component="task-tool-spinner">
                <Loader2 size={13} className="animate-spin text-[var(--color-text-muted)]" aria-hidden />
              </span>
            )}
          </span>

          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <span data-component="task-tool-title">{subagentType}</span>
              <span className={`rounded px-1.5 py-0.5 text-[10px] ${
                isError
                  ? 'bg-[var(--color-state-danger-fg)]/10 text-[var(--color-state-danger-fg)]'
                  : 'bg-[var(--color-bg-layer-2)] text-[var(--color-text-muted)]'
              }`}>
                {statusLabel}
              </span>
              {childParts.length > 0 && (
                <span className="text-[10px] text-[var(--color-text-faint)]">{childParts.length} 条事件</span>
              )}
            </span>
            <span className="text-[12px] leading-[1.45] text-[var(--color-text-muted)] break-words whitespace-normal">
              {description}
            </span>
            {previewText && (
              <span className="truncate text-[11px] text-[var(--color-text-faint)]">
                <span className="mr-1 opacity-60">↳</span>{previewText}
              </span>
            )}
          </span>

          {hasBody && (
            <span data-component="task-tool-action" className="!opacity-100 mt-0.5">
              <ChevronDown size={12} className={`transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden />
            </span>
          )}
        </button>
      </div>

      {expanded && (
        <div className="mt-1.5 ml-2 max-h-96 overflow-y-auto overscroll-contain border-l border-[var(--color-border-base)]/50 pl-3">
          {childParts.length === 0 ? (
            <div className="py-1 text-[11px] text-[var(--color-text-faint)]">
              {isPending ? (progress ? `↳ ${progress}` : '执行中…') : '暂无详细输出'}
            </div>
          ) : (
            renderNested(childParts, isPending && streaming)
          )}
        </div>
      )}
    </div>
  )
}
