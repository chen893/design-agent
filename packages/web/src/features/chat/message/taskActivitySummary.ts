import type { TaskActivityEntry } from './types'
import type { MessageOutcome } from '../../../types'

type SummaryOptions = {
  running: boolean
  outcome?: MessageOutcome
}

function toolParts(entries: TaskActivityEntry[]) {
  return entries.flatMap((entry) => {
    if (entry.kind === 'thinking') return []
    return entry.kind === 'tool' ? [entry.part] : entry.items
  })
}

export function summarizeTaskActivity(
  entries: TaskActivityEntry[],
  options: SummaryOptions,
): { stateLabel: string; runState: 'running' | 'error' | 'stopped' | 'completed'; statsText: string } {
  const { running, outcome } = options
  const failed = outcome === 'error'
  const stopped = outcome === 'aborted'
  const parts = toolParts(entries)
  const writes = parts.filter((part) => /^(Write|Edit)$/.test(part.name)).length
  const errors = parts.filter((part) => part.state.status === 'error').length
  const statsText = !running && parts.length > 0
    ? [
        `${parts.length} 步`,
        writes > 0 ? `${writes} 写入` : '',
        failed && errors > 0 ? `${errors} 失败` : '',
      ].filter(Boolean).join(' · ')
    : ''

  return {
    stateLabel: running ? '工作中…' : failed ? '未完成' : stopped ? '已停止' : '已完成',
    runState: running ? 'running' : failed ? 'error' : stopped ? 'stopped' : 'completed',
    statsText,
  }
}
