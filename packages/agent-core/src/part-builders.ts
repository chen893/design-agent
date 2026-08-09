/**
 * Part builders — SDK content blocks → shared Part shapes.
 * No truncation of text/reasoning; UI may truncate for display.
 */
import { randomUUID } from 'node:crypto'
import type {
  AgentPart,
  AgentToolPart,
  AgentToolState,
} from '@design-agent/shared'

/** 剥离模型偶发泄漏的 think 标记；清洗后为空则视为不可展示。 */
export function sanitizeAgentVisibleText(text: string): string {
  return text
    .replace(/<\/?think>/gi, '')
    .replace(/\u200b/g, '')
    .trim()
}

/** Remove internal tool-retry guidance before it reaches persisted runtime state. */
export function sanitizePublicToolError(text: string): string {
  const withoutRuntimeGuidance = text.replace(
    /<runtime-correction>[\s\S]*?<\/runtime-correction>/gi,
    '',
  )
  return sanitizeAgentVisibleText(withoutRuntimeGuidance).slice(0, 2_000) || '工具执行失败'
}

export function buildTextPart(
  text: string,
  parentToolUseId?: string | null,
  id?: string,
): AgentPart | null {
  const cleaned = sanitizeAgentVisibleText(text)
  if (!cleaned) return null
  return {
    id: id ?? randomUUID(),
    type: 'text',
    text: cleaned,
    parentToolUseId: parentToolUseId ?? null,
  }
}

export function buildReasoningPart(
  thinking: string,
  parentToolUseId?: string | null,
  id?: string,
  timing?: { startedAt?: number; endedAt?: number },
): AgentPart | null {
  const cleaned = sanitizeAgentVisibleText(thinking)
  if (!cleaned) return null
  return {
    id: id ?? randomUUID(),
    type: 'reasoning',
    text: cleaned,
    parentToolUseId: parentToolUseId ?? null,
    ...(timing?.startedAt != null ? { startedAt: timing.startedAt } : {}),
    ...(timing?.endedAt != null ? { endedAt: timing.endedAt } : {}),
  }
}

export function buildToolPart(
  block: Record<string, unknown>,
  parentToolUseId?: string | null,
  id?: string,
): AgentToolPart {
  const name = (block.name as string) || 'unknown'
  const input = (block.input as Record<string, unknown>) || {}
  const toolUseId = (block.id as string) || randomUUID()
  return {
    id: id ?? randomUUID(),
    type: 'tool',
    toolUseId,
    name,
    parentToolUseId: parentToolUseId ?? null,
    state: { status: 'pending', input },
  }
}

export function extractToolResultOutput(block: Record<string, unknown>): unknown {
  const content = block.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content
  return content ?? ''
}

export function extractToolResultText(block: Record<string, unknown>): string {
  const content = block.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((c: Record<string, unknown>) => (typeof c.text === 'string' ? c.text : ''))
      .join('\n')
  }
  return ''
}

/**
 * SDK control-channel failures are not tool execution failures. They mean the
 * host can no longer answer a permission/MCP request for this query.
 */
export function isToolControlStreamClosed(resultText: string): boolean {
  const normalized = resultText.replace(/\s+/g, ' ').trim()
  return /^(?:Tool permission request failed:\s*)?(?:Error:\s*)?Stream closed$/i.test(normalized)
}

/** Resolve tool_result is_error with Read false-positive heuristic. */
export function resolveToolResultStatus(
  toolName: string,
  isError: boolean,
  resultText: string,
): 'completed' | 'error' | 'stopped' {
  if (!isError) return 'completed'
  if (isToolControlStreamClosed(resultText)) return 'stopped'
  if (
    toolName === 'AskUserQuestion'
    && /user cancelled|question.*cancelled|ask_user_cancelled|ask_user_timeout|用户.*取消|等待回答超时/i.test(resultText)
  ) {
    return 'stopped'
  }
  if (toolName === 'Read') {
    const looksLikeFileContent = /^\s*\d+[\s→]/m.test(resultText)
    if (looksLikeFileContent && resultText.length > 100) return 'completed'
  }
  return 'error'
}

export function applyToolResultToPart(
  part: AgentToolPart,
  block: Record<string, unknown>,
  isError: boolean,
): AgentToolPart {
  const resultText = extractToolResultText(block)
  const status = resolveToolResultStatus(part.name, isError, resultText)
  const output = extractToolResultOutput(block)
  const input = part.state.input
  const state: AgentToolState =
    status === 'error'
      ? { status: 'error', input, error: sanitizePublicToolError(resultText) }
      : status === 'stopped'
        ? { status: 'stopped', input }
      : { status: 'completed', input, output }
  return { ...part, state }
}

export function withToolProgress(part: AgentToolPart, progress: string): AgentToolPart {
  const input = part.state.input
  if (part.state.status === 'completed' || part.state.status === 'error' || part.state.status === 'stopped') {
    return part
  }
  return {
    ...part,
    state: { status: 'running', input, progress },
  }
}
