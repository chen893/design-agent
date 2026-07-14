/**
 * 子 Agent 派发映射：把 SDK Agent tool 返回的 agentId 落到工作空间，
 * 供主 Agent resume（Agent({ resume: agentId })）与空 main 兜底查找。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const AGENT_DISPATCH_MAP_FILENAME = '.agent-dispatch-map.json'

export interface AgentDispatchEntry {
  agentId: string
  toolUseId?: string
  description?: string
  subagentType?: string
  /** 相对 workspace 的 HTML 路径（若可推断） */
  outputHint?: string
  at: number
}

export interface AgentDispatchMap {
  version: 1
  entries: AgentDispatchEntry[]
  /** toolUseId → 最近一次派发（可能尚无 agentId） */
  byToolUseId: Record<string, {
    agentId?: string
    description?: string
    subagentType?: string
    resume?: string
    at: number
  }>
}

const MAX_ENTRIES = 40

export function dispatchMapPath(workspacePath: string): string {
  return join(workspacePath, AGENT_DISPATCH_MAP_FILENAME)
}

export function loadAgentDispatchMap(workspacePath: string): AgentDispatchMap {
  const path = dispatchMapPath(workspacePath)
  if (!existsSync(path)) {
    return { version: 1, entries: [], byToolUseId: {} }
  }
  try {
    const raw = JSON.parse(readFileSync(path, 'utf-8')) as Partial<AgentDispatchMap>
    return {
      version: 1,
      entries: Array.isArray(raw.entries) ? raw.entries : [],
      byToolUseId: raw.byToolUseId && typeof raw.byToolUseId === 'object' ? raw.byToolUseId : {},
    }
  } catch {
    return { version: 1, entries: [], byToolUseId: {} }
  }
}

function saveAgentDispatchMap(workspacePath: string, map: AgentDispatchMap): void {
  const path = dispatchMapPath(workspacePath)
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(map, null, 2), 'utf-8')
  } catch (e) {
    console.warn('[agent] failed to write agent-dispatch-map:', (e as Error).message)
  }
}

/** 记录 Agent tool_use（尚无 agentId） */
export function recordAgentDispatchStart(
  workspacePath: string,
  toolUseId: string,
  meta: { description?: string; subagentType?: string; resume?: string },
): void {
  const map = loadAgentDispatchMap(workspacePath)
  map.byToolUseId[toolUseId] = {
    ...map.byToolUseId[toolUseId],
    description: meta.description,
    subagentType: meta.subagentType,
    resume: meta.resume,
    at: Date.now(),
  }
  saveAgentDispatchMap(workspacePath, map)
}

/** 记录 Agent tool_result / async launch 返回的 agentId */
export function recordAgentDispatchId(
  workspacePath: string,
  agentId: string,
  meta?: { toolUseId?: string; description?: string; subagentType?: string; outputHint?: string },
): void {
  if (!agentId.trim()) return
  const map = loadAgentDispatchMap(workspacePath)
  const at = Date.now()
  const entry: AgentDispatchEntry = {
    agentId: agentId.trim(),
    toolUseId: meta?.toolUseId,
    description: meta?.description,
    subagentType: meta?.subagentType,
    outputHint: meta?.outputHint,
    at,
  }
  map.entries = [entry, ...map.entries.filter(e => e.agentId !== entry.agentId)].slice(0, MAX_ENTRIES)
  if (meta?.toolUseId) {
    const prev = map.byToolUseId[meta.toolUseId] || { at }
    map.byToolUseId[meta.toolUseId] = {
      ...prev,
      agentId: entry.agentId,
      description: meta.description ?? prev.description,
      subagentType: meta.subagentType ?? prev.subagentType,
      at,
    }
  }
  saveAgentDispatchMap(workspacePath, map)
}

/** 最近一次可用的 agentId（空 main resume 兜底） */
export function latestResumeAgentId(workspacePath: string): string | undefined {
  const map = loadAgentDispatchMap(workspacePath)
  return map.entries[0]?.agentId
}

/**
 * 从 Agent / Task tool_result 文本或对象中解析 agentId。
 * 兼容 JSON 整段、夹杂文本、以及 agent_id 别名。
 */
export function extractAgentIdFromToolResult(result: unknown): string | undefined {
  if (result == null) return undefined

  if (typeof result === 'object' && !Array.isArray(result)) {
    const obj = result as Record<string, unknown>
    const direct = pickAgentId(obj)
    if (direct) return direct
    // SDK 偶发嵌套 { content: [...] } / { result: {...} }
    if (obj.result != null) {
      const nested = extractAgentIdFromToolResult(obj.result)
      if (nested) return nested
    }
    if (typeof obj.content === 'string' || Array.isArray(obj.content)) {
      return extractAgentIdFromToolResult(obj.content)
    }
  }

  if (Array.isArray(result)) {
    for (const item of result) {
      if (typeof item === 'object' && item && 'text' in item) {
        const found = extractAgentIdFromToolResult((item as { text: unknown }).text)
        if (found) return found
      } else {
        const found = extractAgentIdFromToolResult(item)
        if (found) return found
      }
    }
    return undefined
  }

  if (typeof result !== 'string') return undefined
  const text = result.trim()
  if (!text) return undefined

  // 整段 JSON
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      return extractAgentIdFromToolResult(JSON.parse(text))
    } catch { /* fall through */ }
  }

  // 从混杂文本里抠 JSON 对象
  const jsonMatch = text.match(/\{[\s\S]*"agentId"\s*:\s*"([^"]+)"[\s\S]*\}/)
    || text.match(/\{[\s\S]*"agent_id"\s*:\s*"([^"]+)"[\s\S]*\}/)
  if (jsonMatch?.[1]) return jsonMatch[1]

  const kv = text.match(/agentId["'\s:=]+([a-f0-9-]{8,})/i)
    || text.match(/agent_id["'\s:=]+([a-f0-9-]{8,})/i)
  if (kv?.[1]) return kv[1]

  return undefined
}

function pickAgentId(obj: Record<string, unknown>): string | undefined {
  for (const key of ['agentId', 'agent_id', 'agentID']) {
    const v = obj[key]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return undefined
}
