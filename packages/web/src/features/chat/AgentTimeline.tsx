import { useState, useMemo, useRef, useEffect, memo } from 'react'
import {
  Wrench, CheckCircle2, AlertCircle, Loader2,
  ChevronDown, Brain, GitBranch, FileCode, FileText, Copy, Square,
} from 'lucide-react'
import type { Part, ToolPart, ToolState } from '../../types'
import { MarkdownBody } from './MarkdownBody'

interface Props {
  parts: Part[]
  streaming?: boolean
  /** 内联模式：不渲染外层卡片，直接内联到消息流中（opencode 风格）*/
  inline?: boolean
}

// ── 工具元数据 ──

const TOOL_LABELS: Record<string, string> = {
  Read: '读取',
  Write: '写入',
  Edit: '编辑',
  LS: '目录',
  Glob: '搜索文件',
  Grep: '搜索内容',
  RunCommand: '命令',
  Bash: '命令',
  TodoWrite: '任务',
  AskUserQuestion: '提问',
  GenerateImage: '生成图片',
  Skill: '技能',
  Task: '子任务',
  Agent: '子任务',
  TaskCreate: '创建任务',
  TaskUpdate: '更新任务',
  no_need_execute: '子任务',
}

// 轻量工具：单行内联渲染（opencode InlineTool 模式）
const LIGHT_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'Skill', 'AskUserQuestion'])

/** 任务清单工具：从时间线隐藏，改由消息右上角 TaskProgress 展示 */
const TASK_LIST_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TaskGet', 'TaskList', 'TodoWrite'])

// 上下文工具：连续出现时合并为 "收集上下文" 折叠组（opencode web ContextToolGroup）
const CONTEXT_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS'])

// 子 Agent 派发工具：渲染为可展开卡片，内部嵌套 AgentTimeline
const AGENT_TOOLS = new Set(['Agent', 'Task'])

// ════════════════════════════════════════════════════════════════════════════
// AgentTimeline — Part 驱动的 opencode 风格内联渲染
// parts 已由后端折叠好 tool 状态机（pending/running/completed/error/stopped），
// 不再需要合并 tool_result、隐藏影子项或重映射 sub_agent_message。
// 嵌套：parentToolUseId === 某 tool part 的 toolUseId 的 part 归入该 tool 卡片下，
// 通过 AgentTimeline 递归渲染（Agent/Task 卡片展开）。
// ════════════════════════════════════════════════════════════════════════════

// memo：流式期间每个 part.delta 都会重建消息列表，parts 引用未变的时间线不重复渲染
export const AgentTimeline = memo(function AgentTimeline({ parts, streaming, inline }: Props) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [reasoningExpanded, setReasoningExpanded] = useState<Record<number, boolean>>({})
  const [contextExpanded, setContextExpanded] = useState<Record<number, boolean>>({})

  // 当前作用域的顶层 part：无 parentToolUseId（根时间线），或嵌套调用时已被剥离为顶层的直接子项
  const topLevelParts = useMemo(
    () => parts.filter(p => !p.parentToolUseId && !isHiddenTaskListTool(p)),
    [parts],
  )

  const groups = useMemo(() => groupParts(topLevelParts), [topLevelParts])

  if (parts.length === 0) return null
  if (groups.length === 0 && !streaming) return null

  const toggleCollapse = (id: string) => setCollapsed(prev => ({ ...prev, [id]: !prev[id] }))

  const body = (
    <div className="space-y-0.5">
      {streaming && (
        <div className="mb-1 flex items-center gap-1 text-[var(--color-text-faint)]" role="status" aria-live="polite" aria-label="执行中">
          <span className="thinking-dots flex gap-0.5" aria-hidden="true">
            <span className="h-1 w-1 rounded-full bg-current" />
            <span className="h-1 w-1 rounded-full bg-current" />
            <span className="h-1 w-1 rounded-full bg-current" />
          </span>
        </div>
      )}
      {groups.map((group, gi) => (
        <GroupRenderer
          key={gi}
          group={group}
          gi={gi}
          allParts={parts}
          streaming={streaming}
          collapsed={collapsed}
          reasoningExpanded={reasoningExpanded}
          contextExpanded={contextExpanded}
          onToggleCollapse={toggleCollapse}
          onToggleReasoning={(i) => setReasoningExpanded(prev => ({ ...prev, [i]: !prev[i] }))}
          onToggleContext={(i) => setContextExpanded(prev => ({ ...prev, [i]: !prev[i] }))}
        />
      ))}
    </div>
  )

  // 内联模式：直接渲染分组，无外层卡片
  if (inline) return body

  // 卡片模式（保留向后兼容，但当前不使用）
  const toolCount = topLevelParts.filter(p => p.type === 'tool' && !AGENT_TOOLS.has(p.name)).length
  const reasoningCount = topLevelParts.filter(p => p.type === 'reasoning').length
  const subAgentCount = topLevelParts.filter(p => p.type === 'tool' && AGENT_TOOLS.has(p.name)).length

  return (
    <div className="mb-4">
      <div className="overflow-hidden rounded-xl border border-[var(--color-border-base)] bg-[var(--color-bg-deep)]/50" role="region" aria-label="Agent 执行轨迹">
        <div className="flex items-center gap-2 border-b border-[var(--color-border-muted)] bg-[var(--color-bg-base)]/70 px-3 py-2">
          <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--color-text-base)]">
            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--color-text-accent)]/10">
              <Brain size={11} className="text-[var(--color-text-accent)]" aria-hidden="true" />
            </span>
            <span className="hide-on-mobile">Agent 执行轨迹</span>
          </div>
          <div className="flex items-center gap-1 text-[10px]" aria-hidden="true">
            {toolCount > 0 && (
              <span className="flex items-center gap-0.5 rounded-full bg-[var(--color-bg-layer-2)] px-1.5 py-0.5 text-[var(--color-text-muted)]">
                <Wrench size={9} /> {toolCount}
              </span>
            )}
            {reasoningCount > 0 && (
              <span className="flex items-center gap-0.5 rounded-full bg-[var(--color-bg-layer-2)] px-1.5 py-0.5 text-[var(--color-text-muted)]">
                <Brain size={9} /> {reasoningCount}
              </span>
            )}
            {subAgentCount > 0 && (
              <span className="flex items-center gap-0.5 rounded-md bg-[var(--color-bg-layer-2)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-text-muted)]" title={`${subAgentCount} 个子 Agent 调用`}>
                <GitBranch size={9} aria-hidden="true" /> {subAgentCount} 子Agent
              </span>
            )}
          </div>
          {streaming ? (
            <div className="ml-auto flex items-center gap-1.5 text-[11px] text-[var(--color-text-faint)]" role="status" aria-live="polite">
              <span className="thinking-dots flex gap-0.5" aria-hidden="true">
                <span className="h-1 w-1 rounded-full bg-current" />
                <span className="h-1 w-1 rounded-full bg-current" />
                <span className="h-1 w-1 rounded-full bg-current" />
              </span>
            </div>
          ) : null}
        </div>
        <div className="max-h-[420px] overflow-y-auto overscroll-contain px-3 py-2.5" role="region" aria-label="Agent 执行时间线">
          {body}
        </div>
      </div>
    </div>
  )
})

