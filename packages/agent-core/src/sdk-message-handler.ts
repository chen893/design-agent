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
import { appError, toolError } from '@design-agent/shared'
import {
  applyToolResultToPart,
  buildReasoningPart,
  buildTextPart,
  buildToolPart,
  extractToolResultText,
  isToolControlStreamClosed,
} from './part-builders.js'
import { scanAndEmitPageGenerated } from './workspace-scanner.js'
import { readProjectDeviceType } from './project-device.js'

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
  /** Tool errors already emitted by hooks/canUseTool or this message projector. */
  reportedToolErrorIds: Set<string>
  /**
   * SDK assistant message uuid currently being streamed.
   * When it changes, streamPartIds resets so the next message does not reuse ids.
   */
  streamAssistantUuid: { current: string | null }
  promptQueue: {
    noteResult: () => void
  }
  projectDeviceType: { current: DesignDeviceType }
  /** Last main-agent result summary (for turn.finish) */
  turnSummary: { current: string }
  /** Captured Claude session id this turn */
  claudeSessionId: { current: string | null }
  /** Guard 已显式标记 tool loop 时，抑制 SDK hook_stopped 的重复 run error。 */
  getToolLoopFailure?: () => string | null
  /** 当前 query 是否由宿主主动中断；用于区分正常 stop/steer 与 provider abort。 */
  getInterruptReason?: () => 'user' | 'superseded' | 'error' | 'watchdog' | 'shutdown' | null
  /** SDK 权限/MCP 控制通道关闭；调用方应终止当前 query，禁止继续重试工具。 */
  onToolControlStreamClosed?: (toolUseId: string, toolName: string, detail: string) => void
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
  field: 'text' | 'reasoning',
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
    } else if (d.type === 'input_json_delta') {
      // Write/Edit JSON can be tens of kilobytes. The final assistant block
      // immediately upserts the complete input, so partial JSON only floods SSE.
      return
    } else if (d.type === 'signature_delta') {
      // Provider metadata for signed reasoning blocks; not user-visible content.
      return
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
      scope: 'run',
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

  // Reuse stream-allocated part id when present
  const existingId =
    (toolUseId ? ctx.toolPartIds.get(toolUseId) : undefined) || streamPartId
  const part = buildToolPart(b, parentToolUseId, existingId)
  emitPartUpsert(ctx, part)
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
    const resultText = extractToolResultText(b)
    const controlStreamClosed = isError && isToolControlStreamClosed(resultText)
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

    if (controlStreamClosed) {
      ctx.onToolControlStreamClosed?.(toolUseId, toolName || 'tool', resultText)
      continue
    }

    if (
      toolName === 'mcp__host__create_design_project'
      && updated.state.status === 'completed'
    ) {
      handleCreateDesignProjectResult(ctx)
    } else if (
      (toolName === 'Write' || toolName === 'Edit')
      && updated.state.status === 'completed'
    ) {
      handleSuccessfulFileMutation(ctx)
    } else if (updated.state.status === 'error') {
      handleToolResultError(updated, toolName, ctx)
    }
  }
}

function handleSuccessfulFileMutation(ctx: SdkMessageContext): void {
  // The tool proposal is not authoritative: SDK permission/read-before-write checks
  // can still reject it. Only scan disk after the successful tool_result arrives.
  ctx.projectDeviceType.current = readProjectDeviceType(ctx.workspacePath)
  scanAndEmitPageGenerated(
    ctx.workspacePath,
    ctx.generatedFiles,
    ctx.onEvent,
    ctx.projectDeviceType.current,
  )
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

function handleToolResultError(part: ToolPart, toolName: string, ctx: SdkMessageContext): void {
  const err =
    part.state.status === 'error' ? part.state.error : '工具执行失败'
  console.error(`[agent] tool_result error [${toolName || 'unknown'}]:`, err.slice(0, 500))
  if (ctx.reportedToolErrorIds.has(part.toolUseId)) return
  ctx.reportedToolErrorIds.add(part.toolUseId)
  ctx.onEvent({
    type: 'error',
    data: {
      scope: 'tool',
      toolUseId: part.toolUseId,
      error: toolError(
        'TOOL_EXECUTION_FAILED',
        `[${toolName || '工具'}] ${err.slice(0, 150)}`,
      ),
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
    terminal_reason?: string
    errors?: string[]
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

  // result 是单条平台 run 的终点；关闭 prompt iterable 后 SDK 才会结束 stdin。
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
        scope: 'run',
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

  if (terminalReason === 'hook_stopped' && ctx.getToolLoopFailure?.()) {
    ctx.turnSummary.current = ctx.getToolLoopFailure()!
    return
  }

  if (terminalReason === 'aborted_streaming' || terminalReason === 'aborted_tools') {
    const interruptReason = ctx.getInterruptReason?.()
    if (
      interruptReason === 'user'
      || interruptReason === 'superseded'
      || interruptReason === 'shutdown'
    ) {
      return
    }
    console.error(`[agent] result error [${subtype}] terminal=${terminalReason}:`, detail.slice(0, 1000))
    const message = '模型生成被服务端中断，请重试'
    ctx.turnSummary.current = message
    ctx.onEvent({
      type: 'error',
      data: {
        scope: 'run',
        error: appError('AGENT_FAILED', message, detail || terminalReason),
      },
    })
    return
  }

  console.error(`[agent] result error [${subtype}] terminal=${terminalReason || 'n/a'}:`, detail.slice(0, 1000))

  let message = errorDetail.slice(0, 200)
  if (subtype === 'error_max_turns') {
    message = `已达到最大轮次限制（${terminalReason || 'max_turns'}），请细化任务或调高 maxTurns`
  } else if (subtype === 'error_max_budget_usd') {
    message = `已达到预算上限（${terminalReason || 'blocking_limit'}），请提高预算限制`
  }

  ctx.onEvent({
    type: 'error',
    data: {
      scope: 'run',
      error: appError('AGENT_FAILED', message, detail),
    },
  })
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
