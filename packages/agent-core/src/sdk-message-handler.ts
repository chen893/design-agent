/**
 * SDK message → SSE Message/Part events (+ canvas side-channel).
 */
import { randomUUID } from 'node:crypto'
import type { SDKMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk'
import type {
  AgentEvent,
  AgentPart,
  AgentToolPart,
  DesignDeviceType,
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
import {
  AgentTerminalLatch,
  type AgentRunFailure,
} from './agent-terminal.js'
import type { CanvasScannerLimits } from './workspace-scanner.js'
import type { HostCompletionGate } from './host-completion.js'

export interface SdkMessageContext {
  designSessionId: string
  assistantMessageId: string
  onEvent: (e: AgentEvent) => void
  /** Persist the provider session id before processing later stream events. */
  onProviderSessionId: (providerSessionId: string) => void | Promise<void>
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
  /** In-flight stream blocks for the current complete assistant message. */
  streamParts: StreamPartBinding[]
  /** reasoning part id → wall-clock start（finalize 时写 endedAt，刷新后可还原耗时） */
  reasoningStartedAt: Map<string, number>
  /** Tool errors already emitted by hooks/canUseTool or this message projector. */
  reportedToolErrorIds: Set<string>
  /**
   * SDK assistant message uuid currently being streamed.
   * Gateway UUID churn is tolerated; the complete assistant message closes the binding scope.
   */
  streamAssistantUuid: { current: string | null }
  promptQueue: {
    noteResult: () => void
  }
  projectDeviceType: { current: DesignDeviceType }
  canvasScannerLimits: CanvasScannerLimits
  /** Accepted manifest paths are the only Canvas files this run may publish. */
  publishableCanvasPaths?: () => ReadonlySet<string>
  /** Captured provider session id for this turn. */
  providerSessionId: { current: string | null }
  /** One terminal decision for the SDK query; the first decision wins. */
  terminalLatch: AgentTerminalLatch
  completionGate: HostCompletionGate
  /** Guard 已显式标记 tool loop 时，抑制 SDK hook_stopped 的重复 run error。 */
  getToolLoopFailure?: () => string | null
  /** 当前 query 是否由宿主主动中断；用于区分正常 stop/steer 与 provider abort。 */
  getInterruptReason?: () => 'user' | 'superseded' | 'error' | 'watchdog' | 'shutdown' | null
  /** SDK 权限/MCP 控制通道关闭；调用方应终止当前 query，禁止继续重试工具。 */
  onToolControlStreamClosed?: (toolUseId: string, toolName: string, detail: string) => void
}

export async function handleSDKMessage(msg: SDKMessage, ctx: SdkMessageContext): Promise<void> {
  await captureSessionId(msg, ctx)

  switch (msg.type) {
    case 'system':
      // Redacted thinking heartbeats can arrive once per token. They are not
      // durable progress and logging each one hides actionable tool events.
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

async function captureSessionId(msg: SDKMessage, ctx: SdkMessageContext): Promise<void> {
  const sid = (msg as { session_id?: string }).session_id
  if (typeof sid === 'string' && sid && ctx.providerSessionId.current !== sid) {
    ctx.providerSessionId.current = sid
    await ctx.onProviderSessionId(sid)
  }
}

function hasMeaningfulToolInput(input: Record<string, unknown> | undefined): boolean {
  if (!input) return false
  return Object.keys(input).some((k) => k !== '_partial')
}

function rememberToolInput(ctx: SdkMessageContext, part: AgentToolPart): void {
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

function emitPartUpsert(ctx: SdkMessageContext, part: AgentPart): void {
  // Preserve known tool input when a later upsert arrives without it (tool_result, task_progress).
  let next = part
  if (part.type === 'tool' && !hasMeaningfulToolInput(part.state.input)) {
    const remembered = rememberedToolInput(ctx, part.toolUseId)
    if (hasMeaningfulToolInput(remembered)) {
      next = { ...part, state: { ...part.state, input: remembered } } as AgentToolPart
    }
  }
  ctx.onEvent({
    type: 'part.upsert',
    data: { messageId: ctx.assistantMessageId, part: next },
  })
  if (next.type === 'tool') {
    for (const [toolUseId, partId] of ctx.toolPartIds) {
      if (partId !== next.id || toolUseId === next.toolUseId) continue
      ctx.toolPartIds.delete(toolUseId)
      ctx.toolInputMap.delete(toolUseId)
    }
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
 * 部分网关会在同一 content block 内更换 uuid。若因此 clear streamParts，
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

type StreamPartKind = 'reasoning' | 'text' | 'tool'

interface StreamPartBinding {
  index: number
  kind: StreamPartKind
  parentToolUseId: string | null
  id: string
}

function findStreamPart(
  ctx: SdkMessageContext,
  index: number,
  kind: StreamPartKind,
  parentToolUseId: string | null,
): StreamPartBinding | undefined {
  return ctx.streamParts.find((part) => (
    part.index === index
    && part.kind === kind
    && part.parentToolUseId === parentToolUseId
  ))
}

function bindStreamPart(
  ctx: SdkMessageContext,
  index: number,
  kind: StreamPartKind,
  parentToolUseId: string | null,
  id: string,
): void {
  const existing = findStreamPart(ctx, index, kind, parentToolUseId)
  if (existing) {
    existing.id = id
    return
  }
  ctx.streamParts.push({ index, kind, parentToolUseId, id })
}

function claimStreamPart(
  ctx: SdkMessageContext,
  index: number,
  kind: StreamPartKind,
  parentToolUseId: string | null,
  claimedIds: ReadonlySet<string>,
): string | undefined {
  const exact = findStreamPart(ctx, index, kind, parentToolUseId)
  if (exact && !claimedIds.has(exact.id)) return exact.id

  return ctx.streamParts.find((part) => (
    part.kind === kind
    && part.parentToolUseId === parentToolUseId
    && !claimedIds.has(part.id)
  ))?.id
}

function streamPartKind(blockType: string): StreamPartKind | null {
  if (blockType === 'thinking' || blockType === 'reasoning') return 'reasoning'
  if (blockType === 'text') return 'text'
  if (blockType === 'tool_use') return 'tool'
  return null
}

function ensureStreamPart(
  ctx: SdkMessageContext,
  index: number,
  kind: 'reasoning' | 'text',
  parentToolUseId: string | null,
): string {
  const existing = findStreamPart(ctx, index, kind, parentToolUseId)
  if (existing) return existing.id
  const id = randomUUID()
  bindStreamPart(ctx, index, kind, parentToolUseId, id)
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
    const kind = streamPartKind(blockType)
    const existing = kind
      ? findStreamPart(ctx, index, kind, parentToolUseId)
      : undefined
    let part: AgentPart | null = null
    if (blockType === 'thinking') {
      const id = existing?.id ?? randomUUID()
      const startedAt = ctx.reasoningStartedAt.get(id) ?? Date.now()
      ctx.reasoningStartedAt.set(id, startedAt)
      part = buildReasoningPart((block.thinking as string) || '', parentToolUseId, id, { startedAt })
        ?? { id, type: 'reasoning', text: '', parentToolUseId, startedAt }
    } else if (blockType === 'text') {
      part = buildTextPart((block.text as string) || '', parentToolUseId, existing?.id)
        ?? { id: existing?.id ?? randomUUID(), type: 'text', text: '', parentToolUseId }
    } else if (blockType === 'tool_use') {
      part = buildToolPart(block, parentToolUseId, existing?.id)
      if (part.type === 'tool' && part.toolUseId) {
        ctx.toolUseMap.set(part.toolUseId, part.name)
      }
    } else if (blockType === 'reasoning') {
      const id = existing?.id ?? randomUUID()
      const startedAt = ctx.reasoningStartedAt.get(id) ?? Date.now()
      ctx.reasoningStartedAt.set(id, startedAt)
      part = buildReasoningPart((block.text as string) || '', parentToolUseId, id, { startedAt })
        ?? { id, type: 'reasoning', text: '', parentToolUseId, startedAt }
    } else {
      console.log(
        `[agent:stream] content_block_start unhandled type=${blockType} index=${index} session=${ctx.designSessionId}`,
      )
    }
    if (part) {
      if (kind) bindStreamPart(ctx, index, kind, parentToolUseId, part.id)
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
  const parentToolUseId =
    ((msg as { parent_tool_use_id?: string | null }).parent_tool_use_id as string | null) || null
  const assistantError = (msg as { error?: string }).error
  if (assistantError && !parentToolUseId && message?.model !== '<synthetic>') {
    reportTypedAssistantError(ctx, assistantError)
  }
  const content = message?.content
  if (!Array.isArray(content)) return

  bindStreamAssistantUuid(ctx, (msg as { uuid?: string }).uuid)

  const terminalError = isMainAssistantStopError(message, parentToolUseId)
  const claimedStreamIds = new Set<string>()

  // opencode 模型：start 建 part → delta 追加 → end/complete 同 id finalize。
  // includePartialMessages 下完整 assistant 优先按 typed index 复用；部分兼容网关
  // 会让 stream index 与 final content index 不一致，此时按同 kind 的未完成 part 回退。
  for (let i = 0; i < content.length; i++) {
    const b = content[i] as Record<string, unknown>
    const blockType = b.type as string
    const kind = streamPartKind(blockType)
    const streamId = kind
      ? claimStreamPart(ctx, i, kind, parentToolUseId, claimedStreamIds)
      : undefined
    if (streamId) claimedStreamIds.add(streamId)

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
      // With stop_reason=error the SDK may synthesize Provider diagnostics as
      // assistant content. Keep prior stream deltas, but never finalize that
      // terminal payload into user-visible chat text.
      if (terminalError) continue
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

  for (const part of ctx.streamParts) ctx.reasoningStartedAt.delete(part.id)
  ctx.streamParts.length = 0
  ctx.streamAssistantUuid.current = null

  // 主 agent 流式被网关掐断时 SDK 仍可能正常结束 query；必须显式标失败，否则会误标 success。
  if (terminalError) {
    reportAssistantStopError(ctx, content)
  }
}

function reportTypedAssistantError(ctx: SdkMessageContext, error: string): void {
  const message = error === 'overloaded'
    ? '模型服务当前过载'
    : error === 'rate_limit'
      ? '模型请求过于频繁，请稍后重试'
      : error === 'authentication_failed' || error === 'oauth_org_not_allowed'
        ? '模型服务身份验证失败'
        : error === 'billing_error'
          ? '模型服务账户不可用'
          : error === 'model_not_found'
            ? '当前模型不可用'
            : error === 'max_output_tokens'
              ? '模型输出达到长度限制'
              : '模型服务返回错误'
  recordTerminalFailure(ctx, {
    kind: 'api_error',
    message,
    detail: `assistant error=${error}`,
  })
}

function isMainAssistantStopError(
  message: { stop_reason?: string | null; model?: string } | undefined,
  parentToolUseId: string | null,
): boolean {
  return message?.stop_reason === 'error'
    && !parentToolUseId
    && message.model !== '<synthetic>'
}

function assistantStopErrorDetail(content: unknown[]): string {
  const providerDetail = content
    .filter((block): block is Record<string, unknown> => (
      typeof block === 'object' && block !== null
    ))
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => (block.text as string).trim())
    .filter(Boolean)
    .join('\n')
  return providerDetail || 'assistant stop_reason=error'
}

function reportAssistantStopError(ctx: SdkMessageContext, content: unknown[]): void {
  const failure: AgentRunFailure = {
    kind: 'provider_error',
    message: ASSISTANT_STOP_ERROR_SUMMARY,
    detail: assistantStopErrorDetail(content),
  }
  if (!ctx.terminalLatch.fail(failure)) return
  console.error(
    `[agent] assistant stop_reason=error session=${ctx.designSessionId}`,
  )
  ctx.onEvent({
    type: 'error',
    data: {
      scope: 'run',
      error: appError(
        'AGENT_FAILED',
        failure.message,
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
    const base: AgentToolPart = {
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
      (toolName === 'Write' || toolName === 'Edit')
      && updated.state.status === 'completed'
    ) {
      handleSuccessfulFileMutation(ctx, updated)
    } else if (updated.state.status === 'error') {
      handleToolResultError(updated, toolName, ctx)
    }
  }
}

function handleSuccessfulFileMutation(ctx: SdkMessageContext, part: AgentToolPart): void {
  // The tool proposal is not authoritative: SDK permission/read-before-write checks
  // can still reject it. Only scan disk after the successful tool_result arrives.
  const filePath = part.state.input.file_path
  if (typeof filePath === 'string') ctx.completionGate.recordWorkspaceMutation(filePath)
  ctx.projectDeviceType.current = readProjectDeviceType(ctx.workspacePath)
  scanAndEmitPageGenerated(
    ctx.workspacePath,
    ctx.generatedFiles,
    ctx.onEvent,
    ctx.projectDeviceType.current,
    ctx.canvasScannerLimits,
    ctx.publishableCanvasPaths?.(),
  )
}

function handleToolResultError(part: AgentToolPart, toolName: string, ctx: SdkMessageContext): void {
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

function handleResultMessage(msg: SDKResultMessage, ctx: SdkMessageContext): void {
  if (msg.subtype === 'success') handleMainAgentSuccess(msg, ctx)
  else handleMainAgentError(msg, ctx)

  // result 是单条平台 run 的终点；关闭 prompt iterable 后 SDK 才会结束 stdin。
  ctx.promptQueue.noteResult()
}

function handleMainAgentSuccess(
  result: Extract<SDKResultMessage, { subtype: 'success' }>,
  ctx: SdkMessageContext,
): void {
  const resultText = result.result.trim()
  if (result.is_error || result.api_error_status != null) {
    const status = result.api_error_status
    recordTerminalFailure(ctx, {
      kind: status != null ? 'api_error' : 'provider_error',
      message: resultText || (status != null ? `模型 API 请求失败（HTTP ${status}）` : '模型执行失败'),
      ...(resultText ? { detail: resultText } : {}),
    })
    return
  }

  const terminalReason = result.terminal_reason
  if (terminalReason === 'aborted_streaming' || terminalReason === 'aborted_tools') {
    if (ctx.getInterruptReason?.() != null) return
    recordTerminalFailure(ctx, {
      kind: 'provider_error',
      message: '模型在完成任务前中断',
      detail: terminalReason,
    })
    return
  }
  if (terminalReason === 'max_turns') {
    recordTerminalFailure(ctx, {
      kind: 'max_turns',
      message: '已达到最大轮次限制，任务未完成',
      detail: terminalReason,
    })
    return
  }
  if (terminalReason && terminalReason !== 'completed') {
    recordTerminalFailure(ctx, {
      kind: 'provider_error',
      message: '模型在完成任务前停止',
      detail: terminalReason,
    })
    return
  }

  const completionFailure = ctx.completionGate.completionFailure()
  if (completionFailure) {
    recordTerminalFailure(ctx, completionFailure)
    return
  }

  // Canvas projection is part of the durable delivery contract. Emit it before
  // committing success so a host persistence rejection can win the terminal latch.
  scanAndEmitPageGenerated(
    ctx.workspacePath,
    ctx.generatedFiles,
    ctx.onEvent,
    ctx.projectDeviceType.current,
    ctx.canvasScannerLimits,
    ctx.publishableCanvasPaths?.(),
  )
  ctx.terminalLatch.succeed(resultText || 'Agent 执行完成')
}

function handleMainAgentError(
  result: Exclude<SDKResultMessage, { subtype: 'success' }>,
  ctx: SdkMessageContext,
): void {
  const detail = result.errors.filter(Boolean).join('\n')
  const terminalReason = result.terminal_reason

  if (terminalReason === 'hook_stopped' && ctx.getToolLoopFailure?.()) {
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
    recordTerminalFailure(ctx, {
      kind: 'provider_error',
      message: '模型在完成任务前中断',
      detail: detail || terminalReason,
    })
    return
  }

  const failure: AgentRunFailure = result.subtype === 'error_max_turns'
    ? { kind: 'max_turns', message: '已达到最大轮次限制，任务未完成', ...(detail ? { detail } : {}) }
    : result.subtype === 'error_max_budget_usd'
      ? { kind: 'max_budget', message: '已达到预算上限，任务未完成', ...(detail ? { detail } : {}) }
      : result.subtype === 'error_max_structured_output_retries'
        ? { kind: 'structured_output', message: '模型无法生成有效的结构化结果', ...(detail ? { detail } : {}) }
        : { kind: 'provider_error', message: detail.split('\n')[0] || '模型执行失败', ...(detail ? { detail } : {}) }
  recordTerminalFailure(ctx, failure)
}

function recordTerminalFailure(ctx: SdkMessageContext, failure: AgentRunFailure): void {
  if (!ctx.terminalLatch.fail(failure)) return
  console.error(`[agent] terminal failure [${failure.kind}]:`, failure.detail || failure.message)
  ctx.onEvent({
    type: 'error',
    data: {
      scope: 'run',
      error: appError('AGENT_FAILED', failure.message),
    },
  })
}