function isHiddenTaskListTool(part: Part): boolean {
  return part.type === 'tool' && TASK_LIST_TOOLS.has(part.name)
}

// ════════════════════════════════════════════════════════════════════════════
// 嵌套子树提取 — 把某个 tool part 的全部后代（任意深度）取出，
// 并把「直接子项」的 parentToolUseId 清空，使其在嵌套 AgentTimeline 中被视为顶层。
// 更深的后代保留原始 parentToolUseId（相对该子树仍然成立），支持递归嵌套（Agent 派发 Agent）。
// ════════════════════════════════════════════════════════════════════════════

function nestedPartsFor(allParts: Part[], toolUseId: string): Part[] {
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
  return collected.map(p => (p.parentToolUseId === toolUseId ? { ...p, parentToolUseId: undefined } : p))
}

// ════════════════════════════════════════════════════════════════════════════
// 分组逻辑：reasoning 合并 + context 工具合并
// ════════════════════════════════════════════════════════════════════════════

type GroupType = 'reasoning' | 'text' | 'context' | 'single'

interface Group {
  type: GroupType
  parts: Part[]
}

function groupParts(parts: Part[]): Group[] {
  const groups: Group[] = []
  let i = 0
  while (i < parts.length) {
    const part = parts[i]!

    if (part.type === 'reasoning') {
      const group: Part[] = [part]
      i++
      while (i < parts.length && parts[i]!.type === 'reasoning') {
        group.push(parts[i]!)
        i++
      }
      groups.push({ type: 'reasoning', parts: group })
      continue
    }

    if (part.type === 'text') {
      groups.push({ type: 'text', parts: [part] })
      i++
      continue
    }

    if (part.type === 'tool' && CONTEXT_TOOLS.has(part.name)) {
      const group: Part[] = [part]
      i++
      while (i < parts.length) {
        const next = parts[i]!
        if (next.type === 'tool' && CONTEXT_TOOLS.has(next.name)) {
          group.push(next)
          i++
        } else {
          break
        }
      }
      groups.push({ type: 'context', parts: group })
      continue
    }

    groups.push({ type: 'single', parts: [part] })
    i++
  }
  return groups
}

// ════════════════════════════════════════════════════════════════════════════
// 分组渲染器
// ════════════════════════════════════════════════════════════════════════════

