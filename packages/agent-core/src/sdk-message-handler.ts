/**
 * SDK message → SSE Message/Part events (+ canvas side-channel).
 */
import { randomUUID } from 'node:crypto'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type {
  AssistantMessage,
  DesignDeviceType,
  Part,
  SSEEvent,
  ToolPart,
} from '@design-agent/shared'
import { appError } from '@design-agent/shared'
import {
  applyToolResultToPart,
  buildReasoningPart,
  buildTextPart,
  buildToolPart,
  extractToolResultText,
  withToolProgress,
} from './part-builders.js'
import { scanAndEmitPageGenerated, emitHtmlWriteCanvasEvents } from './workspace-scanner.js'
import { normalizeDesignDeviceType, readProjectDeviceType } from './project-device.js'
import {
  extractAgentIdFromToolResult,
  recordAgentDispatchId,
  recordAgentDispatchStart,
} from './agent-dispatch-map.js'

export interface SdkMessageContext {
  designSessionId: string
  assistantMessageId: string
  onEvent: (e: SSEEvent) => void
  /** Persist Claude session id when first seen */
  onClaudeSessionId: (claudeSessionId: string) => void
  generatedFiles: Map<string, string>
  workspacePath: string
  toolUseMap: Map<string, string>
  /** toolUseId → part id within current assistant message */
  toolPartIds: Map<string, string>
  /**
   * toolUseId → last non-empty tool input for this turn.
   * Live tool_result / task_progress upserts must reuse this — they do not
   * carry input, and rebuilding with `{}` would wipe filenames / commands from the UI.
   */
  toolInputMap: Map<string, Record<string, unknown>>
  /** stream_event content block index → part id */
  streamPartIds: Map<number, string>
  /** reasoning part id → wall-clock start（finalize 时写 endedAt，刷新后可还原耗时） */
  reasoningStartedAt: Map<string, number>
  /**
   * SDK assistant message uuid currently being streamed.
   * When it changes, streamPartIds resets so the next message does not reuse ids.
   */
  streamAssistantUuid: { current: string | null }
  promptQueue: {
    enqueue: (msg: any) => boolean
    done: () => void
    noteResult: () => void
  }
  projectDeviceType: { current: DesignDeviceType }
  /** Last main-agent result summary (for turn.finish) */
  turnSummary: { current: string }
  /** Captured Claude session id this turn */
  claudeSessionId: { current: string | null }
}

export async function handleSDKMessage(msg: SDKMessage, ctx: SdkMessageContext): Promise<void> {
  captureSessionId(msg, ctx)

  switch (msg.type) {
    case 'system':
      // thinking_tokens：redacted 阶段只有 ping；记录进度便于确认「有流但无正文」
      if ((msg as { subtype?: string }).subtype === 'thinking_tokens') {
        const m = msg as { estimated_tokens?: number; estimated_tokens_delta?: number }
        console.log(
          `[agent:stream] thinking_tokens total=${m.estimated_tokens ?? '?'} delta=${m.estimated_tokens_delta ?? '?'} session=${ctx.designSessionId}`,
        )
      }
      break
    case 'assistant':
      await handleAssistantMessage(msg, ctx)
      break
    case 'user':
      handleUserMessage(msg, ctx)
      break
    case 'result':
      handleResultMessage(msg, ctx)
      break
    case 'stream_event':
      handleStreamEvent(msg, ctx)
      break
    default:
      handleTaskProgress(msg, ctx)
      break
  }
}

function captureSessionId(msg: SDKMessage, ctx: SdkMessageContext): void {
  const sid = (msg as { session_id?: string }).session_id
  if (typeof sid === 'string' && sid && ctx.claudeSessionId.current !== sid) {
    ctx.claudeSessionId.current = sid
    ctx.onClaudeSessionId(sid)
  }
}

function hasMeaningfulToolInput(input: Record<string, unknown> | undefined): boolean {
  if (!input) return false
  return Object.keys(input).some((k) => k !== '_partial')
}

