/**
 * Project Claude SDK SessionMessage[] → shared Message[] (history path).
 * Same Part model as live SSE — browser never sees raw SDK types.
 *
 * Subagent transcripts live alongside the main session under
 * `.claude/projects/<cwd-key>/<claudeSessionId>/subagents/agent-<id>.jsonl`
 * (same CLAUDE_CONFIG_DIR + session id as getSessionMessages). They are
 * folded onto the parent Agent/Task tool via parent_tool_use_id — not stored
 * in `.data`.
 */
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk'
import {
  getSessionMessages,
  listSubagents,
  getSubagentMessages,
} from '@anthropic-ai/claude-agent-sdk'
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

function partsFromAssistantBlocks(
  blocks: Record<string, unknown>[],
  parentToolUseId: string | null,
): Part[] {
  const parts: Part[] = []
  for (const b of blocks) {
    const t = b.type as string
    if (t === 'thinking' || t === 'reasoning') {
      const thinking = (b.thinking as string) || (b.text as string) || ''
      const p = buildReasoningPart(thinking, parentToolUseId)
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
 *
 * Only for the **main** (parent) Claude session transcript. Subagent JSONLs
 * must be folded via {@link foldSubagentMessages} — concatenating them here
 * incorrectly promotes subagent user prompts to top-level chat bubbles and
 * detaches nested parts from the parent Agent tool card.
 */
export function projectSessionMessages(
  sessionId: string,
  sdkMessages: SessionMessage[],
): Message[] {
  const out: Message[] = []
  let currentAssistant: AssistantMessage | null = null

  const flushAssistant = () => {
    if (currentAssistant) {
      out.push(currentAssistant)
      currentAssistant = null
    }
  }

  for (const sm of sdkMessages) {
    if (sm.type === 'system') continue
    const parentToolUseId = sm.parent_tool_use_id
    const blocks = contentBlocks(sm)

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
            completedAt: am.completedAt,
          }
        }
        continue
      }
      flushAssistant()
      const text = userTextFromBlocks(blocks)
      if (!text) continue
      const um: UserMessage = {
        id: sm.uuid,
        sessionId,
        role: 'user',
        text,
        createdAt: Date.now(),
      }
      out.push(um)
      continue
    }

    if (sm.type === 'assistant') {
      const parts = partsFromAssistantBlocks(blocks, parentToolUseId ?? null)
      if (!parts.length) continue

      if (parentToolUseId && currentAssistant) {
        currentAssistant = {
          ...currentAssistant,
          parts: [...currentAssistant.parts, ...parts],
        }
      } else if (currentAssistant && !parentToolUseId) {
        currentAssistant = {
          ...currentAssistant,
          parts: [...currentAssistant.parts, ...parts],
        }
      } else if (!parentToolUseId) {
        flushAssistant()
        currentAssistant = {
          id: sm.uuid,
          sessionId,
          role: 'assistant',
          parts,
          createdAt: Date.now(),
        }
      }
      // parentToolUseId without currentAssistant → drop (belongs in foldSubagentMessages)
    }
  }
  flushAssistant()
  return out
}

/**
 * Project a subagent transcript into Parts tagged with parentToolUseId,
 * then append them onto the parent assistant message that owns that Agent/Task tool.
 */
export function foldSubagentMessages(
  messages: Message[],
  subSdkMessages: SessionMessage[],
): Message[] {
  if (subSdkMessages.length === 0) return messages

  let parts: Part[] = []
  let parentToolUseId: string | null = null

  for (const sm of subSdkMessages) {
    if (sm.parent_tool_use_id) parentToolUseId = sm.parent_tool_use_id
    const blocks = contentBlocks(sm)

    if (sm.type === 'assistant') {
      const built = partsFromAssistantBlocks(blocks, sm.parent_tool_use_id ?? parentToolUseId)
      if (built.length) parts = [...parts, ...built]
      continue
    }

    if (sm.type === 'user' && isToolResultOnly(blocks)) {
      parts = applyToolResultsToParts(parts, blocks)
      continue
    }
    // Skip subagent user prompts — they are dispatch text, not chat turns
  }

  if (!parentToolUseId || parts.length === 0) return messages

  let attached = false
  const next = messages.map((m) => {
    if (m.role !== 'assistant') return m
    if (!findToolPart(m.parts, parentToolUseId!)) return m
    attached = true
    return { ...m, parts: [...m.parts, ...parts] }
  })
  if (!attached) {
    console.warn(
      `[transcript] subagent parts (${parts.length}) orphaned; parent tool ${parentToolUseId} not found`,
    )
  }
  return next
}

/**
 * Load transcript for a Design session via Claude session id.
 * Folds top-level subagent transcripts when listSubagents is available.
 */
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

  let messages = projectSessionMessages(designSessionId, sdkMessages)

  try {
    const agentIds = await listSubagents(session.claudeSessionId, { dir })
    console.log(
      `[transcript] listSubagents → ${agentIds.length} agent(s) for ${session.claudeSessionId.slice(0, 8)}…`,
    )
    for (const agentId of agentIds) {
      try {
        const sub = await getSubagentMessages(session.claudeSessionId, agentId, { dir })
        const before = messages.reduce(
          (n, m) => n + (m.role === 'assistant' ? m.parts.length : 0),
          0,
        )
        messages = foldSubagentMessages(messages, sub)
        const after = messages.reduce(
          (n, m) => n + (m.role === 'assistant' ? m.parts.length : 0),
          0,
        )
        console.log(
          `[transcript] folded subagent ${agentId}: +${after - before} part(s) from ${sub.length} SDK msg(s)`,
        )
      } catch (e) {
        console.warn(`[transcript] getSubagentMessages failed for ${agentId}:`, (e as Error).message)
      }
    }
  } catch (e) {
    console.warn(`[transcript] listSubagents failed:`, (e as Error).message)
  }

  return messages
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