function GroupRenderer({
  group, gi, allParts, streaming, collapsed, reasoningExpanded, contextExpanded,
  onToggleCollapse, onToggleReasoning, onToggleContext,
}: {
  group: Group
  gi: number
  allParts: Part[]
  streaming?: boolean
  collapsed: Record<string, boolean>
  reasoningExpanded: Record<number, boolean>
  contextExpanded: Record<number, boolean>
  onToggleCollapse: (id: string) => void
  onToggleReasoning: (i: number) => void
  onToggleContext: (i: number) => void
}) {
  if (group.type === 'reasoning') {
    return (
      <ReasoningGroup
        parts={group.parts}
        gi={gi}
        expanded={reasoningExpanded[gi] ?? false}
        onToggle={() => onToggleReasoning(gi)}
      />
    )
  }

  if (group.type === 'text') {
    return <TextPartInline part={group.parts[0]!} />
  }

  if (group.type === 'context') {
    // 单个 context 工具直接内联渲染，多个才折叠
    if (group.parts.length === 1) {
      return (
        <SingleItem
          part={group.parts[0]!}
          collapsed={collapsed}
          onToggleCollapse={onToggleCollapse}
          allParts={allParts}
          streaming={streaming}
        />
      )
    }
    return (
      <ContextToolGroup
        parts={group.parts}
        gi={gi}
        expanded={contextExpanded[gi] ?? false}
        onToggle={() => onToggleContext(gi)}
        collapsed={collapsed}
        onToggleCollapse={onToggleCollapse}
        allParts={allParts}
        streaming={streaming}
      />
    )
  }

  // single
  return (
    <SingleItem
      part={group.parts[0]!}
      collapsed={collapsed}
      onToggleCollapse={onToggleCollapse}
      allParts={allParts}
      streaming={streaming}
    />
  )
}

function SingleItem({ part, collapsed, onToggleCollapse, allParts, streaming }: {
  part: Part
  collapsed: Record<string, boolean>
  onToggleCollapse: (id: string) => void
  allParts: Part[]
  streaming?: boolean
}) {
  if (part.type === 'reasoning') return null // reasoning 由 ReasoningGroup 处理
  if (part.type === 'text') return <TextPartInline part={part} />

  const isCollapsed = collapsed[part.id] ?? true
  if (AGENT_TOOLS.has(part.name)) {
    return <AgentCard part={part} allParts={allParts} streaming={streaming} />
  }

  const isLight = LIGHT_TOOLS.has(part.name)
  const Comp = isLight ? InlineTool : BlockTool
  return (
    <Comp
      part={part}
      collapsed={isCollapsed}
      onToggle={() => onToggleCollapse(part.id)}
      streaming={streaming}
    />
  )
}

// ════════════════════════════════════════════════════════════════════════════
// Reasoning 分组 — 内联可折叠（opencode reasoning-part 规范，muted 色）
// ════════════════════════════════════════════════════════════════════════════