function rememberToolInput(ctx: SdkMessageContext, part: ToolPart): void {
  if (hasMeaningfulToolInput(part.state.input)) {
    ctx.toolInputMap.set(part.toolUseId, part.state.input)
  }
}

function rememberedToolInput(
  ctx: SdkMessageContext,
  toolUseId: string,
): Record<string, unknown> {
  return ctx.toolInputMap.get(toolUseId) || {}
}

function emitPartUpsert(ctx: SdkMessageContext, part: Part): void {
  // Preserve known tool input when a later upsert arrives without it (tool_result, task_progress).
  let next = part
  if (part.type === 'tool' && !hasMeaningfulToolInput(part.state.input)) {
    const remembered = rememberedToolInput(ctx, part.toolUseId)
    if (hasMeaningfulToolInput(remembered)) {
      next = { ...part, state: { ...part.state, input: remembered } } as ToolPart
    }
  }
  ctx.onEvent({
    type: 'part.upsert',
    data: { messageId: ctx.assistantMessageId, part: next },
  })
  if (next.type === 'tool') {
    ctx.toolPartIds.set(next.toolUseId, next.id)
    rememberToolInput(ctx, next)
  }
}

function emitPartDelta(
  ctx: SdkMessageContext,
  partId: string,
  field: 'text' | 'reasoning' | 'input',
  delta: string,
): void {
  ctx.onEvent({
    type: 'part.delta',
    data: { messageId: ctx.assistantMessageId, partId, field, delta },
  })
}

/**
 * Bind assistant stream uuid (once).
 *
 * 部分网关会在同一 content block 内更换 uuid。若因此 clear streamPartIds，
 * 每个 text/thinking delta 会 ensureStreamPart 出新 part，前端再拼成「一词一行」。
 *
 * 真正的下一条 assistant（工具后重启 index）靠 content_block_start 覆盖同 index 的 part id，
 * 不必在 uuid 变化时清空映射。
 */
function bindStreamAssistantUuid(ctx: SdkMessageContext, uuid: string | undefined): void {
  if (!uuid) return
  if (ctx.streamAssistantUuid.current == null) {
    ctx.streamAssistantUuid.current = uuid
  }
}

function ensureStreamPart(
  ctx: SdkMessageContext,
  index: number,
  kind: 'reasoning' | 'text',
  parentToolUseId: string | null,
): string {
  const existing = ctx.streamPartIds.get(index)
  if (existing) return existing
  const id = randomUUID()
  ctx.streamPartIds.set(index, id)
  if (kind === 'reasoning') {
    const startedAt = Date.now()
    ctx.reasoningStartedAt.set(id, startedAt)
    emitPartUpsert(ctx, {
      id,
      type: 'reasoning',
      text: '',
      parentToolUseId,
      startedAt,
    })
  } else {
    emitPartUpsert(ctx, {
      id,
      type: 'text',
      text: '',
      parentToolUseId,
    })
  }
  return id
}

// ============================================================================
// stream_event
// ============================================================================

