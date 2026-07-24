import type { Block, TaskActivity, TaskActivityEntry } from './types'

/**
 * 把思考 + 普通工具收进回合级审计轨；正文与 Agent 卡留在 content。
 * 同族多工具（context / write / edit / bash）收成 tool-group 摘要。
 */
export function splitTaskActivity(blocks: Block[]): {
  contentBlocks: Block[]
  taskActivity: TaskActivity | null
} {
  const contentBlocks: Block[] = []
  const entries: TaskActivityEntry[] = []

  for (const block of blocks) {
    if (block.kind === 'thinking') {
      entries.push({
        kind: 'thinking',
        text: block.text,
        ...(block.startedAt != null ? { startedAt: block.startedAt } : {}),
        ...(block.endedAt != null ? { endedAt: block.endedAt } : {}),
      })
      continue
    }
    if (block.kind === 'tool-group') {
      if (block.family !== 'other' && block.items.length > 1) {
        entries.push({ kind: 'tool-group', items: block.items, family: block.family })
      } else {
        for (const part of block.items) {
          entries.push({ kind: 'tool', part })
        }
      }
      continue
    }
    // text | agent
    contentBlocks.push(block)
  }

  return {
    contentBlocks,
    taskActivity: entries.length > 0
      ? {
          entries,
          trailingThinking: blocks.at(-1)?.kind === 'thinking',
        }
      : null,
  }
}
