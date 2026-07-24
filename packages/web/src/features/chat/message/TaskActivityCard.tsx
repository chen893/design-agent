import { useEffect, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { ThinkingBlock } from './ThinkingBlock'
import { ToolFamilyGroup } from './ToolFamilyGroup'
import { ToolRow, toolHasError } from './ToolRow'
import type { TaskActivity, TaskActivityEntry } from './types'
import { useLiveElapsed } from './useLiveElapsed'

/**
 * 回合级过程审计卡：始终展示完整历史（思考 + 工具）；
 * 运行中默认展开，结束后可折叠。
 */
export function TaskActivityCard({
  activity,
  streaming,
  failed,
  startedAt,
  endedAt,
}: {
  activity: TaskActivity
  streaming?: boolean
  failed?: boolean
  startedAt?: number
  endedAt?: number
}) {
  const { entries, trailingThinking } = activity
  const [open, setOpen] = useState(true)
  const [userToggled, setUserToggled] = useState(false)

  // 运行中强制展开；结束后若用户没手动操作过则收起
  useEffect(() => {
    if (userToggled) return
    setOpen(!!streaming)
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