function handleStreamEvent(msg: SDKMessage, ctx: SdkMessageContext): void {
  const partial = msg as {
    type: 'stream_event'
    uuid?: string
    event?: {
      type?: string
      index?: number
      content_block?: Record<string, unknown>
      delta?: { type?: string; text?: string; thinking?: string; partial_json?: string }
    }
    parent_tool_use_id?: string | null
  }
  bindStreamAssistantUuid(ctx, partial.uuid)
  const event = partial.event
  if (!event) return
  const parentToolUseId = partial.parent_tool_use_id ?? null

  if (event.type === 'content_block_start' && event.content_block) {
    const index = event.index ?? 0
    const block = event.content_block
    const blockType = block.type as string
    let part: Part | null = null
    if (blockType === 'thinking') {
      const id = randomUUID()
      const startedAt = Date.now()
      ctx.reasoningStartedAt.set(id, startedAt)
      part = buildReasoningPart((block.thinking as string) || '', parentToolUseId, id, { startedAt })
        ?? { id, type: 'reasoning', text: '', parentToolUseId, startedAt }
    } else if (blockType === 'text') {
      part = buildTextPart((block.text as string) || '', parentToolUseId)
        ?? { id: randomUUID(), type: 'text', text: '', parentToolUseId }
    } else if (blockType === 'tool_use') {
      part = buildToolPart(block, parentToolUseId)
      if (part.type === 'tool' && part.toolUseId) {
        ctx.toolUseMap.set(part.toolUseId, part.name)
      }
    } else if (blockType === 'reasoning') {
      const id = randomUUID()
      const startedAt = Date.now()
      ctx.reasoningStartedAt.set(id, startedAt)
      part = buildReasoningPart((block.text as string) || '', parentToolUseId, id, { startedAt })
        ?? { id, type: 'reasoning', text: '', parentToolUseId, startedAt }
    } else {
      console.log(
        `[agent:stream] content_block_start unhandled type=${blockType} index=${index} session=${ctx.designSessionId}`,
      )
    }
    if (part) {
      ctx.streamPartIds.set(index, part.id)
      emitPartUpsert(ctx, part)
    }
    return
  }

  if (event.type === 'content_block_delta' && event.delta) {
    const index = event.index ?? 0
    const d = event.delta
    if (d.type === 'text_delta' && d.text) {
      const partId = ensureStreamPart(ctx, index, 'text', parentToolUseId)
      emitPartDelta(ctx, partId, 'text', d.text)
    } else if (d.type === 'thinking_delta' && (d.thinking || d.text)) {
      const partId = ensureStreamPart(ctx, index, 'reasoning', parentToolUseId)
      emitPartDelta(ctx, partId, 'reasoning', d.thinking || d.text || '')
    } else if (d.type === 'input_json_delta' && d.partial_json) {
      const partId = ctx.streamPartIds.get(index)
      // tool input 仍要求先有 content_block_start（否则没有 toolUseId/name）
      if (!partId) {
        console.warn(
          `[agent:stream] orphan input_json_delta index=${index} session=${ctx.designSessionId}`,
        )
        return
      }
      emitPartDelta(ctx, partId, 'input', d.partial_json)
    } else if (d.type) {
      // 可观测：未知 delta 类型（便于确认网关是否换了字段名）
      console.log(
        `[agent:stream] unhandled delta type=${d.type} index=${index} keys=${Object.keys(d).join(',')} session=${ctx.designSessionId}`,
      )
    }
    return
  }

  // content_block_stop：与 opencode text-end / reasoning-end 对齐。
  // 正文已由 delta 推到客户端；完整 assistant 消息会用同 id finalize，此处无需再 emit。
}

// ============================================================================
// assistant
// ============================================================================

/** MiniMax / 兼容网关流式失败时常出现；需标成 turn 失败并提示重试 */
const ASSISTANT_STOP_ERROR_SUMMARY = '模型生成中断，请重试'

async function handleAssistantMessage(msg: SDKMessage, ctx: SdkMessageContext): Promise<void> {
  const message = (msg as {
    message?: { content?: unknown; stop_reason?: string | null; model?: string }
  }).message
  const content = message?.content
  if (!Array.isArray(content)) return

  bindStreamAssistantUuid(ctx, (msg as { uuid?: string }).uuid)

  const parentToolUseId =
    ((msg as { parent_tool_use_id?: string | null }).parent_tool_use_id as string | null) || null

  // opencode 模型：start 建 part → delta 追加 → end/complete 同 id finalize。
  // includePartialMessages 下完整 assistant 必须复用 streamPartIds，禁止新建 UUID。
  for (let i = 0; i < content.length; i++) {
    const b = content[i] as Record<string, unknown>
    const blockType = b.type as string
    const streamId = ctx.streamPartIds.get(i)

    if (blockType === 'thinking' || blockType === 'reasoning') {
      const raw = (b.thinking as string) || (b.text as string) || ''
      const endedAt = Date.now()
      const startedAt = streamId
        ? (ctx.reasoningStartedAt.get(streamId) ?? endedAt)
        : endedAt
      // 已流式过：仅同 id finalize；未流式（无 partial）：新建（网关常整块下发 thinking）
      const part = buildReasoningPart(raw, parentToolUseId, streamId ?? undefined, {
        startedAt,
        endedAt,
      })
        ?? (streamId
          ? { id: streamId, type: 'reasoning' as const, text: raw, parentToolUseId, startedAt, endedAt }
          : null)
      if (part) emitPartUpsert(ctx, part)
    } else if (blockType === 'text') {
      const text = (b.text as string) || ''
      if (text.trim().startsWith('```')) continue
      const part = buildTextPart(text, parentToolUseId, streamId ?? undefined)
        ?? (streamId
          ? { id: streamId, type: 'text' as const, text, parentToolUseId }
          : null)
      if (part) emitPartUpsert(ctx, part)
    } else if (blockType === 'tool_use') {
      await handleToolUseBlock(b, msg, parentToolUseId, ctx, streamId)
    }
  }

  // 主 agent 流式被网关掐断时 SDK 仍可能正常结束 query；必须显式标失败，否则会误标 success。
  if (
    message?.stop_reason === 'error'
    && !parentToolUseId
    && message.model !== '<synthetic>'
  ) {
    reportAssistantStopError(ctx)
  }
}