function ReasoningGroup({ parts, gi, expanded, onToggle }: {
  parts: Part[]
  gi: number
  expanded: boolean
  onToggle: () => void
}) {
  const scrub = (s: string) => s
    .replace(/<\/?think>/gi, '')
    .replace(/<\/?redacted_thinking>/gi, '')
    .replace(/\u200b/g, '')
    .trim()
  const visibleParts = parts.filter((p) => p.type === 'reasoning' && scrub(p.text))
  if (visibleParts.length === 0) return null
  const firstText = scrub((visibleParts[0] as { text: string }).text)
  if (!firstText && visibleParts.length === 1) return null
  const hasMore = firstText.length > 100 || visibleParts.length > 1
  // 折叠态用稳定中文标签，避免英文 thinking 原文当标题
  const label = visibleParts.length > 1
    ? `已思考 · ${visibleParts.length} 段`
    : '已思考'

  return (
    <div data-component="reasoning-part" className="py-0.5">
      <button
        type="button"
        onClick={hasMore ? onToggle : undefined}
        aria-expanded={hasMore ? expanded : undefined}
        className="flex w-full items-center gap-1.5 py-0.5 text-left text-[13px] leading-5 text-[var(--color-text-muted)] hover:text-[var(--color-text-base)]"
      >
        <Brain size={12} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 italic">
          {expanded && hasMore ? (
            <span>思考{visibleParts.length > 1 ? `（${visibleParts.length} 条）` : ''}</span>
          ) : (
            <span>{label}</span>
          )}
        </span>
        {hasMore && (
          <ChevronDown
            size={11}
            className={`shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        )}
      </button>
      {expanded && hasMore && (
        <div
          data-slot="reasoning-scroll"
          className="ml-[18px] max-h-[200px] space-y-1 overflow-y-auto border-l border-[var(--color-border-muted)] pl-3"
        >
          {visibleParts.map((p) => {
            const text = scrub((p as { text: string }).text)
            if (!text) return null
            return (
              <p key={p.id} className="text-[12px] leading-relaxed text-[var(--color-text-muted)] italic whitespace-pre-wrap">
                {text}
              </p>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** 用户可见的 text part：始终展开，不进 ReasoningGroup；Markdown 渲染 */
function TextPartInline({ part }: { part: Part }) {
  if (part.type !== 'text') return null
  const text = part.text.replace(/<\/?think>/gi, '').trim()
  if (!text) return null
  return (
    <div data-component="text-part" className="my-2">
      <MarkdownBody text={text} />
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════════════
// ContextToolGroup — 连续 read/glob/grep/list 合并为 "收集上下文" 折叠组
// 严格遵循 opencode context-tool-group-trigger 规范，降噪合并
// ════════════════════════════════════════════════════════════════════════════

function ContextToolGroup({ parts, expanded, onToggle, collapsed, onToggleCollapse, allParts, streaming }: {
  parts: Part[]
  gi: number
  expanded: boolean
  onToggle: () => void
  collapsed: Record<string, boolean>
  onToggleCollapse: (id: string) => void
  allParts: Part[]
  streaming?: boolean
}) {
  const counts: Record<string, number> = {}
  for (const part of parts) {
    const name = part.type === 'tool' ? part.name : 'unknown'
    counts[name] = (counts[name] || 0) + 1
  }
  const summary = Object.entries(counts)
    .map(([name, count]) => `${count} ${TOOL_LABELS[name] || name}`)
    .join(' · ')

  return (
    <div className="py-0.5">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        data-component="context-tool-group-trigger"
        className="w-full text-left"
      >
        <span data-slot="context-tool-group-arrow" aria-hidden="true">
          <ChevronDown size={11} className={`transition-transform ${expanded ? 'rotate-90' : ''}`} />
        </span>
        <span data-slot="context-tool-group-title">
          <span>{expanded ? '已收集上下文' : '收集上下文'}</span>
          <span className="text-[var(--color-text-faint)]">·</span>
          <span className="truncate text-[var(--color-text-muted)]">{summary}</span>
        </span>
      </button>
      {expanded && (
        <div data-component="context-tool-group-list">
          {parts.map(part => {
            if (part.type !== 'tool') return null
            const isCollapsed = collapsed[part.id] ?? true
            return (
              <InlineTool
                key={part.id}
                part={part}
                collapsed={isCollapsed}
                onToggle={() => onToggleCollapse(part.id)}
                compact
                streaming={streaming}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════════════
// 工具状态展示辅助
// ════════════════════════════════════════════════════════════════════════════

type DisplayStatus = ToolState['status']

/** 非流式（历史/已结束）时，仍处于 pending/running 的工具视为「已停止」，避免永久转圈 */
function displayStatus(state: ToolState, streaming?: boolean): DisplayStatus {
  if (!streaming && (state.status === 'pending' || state.status === 'running')) return 'stopped'
  return state.status
}

/** 工具输出文本（completed 用 output，error 优先 output 兜底 error 文案） */
function resolveOutput(part: ToolPart): unknown {
  const state = part.state
  if (state.status === 'completed') return state.output
  if (state.status === 'error') return state.output !== undefined ? state.output : state.error
  return undefined
}

// ════════════════════════════════════════════════════════════════════════════
// InlineTool — 单行内联工具（严格遵循 opencode tool-trigger 规范）
// 结构：[indicator] [info-structured: [info-main: title subtitle args]] [action]
// 单行、baseline 对齐、13px、降噪；点击展开结果
// ════════════════════════════════════════════════════════════════════════════

function InlineTool({ part, collapsed, onToggle, streaming }: {
  part: ToolPart
  collapsed: boolean
  onToggle: () => void
  compact?: boolean
  streaming?: boolean
}) {
  const status = displayStatus(part.state, streaming)
  const output = resolveOutput(part)
  const hasResult = output !== undefined
  const display = getToolDisplay(part.name, part.state.input || {})
  const clickable = hasResult
  const isPending = status === 'pending' || status === 'running'
  const isStopped = status === 'stopped'

  return (
    <div data-component="tool-part-wrapper">
      <button
        type="button"
        onClick={clickable ? onToggle : undefined}
        aria-expanded={clickable ? !collapsed : undefined}
        data-component="tool-trigger"
        data-clickable={clickable ? 'true' : undefined}
        className="w-full text-left"
      >
        <div data-slot="basic-tool-tool-trigger-content">
          <div data-slot="basic-tool-tool-info">
            <div data-slot="basic-tool-tool-info-structured">
              <div data-slot="basic-tool-tool-info-main">
                <span data-slot="basic-tool-tool-title">
                  <span data-component="text-shimmer" data-active={isPending ? 'true' : 'false'} className={isStopped ? 'text-[var(--color-text-faint)]' : undefined}>
                    {display.title}
                  </span>
                </span>
                {/* pending 时隐藏 subtitle/args（opencode 规范）*/}
                {!isPending && display.subtitle && (
                  <EllipsisWithTooltip
                    slot="basic-tool-tool-subtitle"
                    text={display.subtitle}
                    fullText={display.subtitleFull || display.subtitle}
                  />
                )}
                {!isPending && display.args?.map((arg, i) => (
                  <EllipsisWithTooltip
                    key={i}
                    slot="basic-tool-tool-arg"
                    text={arg}
                    fullText={arg}
                  />
                ))}
              </div>
              {/* 完成后无任何状态图标，仅 chevron（opencode 规范：有 children 才显示 Arrow）*/}
              {!isPending && hasResult && (
                <span data-slot="basic-tool-tool-action">
                  <ChevronDown size={11} className={`text-[var(--color-text-faint)] transition-transform ${collapsed ? '' : 'rotate-180'}`} aria-hidden="true" />
                </span>
              )}
              {isStopped && (
                <span data-slot="basic-tool-tool-action">
                  <Square size={9} className="fill-[var(--color-text-faint)] text-[var(--color-text-faint)]" aria-hidden="true" />
                </span>
              )}
            </div>
          </div>
        </div>
      </button>
      {!collapsed && hasResult && (
        <ToolOutput result={output} isError={status === 'error'} filePath={display.filePath} />
      )}
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════════════
// BlockTool — 可折叠卡片工具（用于 Write/Edit/RunCommand 等有显著输出的工具）
// 复用 tool-trigger 结构，但结果区用 bash-output 样式（带边框圆角）
// ════════════════════════════════════════════════════════════════════════════

function BlockTool({ part, collapsed, onToggle, streaming }: {
  part: ToolPart
  collapsed: boolean
  onToggle: () => void
  streaming?: boolean
}) {
  const status = displayStatus(part.state, streaming)
  const output = resolveOutputWithFallback(part)
  const hasResult = output !== undefined
  const display = getToolDisplay(part.name, part.state.input || {})
  const isBash = part.name === 'Bash' || part.name === 'RunCommand'
  const bashCommand = isBash
    ? String((part.state.input || {}).command || (part.state.input || {}).cmd || display.subtitleFull || display.subtitle || '')
    : ''
  // opencode bash：有 command 即可展开看全文（不依赖 tool_result）
  const clickable = hasResult || (isBash && !!bashCommand)
  const isError = status === 'error'
  const isPending = status === 'pending' || status === 'running'
  const isStopped = status === 'stopped'
  // opencode：展开后 trigger 不再重复显示 command（正文里有 `$ cmd`）
  const showSubtitle = !isPending && !!display.subtitle && !(isBash && !collapsed)

  return (
    <div data-component="tool-part-wrapper">
      <button
        type="button"
        onClick={clickable ? onToggle : undefined}
        aria-expanded={clickable ? !collapsed : undefined}
        data-component="tool-trigger"
        data-clickable={clickable ? 'true' : undefined}
        className="w-full text-left"
      >
        <div data-slot="basic-tool-tool-trigger-content">
          <div data-slot="basic-tool-tool-info">
            <div data-slot="basic-tool-tool-info-structured">
              <div data-slot="basic-tool-tool-info-main">
                <span data-slot="basic-tool-tool-title">
                  <span data-component="text-shimmer" data-active={isPending ? 'true' : 'false'} className={isStopped ? 'text-[var(--color-text-faint)]' : undefined}>
                    {display.title}
                  </span>
                </span>
                {showSubtitle && (
                  <EllipsisWithTooltip
                    slot="basic-tool-tool-subtitle"
                    text={display.subtitle!}
                    fullText={display.subtitleFull || display.subtitle!}
                  />
                )}
                {!isPending && display.args?.map((arg, i) => (
                  <EllipsisWithTooltip
                    key={i}
                    slot="basic-tool-tool-arg"
                    text={arg}
                    fullText={arg}
                  />
                ))}
              </div>
              {!isPending && clickable && (
                <span data-slot="basic-tool-tool-action">
                  <ChevronDown size={11} className={`text-[var(--color-text-faint)] transition-transform ${collapsed ? '' : 'rotate-180'}`} aria-hidden="true" />
                </span>
              )}
              {isStopped && (
                <span data-slot="basic-tool-tool-action">
                  <Square size={9} className="fill-[var(--color-text-faint)] text-[var(--color-text-faint)]" aria-hidden="true" />
                </span>
              )}
            </div>
          </div>
        </div>
      </button>
      {!collapsed && isBash && bashCommand && (
        <BashOutput
          command={bashCommand}
          output={hasResult ? output : undefined}
          isError={isError}
        />
      )}
      {!collapsed && !isBash && hasResult && (
        <ToolOutput result={output} isError={isError} filePath={display.filePath} />
      )}
    </div>
  )
}

/**
 * Write/Edit 展示优先用 input 里的文件正文。
 * tool_result 通常只是「File created successfully…」短回执，会把完整 content 盖掉。
 */
function resolveOutputWithFallback(part: ToolPart): unknown {
  if (part.state.status === 'pending' || part.state.status === 'running') {
    return resolveOutput(part)
  }
  const input = (part.state.input || {}) as Record<string, unknown>
  if (part.name === 'Write' && typeof input.content === 'string' && input.content.length > 0) {
    return input.content
  }
  if (part.name === 'Edit') {
    const oldStr = typeof input.old_string === 'string' ? input.old_string : ''
    const newStr = typeof input.new_string === 'string' ? input.new_string : ''
    if (newStr) return `--- old ---\n${oldStr}\n\n--- new ---\n${newStr}`
    if (oldStr) return oldStr
  }
  return resolveOutput(part)
}

// ════════════════════════════════════════════════════════════════════════════
// ToolOutput — 工具结果展开区（opencode tool-output 规范）
// ════════════════════════════════════════════════════════════════════════════

/** opencode bash-output：`$ command` + 输出，可滚动可复制 */
function BashOutput({
  command,
  output,
  isError,
}: {
  command: string
  output?: unknown
  isError?: boolean
}) {
  const [copied, setCopied] = useState(false)
  const outText = output === undefined
    ? ''
    : typeof output === 'string'
      ? output
      : JSON.stringify(output, null, 2)
  const text = outText ? `$ ${command}\n\n${outText}` : `$ ${command}`

  const handleCopy = () => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }).catch(() => {})
  }

  return (
    <div data-component="bash-output">
      <div data-slot="bash-copy">
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? '已复制' : '复制命令与输出'}
          className="flex items-center gap-1 text-[11px] text-[var(--color-text-faint)] hover:text-[var(--color-text-muted)]"
        >
          {copied ? <CheckCircle2 size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <div data-slot="bash-scroll" data-scrollable tabIndex={0} role="region" aria-label="命令输出">
        <pre data-slot="bash-pre">
          <code className={isError ? 'text-[var(--color-state-danger-fg)]' : undefined}>{text}</code>
        </pre>
      </div>
    </div>
  )
}

function ToolOutput({ result, isError, filePath }: { result: unknown; isError?: boolean; filePath?: string }) {
  const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2)
  // 有文件路径的工具（Read/Write/Edit）用 FileContent 渲染（文件头 + 行号）
  if (filePath) {
    return <FileContent filePath={filePath} text={text} isError={isError} />
  }
  return (
    <div data-component="tool-output" data-scrollable>
      <pre className="font-mono text-[12px] leading-[1.5] whitespace-pre-wrap break-words">
        <code className={isError ? 'text-[var(--color-state-danger-fg)]' : 'text-[var(--color-text-muted)]'}>
          {text}
        </code>
      </pre>
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════════════
// FileContent — 文件内容渲染（参考 opencode ToolFileAccordion + file viewer）
// 结构：[file-content: [file-header: icon directory filename] [file-body: line-numbers + code]]
// ════════════════════════════════════════════════════════════════════════════

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.css', '.json', '.html', '.vue', '.svelte', '.py', '.go', '.rs', '.java'])
const MARKDOWN_EXTENSIONS = new Set(['.md', '.mdx', '.markdown'])

/** Claude Read 工具结果自带 `     1|content` 行号前缀 */
function contentHasEmbeddedLineNumbers(text: string): boolean {
  const sample = text.split('\n').slice(0, 8)
  if (sample.length === 0) return false
  const numbered = sample.filter((line) => /^\s*\d+\|/.test(line)).length
  return numbered >= Math.min(2, sample.length) || (sample.length === 1 && /^\s*\d+\|/.test(sample[0]!))
}

function detectKind(filePath: string): 'code' | 'markdown' | 'text' {
  const lower = filePath.toLowerCase()
  for (const ext of CODE_EXTENSIONS) {
    if (lower.endsWith(ext)) return 'code'
  }
  for (const ext of MARKDOWN_EXTENSIONS) {
    if (lower.endsWith(ext)) return 'markdown'
  }
  return 'text'
}

function FileContent({ filePath, text, isError }: { filePath: string; text: string; isError?: boolean }) {
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const kind = detectKind(filePath)
  const filename = basename(filePath) || filePath
  const directory = dirname(filePath)
  const Icon = kind === 'markdown' ? FileText : FileCode
  const lines = useMemo(() => text.split('\n'), [text])
  const hasEmbeddedLineNumbers = useMemo(() => contentHasEmbeddedLineNumbers(text), [text])
  // 默认截断避免超大 DOM；可点「显示全部」展开完整内容（外层仍有 max-height 滚动）
  const maxLines = 200
  const truncated = !expanded && lines.length > maxLines
  const displayLines = truncated ? lines.slice(0, maxLines) : lines

  const handleCopy = () => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }).catch(() => {})
  }

  const codeBlock = (
    <pre data-slot="file-pre" className={kind === 'markdown' ? 'whitespace-pre-wrap' : undefined}>
      <code className={isError ? 'text-[var(--color-state-danger-fg)]' : 'text-[var(--color-text-muted)]'}>
        {displayLines.join('\n')}
      </code>
    </pre>
  )

  return (
    <div data-component="file-content" data-kind={kind} data-error={isError ? 'true' : undefined}>
      <div data-slot="file-header">
        <span data-slot="file-icon" aria-hidden="true">
          <Icon size={12} className={isError ? 'text-[var(--color-state-danger-fg)]' : 'text-[var(--color-icon-muted)]'} />
        </span>
        {directory && (
          <span data-slot="file-directory" title={directory}>{directory}/</span>
        )}
        <span data-slot="file-name">{filename}</span>
        <span className="ml-1 shrink-0 text-[10px] text-[var(--color-text-faint)]">
          {lines.length} 行
        </span>
        <button
          type="button"
          data-slot="file-copy"
          onClick={handleCopy}
          aria-label="复制内容"
          className="ml-auto"
        >
          <Copy size={11} className={copied ? 'text-[var(--color-state-success-fg)]' : 'text-[var(--color-icon-muted)]'} />
        </button>
      </div>
      <div data-slot="file-body" data-scrollable className={expanded ? 'max-h-[min(70vh,720px)]' : undefined}>
        {kind === 'markdown' || hasEmbeddedLineNumbers ? (
          codeBlock
        ) : (
          <div data-slot="file-code-grid">
            <pre data-slot="file-line-numbers" aria-hidden="true">
              {displayLines.map((_, i) => (i + 1) + '\n').join('')}
            </pre>
            {codeBlock}
          </div>
        )}
      </div>
      {(truncated || expanded) && lines.length > maxLines && (
        <button
          type="button"
          className="w-full border-t border-[var(--color-border-muted)] px-3 py-1.5 text-left text-[11px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-layer-2)] hover:text-[var(--color-text-base)]"
          onClick={() => setExpanded(v => !v)}
        >
          {expanded ? '收起' : `显示全部（共 ${lines.length} 行）`}
        </button>
      )}
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════════════
// AgentCard — Agent/Task 工具卡片，展开后嵌套渲染子 Agent 的完整 Part 时间线
// ════════════════════════════════════════════════════════════════════════════

function findLastPreviewText(parts: Part[]): string | undefined {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]!
    if (p.type === 'text' || p.type === 'reasoning') {
      const text = p.text.trim()
      if (text) return text
    }
  }
  return undefined
}

function AgentCard({ part, allParts, streaming }: {
  part: ToolPart
  allParts: Part[]
  streaming?: boolean
}) {
  const status = displayStatus(part.state, streaming)
  const input = (part.state.input || {}) as Record<string, unknown>
  const description = (input.description as string) || (input.prompt as string) || '执行子任务'
  const subagentType = (input.subagent_type as string) || (input.agent_type as string) || (TOOL_LABELS[part.name] || '子 Agent')
  const progress = part.state.status === 'running' ? part.state.progress : undefined

  const childParts = useMemo(() => nestedPartsFor(allParts, part.toolUseId), [allParts, part.toolUseId])
  const [expanded, setExpanded] = useState(false)

  const isError = status === 'error'
  const isStopped = status === 'stopped'
  const isPending = status === 'pending' || status === 'running'
  const isSuccess = status === 'completed'
  const hasBody = childParts.length > 0 || !!progress || isPending
  const statusLabel = isError ? '失败' : isSuccess ? '已完成' : isStopped ? '已停止' : '执行中'
  const previewText = !expanded && isPending ? (progress || findLastPreviewText(childParts)) : undefined

  return (
    // 外层不用 task-tool-card：其 CSS 是横向 flex，展开内容会挤到标题旁导致竖排遮挡
    <div className="my-2 w-full min-w-0" role="group" aria-label={`子 Agent：${description}`}>
      <div data-component="task-tool-card">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          data-component="task-tool-surface"
          className="w-full !items-start text-left"
        >
          <span data-component="task-tool-icon" className="mt-0.5">
            {isError ? (
              <AlertCircle size={13} className="text-[var(--color-state-danger-fg)]" aria-hidden="true" />
            ) : isSuccess ? (
              <CheckCircle2 size={13} className="text-[var(--color-text-muted)]" aria-hidden="true" />
            ) : isStopped ? (
              <Square size={11} className="fill-[var(--color-text-faint)] text-[var(--color-text-faint)]" aria-hidden="true" />
            ) : (
              <span data-component="task-tool-spinner">
                <Loader2 size={13} className="animate-spin text-[var(--color-text-muted)]" aria-hidden="true" />
              </span>
            )}
          </span>

          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <span data-component="task-tool-title">{subagentType}</span>
              <span className={`rounded px-1.5 py-0.5 text-[10px] ${
                isError
                  ? 'bg-[var(--color-state-danger-fg)]/10 text-[var(--color-state-danger-fg)]'
                  : isSuccess
                    ? 'bg-[var(--color-bg-layer-2)] text-[var(--color-text-muted)]'
                    : 'bg-[var(--color-bg-layer-2)] text-[var(--color-text-muted)]'
              }`}>
                {statusLabel}
              </span>
              {childParts.length > 0 && (
                <span className="text-[10px] text-[var(--color-text-faint)]">{childParts.length} 条事件</span>
              )}
            </span>
            <span className="text-[12px] leading-[1.45] text-[var(--color-text-muted)] break-words whitespace-normal">
              {description}
            </span>
            {previewText && (
              <span className="truncate text-[11px] text-[var(--color-text-faint)]">
                <span className="mr-1 opacity-60">↳</span>{previewText}
              </span>
            )}
          </span>

          {hasBody && (
            <span data-component="task-tool-action" className="!opacity-100 mt-0.5">
              <ChevronDown size={12} className={`transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
            </span>
          )}
        </button>
      </div>

      {expanded && (
        <div className="mt-1.5 ml-2 max-h-96 overflow-y-auto overscroll-contain border-l border-[var(--color-border-base)]/50 pl-3">
          {childParts.length === 0 ? (
            <div className="py-1 text-[11px] text-[var(--color-text-faint)]">
              {isPending ? (progress ? `↳ ${progress}` : '执行中…') : '暂无详细输出（未能从 Claude session 折叠子 Agent 轨迹）'}
            </div>
          ) : (
            <AgentTimeline parts={childParts} streaming={isPending && streaming} inline />
          )}
        </div>
      )}
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════════════
// getToolDisplay — 遵循 opencode getToolInfo 语义
// 返回 { title, subtitle, args } 三元组，对应 opencode 的 info-main 结构
//   title    → data-slot="basic-tool-tool-title"
//   subtitle → data-slot="basic-tool-tool-subtitle"（文件名/命令/描述）
//   args     → data-slot="basic-tool-tool-arg"[]（offset/limit/pattern 等附加参数）
// ════════════════════════════════════════════════════════════════════════════

function basename(filePath: string | undefined): string | undefined {
  if (!filePath) return undefined
  const segments = filePath.replace(/\\/g, '/').split('/')
  return segments[segments.length - 1] || undefined
}

/** 时间线展示用短路径：去掉本机绝对前缀，优先相对 workspace / skills / design-libraries */
function shortDisplayPath(filePath: string | undefined): string | undefined {
  if (!filePath) return undefined
  const normalized = filePath.replace(/\\/g, '/')
  const markers = ['/.data/sessions/', '/workspace/', '/skills/', '/assets/design-libraries/', '/packages/']
  for (const m of markers) {
    const idx = normalized.lastIndexOf(m)
    if (idx >= 0) return normalized.slice(idx + 1)
  }
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length > 2) return parts.slice(-2).join('/')
  return normalized
}

// 取目录部分（不含文件名），兼容 / 与 \
function dirname(filePath: string | undefined): string | undefined {
  if (!filePath) return undefined
  const short = shortDisplayPath(filePath) || filePath.replace(/\\/g, '/')
  const idx = short.lastIndexOf('/')
  if (idx <= 0) return undefined
  return short.slice(0, idx)
}

interface ToolDisplay {
  title: string
  subtitle?: string
  /** 未截断的完整 subtitle，用于悬停浮层 */
  subtitleFull?: string
  args?: string[]
  /** 完整文件路径，用于结果区文件头展示（Read/Write/Edit）*/
  filePath?: string
}

function getToolDisplay(toolName: string, input: Record<string, unknown>): ToolDisplay {
  // 兼容 snake_case (本项目) 与 camelCase (opencode) 两种 key
  const filePath = (input.file_path || input.filePath) as string | undefined
  const path = (input.path) as string | undefined
  const command = (input.command || input.cmd) as string | undefined
  const pattern = input.pattern as string | undefined
  const include = input.include as string | undefined
  const description = input.description as string | undefined
  const offset = input.offset as number | undefined
  const limit = input.limit as number | undefined

  switch (toolName) {
    case 'Read': {
      const args: string[] = []
      if (offset !== undefined) args.push(`offset=${offset}`)
      if (limit !== undefined) args.push(`limit=${limit}`)
      const name = basename(filePath)
      return {
        title: '读取',
        subtitle: name,
        subtitleFull: shortDisplayPath(filePath) || filePath || name,
        args: args.length ? args : undefined,
        filePath,
      }
    }
    case 'Write':
      return {
        title: '写入',
        subtitle: basename(filePath),
        subtitleFull: shortDisplayPath(filePath) || filePath,
        filePath,
      }
    case 'Edit':
      return {
        title: '编辑',
        subtitle: basename(filePath),
        subtitleFull: shortDisplayPath(filePath) || filePath,
        filePath,
      }
    case 'LS':
      return {
        title: '目录',
        subtitle: path ? basename(path) || path : undefined,
        subtitleFull: shortDisplayPath(path) || path,
      }
    case 'Glob':
      return {
        title: '搜索文件',
        subtitle: path ? basename(path) : undefined,
        subtitleFull: shortDisplayPath(path) || path,
        args: pattern ? [`pattern=${pattern}`] : undefined,
      }
    case 'Grep': {
      const args: string[] = []
      if (pattern) args.push(`pattern=${pattern}`)
      if (include) args.push(`include=${include}`)
      return {
        title: '搜索内容',
        subtitle: path ? basename(path) : undefined,
        subtitleFull: shortDisplayPath(path) || path,
        args: args.length ? args : undefined,
      }
    }
    case 'RunCommand':
    case 'Bash': {
      // opencode：subtitle 传完整 command，由 CSS ellipsis；展开区再看全文
      const cmd = (command || '').replace(/\/Users\/[^\s]+/g, (p) => {
        const short = shortDisplayPath(p)
        return short || p.split('/').slice(-2).join('/')
      })
      return { title: '命令', subtitle: cmd || undefined, subtitleFull: cmd || undefined }
    }
    case 'Skill':
      // opencode: title 直接用 input.name，无 subtitle
      return { title: (input.name as string) || '技能' }
    case 'AskUserQuestion':
      return { title: '提问' }
    case 'GenerateImage': {
      const prompt = (input.prompt as string) || ''
      const sub = prompt.length > 60 ? `${prompt.slice(0, 57)}…` : prompt
      return { title: '生成图片', subtitle: sub || undefined, subtitleFull: prompt || undefined }
    }
    default:
      return { title: TOOL_LABELS[toolName] || toolName, subtitle: description, subtitleFull: description }
  }
}

/** 过长参数省略号 + 悬停显示全文（参考工具参数浮层交互）*/
function EllipsisWithTooltip({
  slot,
  text,
  fullText,
}: {
  slot: string
  text: string
  fullText: string
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [tip, setTip] = useState<{ left: number; top: number } | null>(null)
  const [overflows, setOverflows] = useState(false)
  const truncatedByContent = fullText !== text

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const check = () => setOverflows(el.scrollWidth > el.clientWidth + 1)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [text, fullText])

  const canTip = truncatedByContent || overflows

  const openTip = () => {
    if (!canTip || !ref.current) return
    const rect = ref.current.getBoundingClientRect()
    setTip({ left: rect.left, top: rect.top })
  }

  return (
    <>
      <span
        ref={ref}
        data-slot={slot}
        data-component="tool-param-ellipsis"
        onMouseEnter={openTip}
        onMouseLeave={() => setTip(null)}
      >
        {text}
      </span>
      {tip && canTip && (
        <span
          data-component="tool-param-tooltip"
          role="tooltip"
          style={{ left: tip.left, top: tip.top }}
        >
          {fullText}
        </span>
      )}
    </>
  )
}
