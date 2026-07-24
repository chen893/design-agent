import { useEffect, useState } from 'react'
import { ChevronDown, Loader2, Search, Wrench } from 'lucide-react'
import { familySummaryLabel } from './buildBlocks'
import { ThinkingBlock } from './ThinkingBlock'
import { ToolFamilyGroup } from './ToolFamilyGroup'
import { ToolRow, ToolSummaryRow, toolHasError } from './ToolRow'
import type { TaskActivity, TaskActivityEntry } from './types'
import { useLiveElapsed } from './useLiveElapsed'

/**
 * 回合级过程审计卡（对齐 open-design TaskActivityCard）：
 * - 运行中且尚无结论：只显示当前活动行
 * - 有结论或结束后：Working/Done disclosure + accordion
 */
export function TaskActivityCard({
  activity,
  hasConclusion,
  streaming,
  failed,
  startedAt,
  endedAt,
}: {
  activity: TaskActivity
  hasConclusion: boolean
  streaming?: boolean
  failed?: boolean
  startedAt?: number
  endedAt?: number
}) {
  const { entries, trailingThinking } = activity
  const [open, setOpen] = useState(!!streaming)
  const [userToggled, setUserToggled] = useState(false)

  useEffect(() => {
    if (!userToggled) setOpen(!!streaming)
  }, [streaming, userToggled])

  const running = !!streaming
  const hasError =
    !running
    && (failed
      || entries.some((e) => {
        if (e.kind === 'tool') return toolHasError(e.part, streaming)
        if (e.kind === 'tool-group') return e.items.some((p) => toolHasError(p, streaming))
        return false
      }))

  const stateLabel = running ? '工作中…' : hasError ? '未完成' : '已完成'
  const runState = running ? 'running' : hasError ? 'error' : 'completed'
  const elapsed = useLiveElapsed(running, startedAt, endedAt)

  const currentIndex = entries.length - 1
  const currentEntry = currentIndex >= 0 ? entries[currentIndex] : undefined

  if (running && !hasConclusion && currentEntry) {
    return (
      <div
        className="task-activity task-activity-current"
        data-run-state="running"
        data-testid="task-activity-current"
        aria-live="polite"
        aria-atomic="true"
      >
        <div key={entryKey(currentEntry, currentIndex)} className="task-activity-current-row">
          <CurrentActivityRow entry={currentEntry} streaming />
        </div>
      </div>
    )
  }

  return (
    <div className={`task-activity${open ? ' is-open' : ''}`} data-component="task-activity">
      <button
        type="button"
        className={`task-activity-toggle task-state-${runState}${running ? ' running' : ''}`}
        onClick={() => {
          setUserToggled(true)
          setOpen((v) => !v)
        }}
        aria-expanded={open}
        data-run-state={runState}
        data-testid="task-activity-toggle"
      >
        <span className={`task-activity-summary${running ? ' shimmer-text' : ''}`}>{stateLabel}</span>
        {elapsed ? <span className="task-activity-elapsed">{elapsed}</span> : null}
        <span className="task-activity-chev" aria-hidden>
          <ChevronDown size={13} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
        </span>
      </button>
      <div
        className={`accordion-collapsible${open ? ' open' : ''}`}
        aria-hidden={!open}
      >
        <div className="accordion-collapsible-inner">
          <div className="task-activity-body">
            {entries.map((entry, index) => (
              <ActivityEntry
                key={entryKey(entry, index)}
                entry={entry}
                streaming={streaming}
                thinkingStreaming={
                  !!streaming && trailingThinking && index === entries.length - 1
                }
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

function entryKey(entry: TaskActivityEntry, index: number): string {
  if (entry.kind === 'thinking') return `thinking-${index}`
  if (entry.kind === 'tool-group') return `group-${entry.family}-${entry.items[0]?.id ?? index}`
  return `tool-${entry.part.id}`
}

function CurrentActivityRow({
  entry,
  streaming,
}: {
  entry: TaskActivityEntry
  streaming?: boolean
}) {
  if (entry.kind === 'thinking') {
    return (
      <div className="task-activity-current-thinking-wrap">
        <div className="task-activity-current-thinking">
          <span className="thinking-status is-running" aria-hidden>
            <Loader2 size={12} className="animate-spin" />
          </span>
          <span className="shimmer-text text-[13px] font-medium text-[var(--color-text-muted)]">
            思考中…
          </span>
        </div>
        {/* 运行中也挂载 ThinkingBlock：有正文即可展开看流式/整块思考，并正确计时 */}
        {entry.text.trim() && (
          <ThinkingBlock
            text={entry.text}
            streaming
            startedAt={entry.startedAt}
            endedAt={entry.endedAt}
          />
        )}
      </div>
    )
  }
  if (entry.kind === 'tool-group') {
    const Icon = entry.family === 'context' ? Search : Wrench
    return (
      <div className="task-activity-current-thinking">
        <span className="thinking-status is-running" aria-hidden>
          <Loader2 size={12} className="animate-spin" />
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Icon size={12} className="text-[var(--color-text-faint)]" aria-hidden />
          <span className="shimmer-text text-[13px] font-medium text-[var(--color-text-muted)]">
            {familySummaryLabel(entry.family, entry.items.length)}
          </span>
        </span>
      </div>
    )
  }
  return (
    <div className="task-activity-current-thinking">
      <span className="thinking-status is-running" aria-hidden>
        <Loader2 size={12} className="animate-spin" />
      </span>
      <ToolSummaryRow part={entry.part} streaming={streaming} />
    </div>
  )
}

function ActivityEntry({
  entry,
  streaming,
  thinkingStreaming,
}: {
  entry: TaskActivityEntry
  streaming?: boolean
  thinkingStreaming?: boolean
}) {
  if (entry.kind === 'thinking') {
    return (
      <ThinkingBlock
        text={entry.text}
        streaming={thinkingStreaming}
        startedAt={entry.startedAt}
        endedAt={entry.endedAt}
      />
    )
  }
  if (entry.kind === 'tool-group') {
    return <ToolFamilyGroup items={entry.items} family={entry.family} streaming={streaming} />
  }
  return <ToolRow part={entry.part} streaming={streaming} />
}
