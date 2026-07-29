import type { Part, ToolPart } from '../../../types'
import { AGENT_TOOLS, TASK_LIST_TOOLS, toolFamily, type ToolFamily } from './constants'
import { mergeAssistantTextChunks } from './scrub'
import type { Block } from './types'

function isHiddenTaskListTool(part: Part): boolean {
  return part.type === 'tool' && TASK_LIST_TOOLS.has(part.name)
}

/**
 * Parts → 渲染用 Block 列表。
 * - 连续 reasoning / text 合并（含 startedAt/endedAt）
 * - 连续同族工具合并为 tool-group
 * - Agent/Task 单独成块（留给 content 区）
 */
export function buildBlocks(parts: Part[]): Block[] {
  const topLevel = parts.filter((p) => !p.parentToolUseId && !isHiddenTaskListTool(p))
  const blocks: Block[] = []
  let i = 0

  while (i < topLevel.length) {
    const part = topLevel[i]!

    if (part.type === 'reasoning') {
      const texts: string[] = []
      let startedAt: number | undefined
      let endedAt: number | undefined
      while (i < topLevel.length && topLevel[i]!.type === 'reasoning') {
        const r = topLevel[i] as Extract<Part, { type: 'reasoning' }>
        // 保留空白：流式碎片常以 " word" 形式到达，trim 后拼接会丢空格
        if (r.text) texts.push(r.text)
        if (r.startedAt != null) {
          startedAt = startedAt == null ? r.startedAt : Math.min(startedAt, r.startedAt)
        }
        if (r.endedAt != null) {
          endedAt = endedAt == null ? r.endedAt : Math.max(endedAt, r.endedAt)
        }
        i++
      }
      const text = mergeAssistantTextChunks(texts)
      if (text) {
        blocks.push({
          kind: 'thinking',
          text,
          ...(startedAt != null ? { startedAt } : {}),
          ...(endedAt != null ? { endedAt } : {}),
        })
      }
      continue
    }

    if (part.type === 'text') {
      const texts: string[] = []
      while (i < topLevel.length && topLevel[i]!.type === 'text') {
        const t = (topLevel[i] as { text: string }).text
        if (t) texts.push(t)
        i++
      }
      const text = mergeAssistantTextChunks(texts)
      if (text) {
        blocks.push({ kind: 'text', text })
      }
      continue
    }

    // tool
    if (AGENT_TOOLS.has(part.name)) {
      blocks.push({ kind: 'agent', part })
      i++
      continue
    }

    const family = toolFamily(part.name)
    const items: ToolPart[] = [part]
    i++
    while (i < topLevel.length) {
      const next = topLevel[i]!
      if (next.type !== 'tool') break
      if (AGENT_TOOLS.has(next.name) || TASK_LIST_TOOLS.has(next.name)) break
      if (toolFamily(next.name) !== family) break
      if (family === 'other') break
      items.push(next)
      i++
    }
    blocks.push({ kind: 'tool-group', items, family })
  }

  return stripEmptyThinkingBlocks(blocks)
}

function stripEmptyThinkingBlocks(blocks: Block[]): Block[] {
  return blocks.filter((b) => b.kind !== 'thinking' || b.text.trim().length > 0)
}

export function hasConclusionText(blocks: Block[]): boolean {
  return blocks.some((b) => b.kind === 'text' && b.text.trim().length > 0)
}

export function nestedPartsFor(allParts: Part[], toolUseId: string): Part[] {
  const visitedToolUseIds = new Set<string>([toolUseId])
  const queue: string[] = [toolUseId]
  const collected: Part[] = []
  while (queue.length > 0) {
    const currentId = queue.shift()!
    for (const p of allParts) {
      if (p.parentToolUseId !== currentId) continue
      collected.push(p)
      if (p.type === 'tool' && !visitedToolUseIds.has(p.toolUseId)) {
        visitedToolUseIds.add(p.toolUseId)
        queue.push(p.toolUseId)
      }
    }
  }
  return collected.map((p) =>
    p.parentToolUseId === toolUseId ? { ...p, parentToolUseId: undefined } : p,
  )
}

export function familySummaryLabel(family: ToolFamily, count: number): string {
  switch (family) {
    case 'context':
      return '收集上下文'
    case 'write':
      return count > 1 ? `写入 ×${count}` : '写入'
    case 'edit':
      return count > 1 ? `编辑 ×${count}` : '编辑'
    case 'bash':
      return count > 1 ? `命令 ×${count}` : '命令'
    default:
      return count > 1 ? `操作 ×${count}` : '操作'
  }
}
