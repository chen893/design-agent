/**
 * Project Claude SDK SessionMessage[] → shared Message[] (history path).
 * Same Part model as live SSE — browser never sees raw SDK types.
 */
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk'
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk'
import type {
  AssistantMessage,
  Message,
  Part,
  ToolPart,
  UserMessage,
} from '@design-agent/shared'
import {
  applyToolResultToPart,
  buildReasoningPart,
  buildTextPart,
  buildToolPart,
  sanitizeAgentVisibleText,
} from './part-builders.js'
import { getSession } from './session-store/index.js'
import { PROJECT_CLAUDE_DIR } from './paths.js'

/** Ensure SDK session APIs read transcripts under repo `.claude`, not `~/.claude`. */
function ensureClaudeConfigDir(): void {
  if (!process.env.CLAUDE_CONFIG_DIR) {
    process.env.CLAUDE_CONFIG_DIR = PROJECT_CLAUDE_DIR
  }
}

function messagePayload(sm: SessionMessage): { role?: string; content?: unknown } {
  const m = sm.message
  if (m && typeof m === 'object') return m as { role?: string; content?: unknown }
  return {}
}

function contentBlocks(sm: SessionMessage): Record<string, unknown>[] {
  const content = messagePayload(sm).content
  if (typeof content === 'string') {
    return content.trim() ? [{ type: 'text', text: content }] : []
  }
  if (Array.isArray(content)) return content as Record<string, unknown>[]
  return []
}

function userTextFromBlocks(blocks: Record<string, unknown>[]): string | null {
  const texts: string[] = []
  for (const b of blocks) {
    if (b.type === 'text' && typeof b.text === 'string') {
      const t = sanitizeAgentVisibleText(b.text)
      if (t) texts.push(t)
    }
  }
  return texts.length ? texts.join('\n') : null
}

function isToolResultOnly(blocks: Record<string, unknown>[]): boolean {
  return blocks.length > 0 && blocks.every((b) => b.type === 'tool_result')
}

function parseSdkTimestamp(sm: SessionMessage): number {
  const raw = (sm as { timestamp?: unknown }).timestamp
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string') {
    const n = Date.parse(raw)
    if (!Number.isNaN(n)) return n
  }
  return Date.now()
}

function partsFromAssistantBlocks(
  blocks: Record<string, unknown>[],
  parentToolUseId: string | null,
  timing?: { startedAt: number; endedAt: number },
): Part[] {
  const parts: Part[] = []
  for (const b of blocks) {
    const t = b.type as string
    if (t === 'thinking' || t === 'reasoning') {
      const thinking = (b.thinking as string) || (b.text as string) || ''
      const p = buildReasoningPart(
        thinking,
        parentToolUseId,
        undefined,
        timing ? { startedAt: timing.startedAt, endedAt: timing.endedAt } : undefined,
      )
      if (p) parts.push(p)
    } else if (t === 'text') {
      const text = (b.text as string) || ''
      if (text.trim().startsWith('```')) continue
      const p = buildTextPart(text, parentToolUseId)
      if (p) parts.push(p)
    } else if (t === 'tool_use') {
      parts.push(buildToolPart(b, parentToolUseId))
    }
  }
  return parts
}

function findToolPart(parts: Part[], toolUseId: string): ToolPart | undefined {
  return parts.find((p): p is ToolPart => p.type === 'tool' && p.toolUseId === toolUseId)
}

function applyToolResultsToParts(
  parts: Part[],
  blocks: Record<string, unknown>[],
): Part[] {
  let next = [...parts]
  for (const b of blocks) {
    if (b.type !== 'tool_result') continue
    const toolUseId = b.tool_use_id as string
    const idx = next.findIndex((p) => p.type === 'tool' && p.toolUseId === toolUseId)
    if (idx < 0) continue
    const part = next[idx] as ToolPart
    next[idx] = applyToolResultToPart(part, b, b.is_error === true)
  }
  return next
}

/**
 * Project a flat SessionMessage list into UI Message[].
 * Tool results on user rows update the preceding assistant tool parts.
 */
export function projectSessionMessages(
  sessionId: string,
  sdkMessages: SessionMessage[],
): Message[] {
  const out: Message[] = []
  let currentAssistant: AssistantMessage | null = null
  let lastEventAt = 0

  const flushAssistant = () => {
    if (currentAssistant) {
      out.push(currentAssistant)
      currentAssistant = null
    }
  }

  for (const sm of sdkMessages) {
    if (sm.type === 'system') continue
    const parentToolUseId = sm.parent_tool_use_id
    if (parentToolUseId) continue
    const blocks = contentBlocks(sm)
    const at = parseSdkTimestamp(sm)

    if (sm.type === 'user') {
      if (isToolResultOnly(blocks)) {
        if (currentAssistant) {
          const am: AssistantMessage = currentAssistant
          currentAssistant = {
            id: am.id,
            sessionId: am.sessionId,
            role: 'assistant',
            parts: applyToolResultsToParts(am.parts, blocks),
            outcome: am.outcome,
            summary: am.summary,
            createdAt: am.createdAt,
            completedAt: Math.max(am.completedAt ?? am.createdAt, at),
          }
        }
        lastEventAt = at
        continue
      }
      flushAssistant()
      const text = userTextFromBlocks(blocks)
      if (!text) {
        lastEventAt = at
        continue
      }
      const um: UserMessage = {
        id: sm.uuid,
        sessionId,
        role: 'user',
        text,
        createdAt: at,
      }
      out.push(um)
      lastEventAt = at
      continue
    }

    if (sm.type === 'assistant') {
      // 思考耗时：用上一条事件 → 本条 assistant 的时间差估算（transcript 无 stream_event）
      const thinkingStart = lastEventAt > 0 ? lastEventAt : at
      const parts = partsFromAssistantBlocks(
        blocks,
        null,
        { startedAt: thinkingStart, endedAt: at },
      )
      if (!parts.length) {
        lastEventAt = at
        continue
      }

      if (currentAssistant) {
        currentAssistant = {
          ...currentAssistant,
          parts: [...currentAssistant.parts, ...parts],
          completedAt: at,
        }
      } else {
        flushAssistant()
        currentAssistant = {
          id: sm.uuid,
          sessionId,
          role: 'assistant',
          parts,
          createdAt: at,
          completedAt: at,
        }
      }
      lastEventAt = at
    }
  }
  flushAssistant()
  return out
}

/** Load the main transcript for a Design session via Claude session id. */
export async function loadTranscriptMessages(designSessionId: string): Promise<Message[]> {
  const session = await getSession(designSessionId)
  if (!session?.claudeSessionId) return []

  ensureClaudeConfigDir()

  const dir = session.workspacePath
  let sdkMessages: SessionMessage[]
  try {
    sdkMessages = await getSessionMessages(session.claudeSessionId, { dir })
  } catch (e) {
    console.warn(
      `[transcript] getSessionMessages failed for ${session.claudeSessionId}:`,
      (e as Error).message,
    )
    return []
  }

  console.log(
    `[transcript] loaded ${sdkMessages.length} SDK message(s) for ${session.claudeSessionId.slice(0, 8)}…`,
  )

  return projectSessionMessages(designSessionId, sdkMessages)
}

/** Find a tool part by toolUseId across messages (for live patch helpers). */
export function findToolPartInMessages(
  messages: Message[],
  toolUseId: string,
): { messageId: string; part: ToolPart } | null {
  for (const m of messages) {
    if (m.role !== 'assistant') continue
    const part = findToolPart(m.parts, toolUseId)
    if (part) return { messageId: m.id, part }
  }
  return null
}