function reportAssistantStopError(ctx: SdkMessageContext): void {
  // 同一 turn 可能收到多条 partial assistant（thinking / text），只报一次
  if (ctx.turnSummary.current === ASSISTANT_STOP_ERROR_SUMMARY) return
  ctx.turnSummary.current = ASSISTANT_STOP_ERROR_SUMMARY
  console.error(
    `[agent] assistant stop_reason=error session=${ctx.designSessionId}`,
  )
  ctx.onEvent({
    type: 'error',
    data: {
      error: appError(
        'AGENT_FAILED',
        ASSISTANT_STOP_ERROR_SUMMARY,
        'assistant stop_reason=error',
      ),
    },
  })
}

async function handleToolUseBlock(
  b: Record<string, unknown>,
  msg: SDKMessage,
  parentToolUseId: string | null,
  ctx: SdkMessageContext,
  streamPartId?: string,
): Promise<void> {
  const name = b.name as string
  const input = (b.input as Record<string, unknown>) || {}
  const toolUseId = b.id as string
  if (toolUseId && name) ctx.toolUseMap.set(toolUseId, name)

  console.log(
    `[agent] tool_use: name=${name}, isSubAgent=${!!parentToolUseId}, inputKeys=${Object.keys(input).join(',')}`,
  )

  if (name === 'Write') {
    handleWriteTool(input, msg, parentToolUseId, ctx)
  }

  if ((name === 'Agent' || name === 'Task') && toolUseId && !parentToolUseId) {
    recordAgentDispatchStart(ctx.workspacePath, toolUseId, {
      description: typeof input.description === 'string' ? input.description : undefined,
      subagentType: typeof input.subagent_type === 'string' ? input.subagent_type : undefined,
      resume: typeof input.resume === 'string' ? input.resume : undefined,
    })
  }

  // Reuse stream-allocated part id when present
  const existingId =
    (toolUseId ? ctx.toolPartIds.get(toolUseId) : undefined) || streamPartId
  const part = buildToolPart(b, parentToolUseId, existingId)
  emitPartUpsert(ctx, part)
}

