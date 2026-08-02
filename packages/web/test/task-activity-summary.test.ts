import { describe, expect, it } from 'vitest'
import { summarizeTaskActivity } from '../src/features/chat/message/taskActivitySummary'
import type { TaskActivityEntry } from '../src/features/chat/message/types'

function tool(status: 'completed' | 'error'): TaskActivityEntry {
  return {
    kind: 'tool',
    part: {
      id: `part-${status}`,
      type: 'tool',
      toolUseId: `tool-${status}`,
      name: status === 'completed' ? 'Write' : 'Glob',
      state: status === 'completed'
        ? { status, input: {}, output: 'ok' }
        : { status, input: {}, error: 'temporary failure' },
    },
  }
}

describe('summarizeTaskActivity', () => {
  const entries = [tool('error'), tool('completed')]

  it('uses the successful run outcome instead of historical recovered errors', () => {
    expect(summarizeTaskActivity(entries, { running: false, outcome: 'ok' })).toEqual({
      stateLabel: '已完成',
      runState: 'completed',
      statsText: '2 步 · 1 写入',
    })
  })

  it('shows tool error counts when the run itself failed', () => {
    expect(summarizeTaskActivity(entries, { running: false, outcome: 'error' })).toEqual({
      stateLabel: '未完成',
      runState: 'error',
      statsText: '2 步 · 1 写入 · 1 失败',
    })
  })

  it('keeps user stop distinct from success and failure', () => {
    expect(summarizeTaskActivity(entries, { running: false, outcome: 'aborted' })).toEqual({
      stateLabel: '已停止',
      runState: 'stopped',
      statsText: '2 步 · 1 写入',
    })
  })
})