function handleWriteTool(
  input: Record<string, unknown>,
  msg: SDKMessage,
  parentToolUseId: string | null,
  ctx: SdkMessageContext,
): void {
  const filePath = input.file_path as string
  const fileContent = input.content as string
  console.log(
    `[agent] Write tool: path=${filePath?.slice(-50)}, size=${fileContent?.length || 0}, isSubAgent=${!!parentToolUseId}`,
  )
  if (!filePath || !fileContent) return

  const relPath = filePath.startsWith(ctx.workspacePath)
    ? filePath.slice(ctx.workspacePath.length).replace(/^\//, '')
    : filePath
  const prev = ctx.generatedFiles.get(relPath)
  ctx.generatedFiles.set(relPath, fileContent)
  // Identical rewrite: do not re-broadcast canvas inventory (avoids duplicate cards).
  if (prev === fileContent) return

  if (relPath.endsWith('.html')) {
    emitHtmlWriteCanvasEvents(
      relPath,
      fileContent,
      ctx.onEvent,
      ctx.projectDeviceType.current,
      ctx.workspacePath,
    )
  }
  if (relPath.endsWith('.design')) {
    handleDesignFileWrite(fileContent, ctx)
  }
}

function handleDesignFileWrite(content: string, ctx: SdkMessageContext): void {
  try {
    const design = JSON.parse(content) as {
      config?: { deviceType?: string }
      data?: Array<{
        id?: string
        title?: string
        type?: string
        devMetadata?: { htmlSrc?: string }
      }>
    }
    if (design.config?.deviceType) {
      ctx.projectDeviceType.current = normalizeDesignDeviceType(design.config.deviceType)
    }
    const deviceType = ctx.projectDeviceType.current
    const pages = (design.data || []).filter((n) => n.type === 'page' && n.id)
    if (pages.length === 0) return
    for (const page of pages) {
      const htmlSrc = page.devMetadata?.htmlSrc
      ctx.onEvent({
        type: 'canvas.page_generating',
        data: {
          pageId: page.id!,
          title: page.title || page.id!,
          description: htmlSrc,
          path: htmlSrc,
          deviceType,
        },
      })
    }
  } catch (e) {
    console.warn('[agent] failed to parse .design for canvas placeholders:', (e as Error).message)
  }
}

// ============================================================================
// user / tool_result
// ============================================================================

function handleUserMessage(msg: SDKMessage, ctx: SdkMessageContext): void {
  const parentToolUseId =
    ((msg as { parent_tool_use_id?: string | null }).parent_tool_use_id as string | null) || null
  const content = (msg as { message?: { content?: unknown } }).message?.content
  if (!Array.isArray(content)) return

  for (const block of content) {
    const b = block as Record<string, unknown>
    if (b.type !== 'tool_result') continue

    const toolUseId = b.tool_use_id as string
    const toolName = ctx.toolUseMap.get(toolUseId) || ''
    const isError = b.is_error === true
    const partId = ctx.toolPartIds.get(toolUseId) || randomUUID()
    const base: ToolPart = {
      id: partId,
      type: 'tool',
      toolUseId,
      name: toolName || 'tool',
      parentToolUseId,
      state: { status: 'pending', input: rememberedToolInput(ctx, toolUseId) },
    }
    const updated = applyToolResultToPart(base, b, isError)
    emitPartUpsert(ctx, updated)

    if (toolName === 'Agent' || toolName === 'Task') {
      handleSubAgentToolResult(updated, toolUseId, ctx)
    } else if (toolName === 'TaskOutput') {
      handleTaskOutputToolResult(updated, toolUseId, ctx)
    } else if (
      toolName === 'mcp__host__create_design_project'
      && updated.state.status === 'completed'
    ) {
      handleCreateDesignProjectResult(ctx)
    } else if (updated.state.status === 'error') {
      handleToolResultError(updated, toolName, ctx)
    }
  }
}

function handleCreateDesignProjectResult(ctx: SdkMessageContext): void {
  // Host MCP writes files directly, so it bypasses the SDK Write side-channel.
  // Re-read the authoritative .design before emitting the complete page inventory.
  ctx.projectDeviceType.current = readProjectDeviceType(ctx.workspacePath)
  scanAndEmitPageGenerated(
    ctx.workspacePath,
    ctx.generatedFiles,
    ctx.onEvent,
    ctx.projectDeviceType.current,
  )
}

function handleSubAgentToolResult(part: ToolPart, toolUseId: string, ctx: SdkMessageContext): void {
  const resultText =
    typeof part.state.status === 'string' && 'output' in part.state
      ? extractToolResultText({ content: (part.state as { output?: unknown }).output })
      : ''
  const agentId = extractAgentIdFromToolResult(resultText)
  const isAsyncLaunch = /launched successfully|async agent|async_launched/i.test(resultText)
  const isSubAgentError =
    /terminated early|api error|error_during_execution|error_max_turns|doesn't want to proceed|tool use was rejected|aborted_streaming|STOP what you are doing|stream closed/i.test(
      resultText,
    )

  if (agentId) {
    recordAgentDispatchId(ctx.workspacePath, agentId, { toolUseId })
  }

  let next = part
  if (isAsyncLaunch) {
    next = withToolProgress(part, resultText.slice(0, 120) || '子 Agent 运行中')
  } else if (isSubAgentError && part.state.status !== 'error') {
    next = {
      ...part,
      state: {
        status: 'error',
        input: part.state.input,
        error: resultText.slice(0, 2000) || '子 Agent 失败',
        output: 'output' in part.state ? part.state.output : resultText,
      },
    }
  }
  emitPartUpsert(ctx, next)

  if (!isAsyncLaunch) {
    scanAndEmitPageGenerated(
      ctx.workspacePath,
      ctx.generatedFiles,
      ctx.onEvent,
      ctx.projectDeviceType.current,
    )
  }
}

function handleTaskOutputToolResult(part: ToolPart, toolUseId: string, ctx: SdkMessageContext): void {
  const resultText =
    'output' in part.state ? extractToolResultText({ content: part.state.output }) : ''
  const agentId = extractAgentIdFromToolResult(resultText)
  if (agentId) {
    recordAgentDispatchId(ctx.workspacePath, agentId, { toolUseId })
  }
  emitPartUpsert(ctx, part)
  scanAndEmitPageGenerated(
    ctx.workspacePath,
    ctx.generatedFiles,
    ctx.onEvent,
    ctx.projectDeviceType.current,
  )
}

function handleToolResultError(part: ToolPart, toolName: string, ctx: SdkMessageContext): void {
  const err =
    part.state.status === 'error' ? part.state.error : '工具执行失败'
  console.error(`[agent] tool_result error [${toolName || 'unknown'}]:`, err.slice(0, 500))
  ctx.onEvent({
    type: 'error',
    data: {
      error: appError('AGENT_FAILED', `[${toolName || '工具'}] ${err.slice(0, 150)}`, err.slice(0, 1000)),
      toolUseId: part.toolUseId,
    },
  })
}

// ============================================================================
// result
// ============================================================================

function handleResultMessage(msg: SDKMessage, ctx: SdkMessageContext): void {
  const result = msg as {
    result?: string
    subtype?: string
    parent_tool_use_id?: string | null
    terminal_reason?: string
    errors?: string[]
  }

  if (result.parent_tool_use_id) {
    const ok = result.subtype === 'success'
    const summary = (result.result || '').trim()
    const partId = ctx.toolPartIds.get(result.parent_tool_use_id) || randomUUID()
    const input = rememberedToolInput(ctx, result.parent_tool_use_id)
    const part: ToolPart = {
      id: partId,
      type: 'tool',
      toolUseId: result.parent_tool_use_id,
      name: 'Agent',
      parentToolUseId: null,
      state: ok
        ? {
            status: 'completed',
            input,
            output: summary || '子 Agent 已完成',
          }
        : {
            status: 'error',
            input,
            error: summary || (result.errors || []).join('\n') || '子 Agent 失败',
          },
    }
    emitPartUpsert(ctx, part)
    if (ok) {
      scanAndEmitPageGenerated(
        ctx.workspacePath,
        ctx.generatedFiles,
        ctx.onEvent,
        ctx.projectDeviceType.current,
      )
    }
    return
  }

  if (result.subtype === 'success') {
    handleMainAgentSuccess(result.result || '', result.terminal_reason, ctx)
  } else if (
    result.subtype === 'error_max_turns'
    || result.subtype === 'error_during_execution'
    || result.subtype === 'error_max_budget_usd'
    || result.subtype === 'error_max_structured_output_retries'
  ) {
    handleMainAgentError(
      result.subtype,
      result.result || '',
      result.terminal_reason,
      result.errors,
      ctx,
    )
  }

  // 不在此直接 done()：若有 mid-turn steer，需保持 stdin 打开以消费后续 turn。
  // PromptQueue.noteResult 在追平 messagesSent 或 idle 宽限后关闭。
  ctx.promptQueue.noteResult()
}

function handleMainAgentSuccess(
  resultText: string,
  terminalReason: string | undefined,
  ctx: SdkMessageContext,
): void {
  const isApiError = /API Error|Connection closed mid-response|error_during_execution/i.test(resultText)
  if (isApiError) {
    console.error(`[agent] result subtype=success but contains API Error:`, resultText.slice(0, 500))
    ctx.onEvent({
      type: 'error',
      data: {
        error: appError('AGENT_FAILED', resultText.slice(0, 200) || 'API 错误', resultText),
      },
    })
    return
  }

  if (terminalReason && terminalReason !== 'completed' && terminalReason !== 'max_turns') {
    console.log(`[agent] result subtype=success but terminal_reason=${terminalReason}`)
  }

  scanAndEmitPageGenerated(
    ctx.workspacePath,
    ctx.generatedFiles,
    ctx.onEvent,
    ctx.projectDeviceType.current,
  )
  ctx.turnSummary.current = resultText || 'Agent 执行完成'
}

function handleMainAgentError(
  subtype: string,
  errorDetail: string,
  terminalReason: string | undefined,
  errors: string[] | undefined,
  ctx: SdkMessageContext,
): void {
  const detail =
    errors && errors.length > 0
      ? `${errorDetail}\n--- errors ---\n${errors.join('\n')}`
      : errorDetail
  console.error(`[agent] result error [${subtype}] terminal=${terminalReason || 'n/a'}:`, detail.slice(0, 1000))

  if (terminalReason === 'aborted_streaming' || terminalReason === 'aborted_tools') {
    const message = '模型生成被服务端中断，请重试'
    ctx.turnSummary.current = message
    ctx.onEvent({
      type: 'error',
      data: {
        error: appError('AGENT_FAILED', message, detail || terminalReason),
      },
    })
    return
  }

  let message = errorDetail.slice(0, 200)
  if (subtype === 'error_max_turns') {
    message = `已达到最大轮次限制（${terminalReason || 'max_turns'}），请细化任务或调高 maxTurns`
  } else if (subtype === 'error_max_budget_usd') {
    message = `已达到预算上限（${terminalReason || 'blocking_limit'}），请提高预算限制`
  }

  ctx.onEvent({
    type: 'error',
    data: {
      error: appError('AGENT_FAILED', message, detail),
    },
  })
}

// ============================================================================
// task_progress
// ============================================================================

function handleTaskProgress(msg: SDKMessage, ctx: SdkMessageContext): void {
  const taskMsg = msg as {
    type?: string
    summary?: string
    description?: string
    parent_tool_use_id?: string
    tool_use_id?: string
  }
  if (taskMsg.type !== 'task_progress' && taskMsg.type !== 'task_notification') return

  const summary = taskMsg.summary || taskMsg.description || ''
  const toolUseId = taskMsg.parent_tool_use_id || taskMsg.tool_use_id
  if (!toolUseId) return

  const partId = ctx.toolPartIds.get(toolUseId) || randomUUID()
  const isDone = taskMsg.type === 'task_notification'
  const input = rememberedToolInput(ctx, toolUseId)
  const part: ToolPart = {
    id: partId,
    type: 'tool',
    toolUseId,
    name: 'Agent',
    parentToolUseId: null,
    state: isDone
      ? { status: 'completed', input, output: summary || '子 Agent 已完成' }
      : { status: 'running', input, progress: summary.slice(0, 160) },
  }
  emitPartUpsert(ctx, part)
}

/** Emit initial empty assistant message for the turn */
export function emitAssistantPlaceholder(
  designSessionId: string,
  assistantMessageId: string,
  onEvent: (e: SSEEvent) => void,
): void {
  const message: AssistantMessage = {
    id: assistantMessageId,
    sessionId: designSessionId,
    role: 'assistant',
    parts: [],
    createdAt: Date.now(),
  }
  onEvent({ type: 'message.upsert', data: { message } })
}
