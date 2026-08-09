/**
 * Agent 模块 — 严格按《基于 Claude-Agent-SDK 的类 Design Agent 系统技术方案》实现
 *
 * 架构分层（方案 §1.1）：
 *   接入层 → 编排层（Main Agent） → 执行层
 *         → 资源层（当前 Design Skill + design_libraries） → 沙箱与会话层
 *
 * 本文件只关心 query 的启停与生命周期，消息解析在 sdk-message-handler.ts，
 * 工具：host-tools.ts（Host Contract）+ mcp-tools.ts（生图）；prompt 在 agent-definitions.ts，扫描在 workspace-scanner.ts。
 *
 * 主 Agent：Host 将当前会话选中的 Design Skill 附加到最新用户轮次；
 * Host 管理 .design 与项目资产，Agent 只修改页面实现文件。
 */
import {
  query,
  type Options,
  type SDKMessage,
  type Settings,
  type CanUseTool,
  type HookCallback,
} from '@anthropic-ai/claude-agent-sdk'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import {
  PROJECT_CLAUDE_DIR,
} from './paths.js'
import {
  createImageToolsServer,
  IMAGE_MCP_SERVER_ID,
  IMAGE_TOOL_NAME,
} from './mcp-tools.js'
import {
  createHostToolsServer,
  DESIGN_HOST_TOOL_NAMES,
  SKILL_AUTHORING_HOST_TOOL_NAMES,
} from './host-tools.js'
import {
  prepareDesignSkillForRun,
  prepareDesignSkillContextView,
  listResolvedDesignSkills,
  type ResolvedDesignSkill,
} from './design-skills.js'
import {
  resolveReadablePath,
  resolveWorkspaceWritePath,
  validateGlobPattern,
  type PathSafetyFailureReason,
} from './path-safety.js'
import {
  buildAdditionalDirectories,
  buildDesignTaskContext,
  buildSystemPrompt,
  composeDesignTaskMessage,
  type AgentTaskKind,
} from './agent-definitions.js'
import { resolveDesignLibrary } from './design-libraries.js'
import { handleSDKMessage, type SdkMessageContext } from './sdk-message-handler.js'
import { isToolControlStreamClosed, sanitizePublicToolError } from './part-builders.js'
import type { AgentHost, AgentHostEmitResult } from './host.js'
import {
  scanAndEmitPageGenerated,
  recordHtmlFileBaselines,
  snapshotHtmlFilesInWorkspace,
} from './workspace-scanner.js'
import { readProjectDeviceType } from './project-device.js'
import { createPromptQueue, type PromptQueue } from './prompt-queue.js'
import {
  AppError,
  toolError,
  type AgentEvent,
  type AskUserQuestionItem,
  type DesignDeviceType,
  type ToolErrorCode,
  AskUserQuestionItemsSchema,
} from '@design-agent/shared'
import {
  ToolFailureGuard,
  type ToolFailureDecision,
} from './tool-failure-guard.js'
import type { AgentExecutionConfig } from './agent-execution-config.js'
import {
  AgentTerminalLatch,
  type AgentRunFailure,
} from './agent-terminal.js'
import { ClaudeProcessTracker } from './claude-process.js'
import { SdkRunProgressTracker } from './sdk-run-progress.js'
import { McpOperationLatch } from './mcp-operation-latch.js'
import { HostCompletionGate } from './host-completion.js'
import {
  discoverHostOwnedProjectAssetPaths,
} from './host-contract-scaffold.js'
import {
  deliverRunResultAfterCleanup,
  forcedCleanupFence,
} from './run-completion-fence.js'
import {
  buildClaudeProcessEnvironment,
  type ClaudeTelemetryContext,
} from './claude-telemetry.js'

// ============================================================================
// 仅提取项目级 settings 中的运行参数；Skill 使用隔离的只读上下文快照。
// ============================================================================

function loadIsolatedSdkConfig(executionConfig: AgentExecutionConfig): {
  settings: Settings
  env: Record<string, string>
} {
  const settings: Settings = {
    permissions: { defaultMode: 'default' },
    model: 'sonnet',
  }
  const runtimeEnv: Record<string, string> = {}

  // 优先读取项目级 .claude/settings.json，回退到 ~/.claude/settings.json
  const projectSettingsPath = join(PROJECT_CLAUDE_DIR, 'settings.json')
  const userSettingsPath = join(homedir(), '.claude', 'settings.json')

  const settingsPath = existsSync(projectSettingsPath) ? projectSettingsPath : userSettingsPath
  console.log(`[agent] reading settings from: ${settingsPath}`)

  if (existsSync(settingsPath)) {
    try {
      const raw = JSON.parse(readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>
      const env = (raw.env as Record<string, string>) || {}
      const ALLOWED_ENV_KEYS = [
        'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL',
        'ANTHROPIC_REASONING_MODEL',
        'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME',
        'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME',
        'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL_NAME',
        'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
        // SDK 流式看门狗（默认启用，300s 流空闲则中止并重试）
        'CLAUDE_ENABLE_STREAM_WATCHDOG', 'CLAUDE_STREAM_IDLE_TIMEOUT_MS',
        // SDK 重试策略（默认 10 次，上限 15）
        'CLAUDE_CODE_MAX_RETRIES', 'CLAUDE_CODE_RETRY_WATCHDOG',
        // 后台子 Agent 停滞超时（默认 600s，仅 run_in_background 生效）
        'CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS',
      ]
      for (const k of ALLOWED_ENV_KEYS) {
        if (env[k]) runtimeEnv[k] = env[k]
      }
    } catch (e) {
      console.warn(`[agent] failed to read ${settingsPath}:`, (e as Error).message)
    }
  }

  runtimeEnv.API_TIMEOUT_MS = String(executionConfig.apiTimeoutMs)

  return { settings, env: runtimeEnv }
}

/** 从 settings.json 读取 Agent 运行时配置（模型、推理强度等） */
function loadAgentRuntimeConfig(executionConfig: AgentExecutionConfig): {
  sdkSettings: Settings
  sdkEnv: Record<string, string>
  model: string
  effort: string
  thinking: { type: 'adaptive' } | { type: 'disabled' }
} {
  const isolated = loadIsolatedSdkConfig(executionConfig)

  let model = 'sonnet'
  let effort = 'high'
  let alwaysThinking = true

  const projectSettingsPath = join(PROJECT_CLAUDE_DIR, 'settings.json')
  const userSettingsPath = join(homedir(), '.claude', 'settings.json')
  const settingsPath = existsSync(projectSettingsPath) ? projectSettingsPath : userSettingsPath

  if (existsSync(settingsPath)) {
    try {
      const raw = JSON.parse(readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>
      if (typeof raw.model === 'string') model = raw.model
      if (typeof raw.effortLevel === 'string') effort = raw.effortLevel
      if (raw.alwaysThinkingEnabled === false) alwaysThinking = false
    } catch {
      // 解析失败时使用默认值
    }
  }

  return {
    sdkSettings: isolated.settings,
    sdkEnv: isolated.env,
    model,
    effort,
    thinking: alwaysThinking ? { type: 'adaptive' } : { type: 'disabled' },
  }
}

// ============================================================================
// 权限审批（方案 §4.5）
// ============================================================================

function toolInput(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function toolResponseError(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  const response = value as Record<string, unknown>
  const structured = response.structuredContent
  if (
    structured && typeof structured === 'object'
    && (structured as Record<string, unknown>).ok === false
  ) {
    const error = (structured as Record<string, unknown>).error
    if (typeof error === 'string') return error
    if (error && typeof error === 'object') {
      const message = (error as Record<string, unknown>).message
      if (typeof message === 'string') return message
      try {
        return JSON.stringify(error).slice(0, 1_000)
      } catch { /* use the stable fallback below */ }
    }
    return 'MCP tool returned structuredContent.ok=false'
  }
  if (response.ok === false) {
    return typeof response.error === 'string' ? response.error : 'MCP tool returned ok=false'
  }
  if (response.isError === true) {
    if (Array.isArray(response.content)) {
      const text = response.content
        .map((item) => item && typeof item === 'object' ? (item as Record<string, unknown>).text : undefined)
        .find((item): item is string => typeof item === 'string' && item.trim().length > 0)
      if (text) return text.slice(0, 1_000)
    }
    return 'MCP tool returned isError=true'
  }
  return undefined
}

const ASK_USER_TIMEOUT_PERMISSION_MESSAGE = 'ASK_USER_TIMEOUT: the host closed the unanswered question.'
const ASK_USER_CANCELLED_PERMISSION_MESSAGE = 'ASK_USER_CANCELLED: the host cancelled the pending question.'

type AskUserInterruption =
  | { kind: 'timeout'; message: string }
  | { kind: 'cancelled'; message: string; abortReason: Extract<AbortReason, 'user' | 'superseded' | 'shutdown'> }

function isAskUserInterruption(toolName: string, reason: string): boolean {
  return toolName === 'AskUserQuestion'
    && (
      reason.includes('ASK_USER_CANCELLED')
      || reason.includes('ASK_USER_TIMEOUT')
    )
}

function askUserInterruption(error: unknown): AskUserInterruption | undefined {
  if (error instanceof AppError && error.code === 'ASK_USER_TIMEOUT') {
    return { kind: 'timeout', message: ASK_USER_TIMEOUT_PERMISSION_MESSAGE }
  }
  if (error instanceof AppError && error.code === 'ASK_USER_CANCELLED') {
    const reason = error.reason
    const abortReason = reason === 'superseded' || reason === 'shutdown' ? reason : 'user'
    return { kind: 'cancelled', message: ASK_USER_CANCELLED_PERMISSION_MESSAGE, abortReason }
  }
  return undefined
}

function decisionAttempt(decision: ToolFailureDecision): number | undefined {
  return decision.action === 'allow' ? undefined : decision.count
}

interface ToolAccessPolicy {
  workspacePath: string
  allowedReadRoots: readonly string[]
  allowedToolNames?: ReadonlySet<string>
  hostOwnedProjectAssetPaths?: readonly string[]
  allowedWriteRoots?: () => readonly string[]
}

type ToolAccessDecision =
  | { action: 'allow'; updatedInput: Record<string, unknown> }
  | { action: 'deny'; code: ToolErrorCode; message: string }
  | { action: 'prompt' }

const TOOL_ERROR_CODE_BY_PATH_REASON: Record<PathSafetyFailureReason, ToolErrorCode> = {
  invalid_input: 'TOOL_INVALID_INPUT',
  not_found: 'TOOL_RESOURCE_NOT_FOUND',
  outside_scope: 'TOOL_PATH_DENIED',
  permission: 'TOOL_PERMISSION_DENIED',
  io: 'TOOL_EXECUTION_FAILED',
}

function denyForPathFailure(
  toolName: string,
  failure: { reason: PathSafetyFailureReason; error: string },
): Extract<ToolAccessDecision, { action: 'deny' }> {
  return {
    action: 'deny',
    code: TOOL_ERROR_CODE_BY_PATH_REASON[failure.reason],
    message: `${toolName} denied: ${failure.error}`,
  }
}

function evaluateToolAccess(
  toolName: string,
  input: Record<string, unknown>,
  policy: ToolAccessPolicy,
): ToolAccessDecision {
  const {
    workspacePath,
    allowedReadRoots,
    allowedToolNames = new Set<string>(),
    hostOwnedProjectAssetPaths = [],
    allowedWriteRoots,
  } = policy

  if (!allowedToolNames.has(toolName)) {
    return {
      action: 'deny',
      code: 'TOOL_PERMISSION_DENIED',
      message: `${toolName} denied: tool is not available for this task kind`,
    }
  }

  if (toolName === 'AskUserQuestion') return { action: 'prompt' }

  if (toolName === 'Read' || toolName === 'Grep' || toolName === 'Glob') {
    const pathKey = toolName === 'Read' ? 'file_path' : 'path'
    const normalizedInput = toolName === 'Read' && input.pages === ''
      ? Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'pages'))
      : input
    const suppliedPath = normalizedInput[pathKey]
    if (toolName === 'Read' && typeof suppliedPath !== 'string') {
      return {
        action: 'deny',
        code: 'TOOL_INVALID_INPUT',
        message: 'Read denied: file_path is required',
      }
    }
    if (suppliedPath !== undefined && typeof suppliedPath !== 'string') {
      return {
        action: 'deny',
        code: 'TOOL_INVALID_INPUT',
        message: `${toolName} denied: ${pathKey} must be a string`,
      }
    }
    const requestedPath = typeof suppliedPath === 'string' ? suppliedPath : workspacePath
    if (toolName === 'Grep') {
      if (typeof normalizedInput.pattern !== 'string' || !normalizedInput.pattern.trim()) {
        return {
          action: 'deny',
          code: 'TOOL_INVALID_INPUT',
          message: 'Grep denied: pattern is required',
        }
      }
    }
    const base = resolveReadablePath(workspacePath, requestedPath, allowedReadRoots, {
      mustExist: true,
    })
    if (!base.ok) {
      return denyForPathFailure(toolName, base)
    }

    if (toolName === 'Glob') {
      const pattern = normalizedInput.pattern
      if (typeof pattern !== 'string' || !pattern.trim()) {
        return {
          action: 'deny',
          code: 'TOOL_INVALID_INPUT',
          message: 'Glob denied: pattern is required',
        }
      }
      const patternValidation = validateGlobPattern(pattern)
      if (!patternValidation.ok) {
        return denyForPathFailure('Glob', patternValidation)
      }
      const firstMagic = pattern.search(/[*?[{(]/)
      const fixedPart = firstMagic < 0 ? pattern : pattern.slice(0, firstMagic)
      const staticPart = firstMagic < 0
        ? fixedPart
        : fixedPart.slice(0, fixedPart.lastIndexOf('/') + 1)
      const patternRoot = staticPart
        ? (isAbsolute(staticPart) ? staticPart : resolve(base.path, staticPart))
        : base.path
      const resolvedPatternRoot = resolveReadablePath(
        workspacePath,
        patternRoot,
        allowedReadRoots,
        { mustExist: true },
      )
      if (!resolvedPatternRoot.ok) {
        return denyForPathFailure('Glob', resolvedPatternRoot)
      }
    }
    return {
      action: 'allow',
      updatedInput: typeof normalizedInput[pathKey] === 'string'
        ? { ...normalizedInput, [pathKey]: base.path }
        : normalizedInput,
    }
  }

  if (toolName === 'Write' || toolName === 'Edit') {
    const requestedPath = typeof input.file_path === 'string' ? input.file_path : ''
    const resolved = resolveWorkspaceWritePath(workspacePath, requestedPath, {
      mustExist: toolName === 'Edit',
      hostOwnedProjectAssetPaths,
      allowedRoots: allowedWriteRoots?.(),
    })
    if (!resolved.ok) {
      return denyForPathFailure(toolName, resolved)
    }
    return { action: 'allow', updatedInput: { ...input, file_path: resolved.path } }
  }

  return { action: 'allow', updatedInput: input }
}

function createToolFailureHooks(args: {
  guard: ToolFailureGuard
  sessionId: string
  policy: ToolAccessPolicy
  onToolError: (
    toolUseId: string,
    code: ToolErrorCode,
    message: string,
    attempt: number | undefined,
  ) => void
  onToolLoopDetected: (message: string) => void
}): NonNullable<Options['hooks']> {
  const preToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return { continue: true }
    const rawInput = toolInput(input.tool_input)
    const access = evaluateToolAccess(input.tool_name, rawInput, args.policy)
    if (access.action === 'prompt') return { continue: true }
    const effectiveInput = access.action === 'allow' ? access.updatedInput : rawInput

    if (access.action === 'deny') {
      const denied = args.guard.recordFailure({
        toolName: input.tool_name,
        input: rawInput,
        toolUseId: input.tool_use_id,
        kind: 'permission',
        error: access.message,
      })
      args.onToolError(
        input.tool_use_id,
        access.code,
        access.message,
        decisionAttempt(denied),
      )
      if (denied.action === 'stop') {
        args.onToolLoopDetected(denied.reason)
        return { continue: false, stopReason: denied.reason }
      }
      return {
        continue: true,
        hookSpecificOutput: {
          hookEventName: 'PreToolUse' as const,
          permissionDecision: 'deny' as const,
          permissionDecisionReason: denied.action === 'guide'
            ? `${access.message}\n${denied.context}`
            : access.message,
        },
      }
    }

    const decision = args.guard.beforeUse(input.tool_name, effectiveInput, input.tool_use_id)
    if (decision.action === 'allow' || decision.action === 'guide') {
      if (access.action === 'allow') {
        return {
          continue: true,
          hookSpecificOutput: {
            hookEventName: 'PreToolUse' as const,
            permissionDecision: 'allow' as const,
            updatedInput: access.updatedInput,
          },
        }
      }
      return { continue: true }
    }

    args.onToolError(
      input.tool_use_id,
      'TOOL_RETRY_BLOCKED',
      decision.reason,
      decision.count,
    )
    if (decision.action === 'stop') {
      args.onToolLoopDetected(decision.reason)
      return { continue: false, stopReason: decision.reason }
    }
    return {
      continue: true,
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: decision.reason,
      },
    }
  }

  const postToolUseFailure: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PostToolUseFailure') return { continue: true }
    if (input.is_interrupt === true) return { continue: true }
    if (isToolControlStreamClosed(input.error)) return { continue: true }
    const alreadyObserved = args.guard.hasObservedToolUse(input.tool_use_id)
    const decision = args.guard.recordFailure({
      toolName: input.tool_name,
      input: toolInput(input.tool_input),
      toolUseId: input.tool_use_id,
      kind: 'execution',
      error: input.error,
    })
    if (!alreadyObserved) {
      args.onToolError(
        input.tool_use_id,
        'TOOL_EXECUTION_FAILED',
        input.error || `${input.tool_name} 执行失败`,
        decisionAttempt(decision),
      )
    }
    if (decision.action === 'stop') {
      args.onToolLoopDetected(decision.reason)
      return { continue: false, stopReason: decision.reason }
    }
    return {
      continue: true,
      ...(decision.action === 'guide'
        ? {
            hookSpecificOutput: {
              hookEventName: 'PostToolUseFailure' as const,
              additionalContext: decision.context,
            },
          }
        : {}),
    }
  }

  const postToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PostToolUse') return { continue: true }
    const inputValue = toolInput(input.tool_input)
    const responseError = toolResponseError(input.tool_response)
    if (!responseError) {
      args.guard.recordSuccess(input.tool_name, inputValue, input.tool_use_id)
      return { continue: true }
    }
    if (isToolControlStreamClosed(responseError)) return { continue: true }
    const alreadyObserved = args.guard.hasObservedToolUse(input.tool_use_id)
    const decision = args.guard.recordFailure({
      toolName: input.tool_name,
      input: inputValue,
      toolUseId: input.tool_use_id,
      kind: 'execution',
      error: responseError,
    })
    if (!alreadyObserved) {
      args.onToolError(
        input.tool_use_id,
        'TOOL_EXECUTION_FAILED',
        responseError,
        decisionAttempt(decision),
      )
    }
    if (decision.action === 'stop') {
      args.onToolLoopDetected(decision.reason)
      return { continue: false, stopReason: decision.reason }
    }
    return {
      continue: true,
      ...(decision.action === 'guide'
        ? {
            hookSpecificOutput: {
              hookEventName: 'PostToolUse' as const,
              additionalContext: decision.context,
            },
          }
        : {}),
    }
  }

  const permissionDenied: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PermissionDenied') return { continue: true }
    if (isAskUserInterruption(input.tool_name, input.reason)) return { continue: true }
    if (isToolControlStreamClosed(input.reason)) return { continue: true }
    const alreadyObserved = args.guard.hasObservedToolUse(input.tool_use_id)
    const decision = args.guard.recordFailure({
      toolName: input.tool_name,
      input: toolInput(input.tool_input),
      toolUseId: input.tool_use_id,
      kind: 'permission',
      error: input.reason,
    })
    if (!alreadyObserved) {
      args.onToolError(
        input.tool_use_id,
        'TOOL_PERMISSION_DENIED',
        input.reason || `${input.tool_name} 权限被拒绝`,
        decisionAttempt(decision),
      )
    }
    if (decision.action === 'stop') {
      args.onToolLoopDetected(decision.reason)
      return { continue: false, stopReason: decision.reason }
    }
    return { continue: true }
  }

  return {
    PreToolUse: [{ hooks: [preToolUse] }],
    PostToolUse: [{ hooks: [postToolUse] }],
    PostToolUseFailure: [{ hooks: [postToolUseFailure] }],
    PermissionDenied: [{ hooks: [permissionDenied] }],
  }
}
//
// PreToolUse 是所有工具的强制授权边界。canUseTool 只处理 SDK 权限流中
// 仍需交互的调用，尤其是 AskUserQuestion；不能依赖它限制自动批准工具。

/**
 * 权限审批闸门。
 *
 * - AskUserQuestion：等 UI 答案后 allow + updatedInput.answers
 * 路径、Host 所有文件和 Skill 策略与 PreToolUse 共用同一纯判断。
 */
export function createPermissionGate(args: {
  sessionId: string
  workspacePath: string
  allowedReadRoots: readonly string[]
  allowedToolNames?: ReadonlySet<string>
  hostOwnedProjectAssetPaths?: readonly string[]
  allowedWriteRoots?: () => readonly string[]
  onAskUserQuestion: (questions: AskUserQuestionItem[]) => Promise<string[]>
  onAskUserInterruption?: (interruption: AskUserInterruption) => void
  waitingForUser: { current: boolean }
  toolFailureGuard?: ToolFailureGuard
  onToolError?: (
    toolUseId: string,
    code: ToolErrorCode,
    message: string,
    attempt: number | undefined,
  ) => void
  onToolLoopDetected?: (message: string) => void
}): CanUseTool {
  const {
    sessionId,
    workspacePath,
    allowedReadRoots,
    allowedToolNames = new Set<string>(),
    hostOwnedProjectAssetPaths = [],
    allowedWriteRoots,
    onAskUserQuestion,
    onAskUserInterruption,
    waitingForUser,
    toolFailureGuard,
    onToolError,
    onToolLoopDetected,
  } = args
  return async (toolName, input, { toolUseID }) => {
    const deny = (message: string, code: ToolErrorCode = 'TOOL_PERMISSION_DENIED') => {
      const decision = toolFailureGuard?.recordFailure({
        toolName,
        input,
        toolUseId: toolUseID,
        kind: 'permission',
        error: message,
      }) ?? { action: 'allow' as const }
      const guardMessage = decision.action === 'guide'
        ? `${message}\n${decision.context}`
        : decision.action === 'deny' || decision.action === 'stop'
          ? `${message}\n${decision.reason}`
          : message
      onToolError?.(
        toolUseID,
        code,
        message,
        decisionAttempt(decision),
      )
      if (decision.action === 'stop') onToolLoopDetected?.(decision.reason)
      return {
        behavior: 'deny' as const,
        message: guardMessage,
        ...(decision.action === 'stop' ? { interrupt: true } : {}),
        toolUseID,
      }
    }
    if (toolName === 'AskUserQuestion') {
      if (!allowedToolNames.has(toolName)) {
        return deny(`${toolName} denied: tool is not available for this task kind`)
      }
      const parsedQuestions = AskUserQuestionItemsSchema.safeParse(input.questions)
      if (!parsedQuestions.success) {
        return deny(
          'AskUserQuestion denied: questions do not match the runtime schema',
          'TOOL_EXECUTION_FAILED',
        )
      }
      const questions = parsedQuestions.data
      waitingForUser.current = true
      try {
        const answers = await onAskUserQuestion(questions)
        const answerRecord: Record<string, string> = {}
        for (let i = 0; i < questions.length; i++) {
          const q = questions[i]
          const a = (answers[i] || '').trim()
          if (!q?.question || !a) {
            onAskUserInterruption?.({
              kind: 'cancelled',
              message: ASK_USER_CANCELLED_PERMISSION_MESSAGE,
              abortReason: 'user',
            })
            return {
              behavior: 'deny' as const,
              message: ASK_USER_CANCELLED_PERMISSION_MESSAGE,
              interrupt: true,
              toolUseID,
            }
          }
          answerRecord[q.question] = a
        }
        console.log(`[agent] AskUserQuestion answered via canUseTool (${questions.length} q)`)
        return {
          behavior: 'allow' as const,
          updatedInput: { questions, answers: answerRecord },
          toolUseID,
        }
      } catch (e) {
        const interruption = askUserInterruption(e)
        const message = interruption?.message || (e as Error)?.message || 'AskUserQuestion failed'
        if (interruption) onAskUserInterruption?.(interruption)
        console.warn(`[agent] AskUserQuestion denied:`, message)
        return {
          behavior: 'deny' as const,
          message,
          ...(interruption ? { interrupt: true } : {}),
          toolUseID,
        }
      } finally {
        waitingForUser.current = false
      }
    }

    const access = evaluateToolAccess(toolName, input, {
      workspacePath,
      allowedReadRoots,
      allowedToolNames,
      hostOwnedProjectAssetPaths,
      allowedWriteRoots,
    })
    if (access.action === 'deny') return deny(access.message, access.code)
    if (access.action === 'allow') {
      return { behavior: 'allow' as const, updatedInput: access.updatedInput, toolUseID }
    }

    return deny(`${toolName} denied: tool requires an unsupported permission flow`)
  }
}

// ============================================================================
// 主入口：runDesignAgent
// ============================================================================

type AgentRunResultBase = {
  summary?: string
  providerSessionId?: string
  providerContextIdentity?: string
}

export type AgentRunDoneResult =
  | (AgentRunResultBase & { status: 'succeeded' })
  | (AgentRunResultBase & { status: 'interrupted'; reason: AbortReason })
  | (AgentRunResultBase & { status: 'failed'; failure: AgentRunFailure })

export interface AgentRunOptions {
  sessionId: string
  taskKind: AgentTaskKind
  userMessage: string
  /** Per-turn neutral Canvas context. Kept out of the cacheable system prompt. */
  canvasContext?: string
  workspacePath: string
  designLibrary?: string
  /** 会话选用的设计 Skill；缺省为 claude-design */
  designSkillId?: string
  /** Provider conversation to resume; omit for a fresh provider session. */
  providerSessionId?: string
  /** Dynamic design context already present in the resumed Provider conversation. */
  providerContextIdentity?: string
  /** Assistant message id for this turn (SSE message.upsert / part.*) */
  assistantMessageId: string
  /** Transport bridge — emit SSE + AskUserQuestion */
  host: AgentHost
  /** Validated platform limits for this SDK query. */
  executionConfig: AgentExecutionConfig
  /** Optional local Collector configuration. External observability credentials stay in Server. */
  telemetry?: Omit<ClaudeTelemetryContext, 'sessionId' | 'taskKind'>
  /** Called as soon as a fresh provider session id is observed; persistence may be awaited. */
  onProviderSessionId: (providerSessionId: string) => void | Promise<void>
  /** Exactly one runtime terminal result after the SDK query has started. */
  onDone: (result: AgentRunDoneResult) => void
}

// ============================================================================
// 中断原因与运行句柄（参考 opencode RunCoordinator + SDK Query.interrupt）
// ============================================================================
//
// SDK 文档关键点：
//   - q.interrupt() 仅在流式输入模式下可用，用于干净中断当前 turn
//   - abortController 中止时 SDK 先关 stdin 并等待约 2 秒让 CLI 清理，再 abort signal
//   - 因此"中断"是异步的：调用后仍需 await for-await 循环真正结束
//
// opencode RunCoordinator 模式：
//   - interrupt: 停止活动执行并等待其清理（stopping=true + Fiber.interrupt + await done）
//   - settle: 完成时若 pendingWake && !stopping 则启动 successor
//
// 本系统每次 runDesignAgent = 一条用户消息对应的一次 query。
// steer 会中断当前 run，再用同一 providerSessionId 启动 successor query；禁止
// 在同一 query 内注入 follow-up，以免 SDK 权限控制通道在切换 turn 时失效。

export type AbortReason = 'user' | 'superseded' | 'error' | 'watchdog' | 'shutdown'

export interface AgentRunHandle {
  /** Force-close the SDK query, kill its CLI child process, and await all mutating MCP work. */
  terminate(reason?: AbortReason): Promise<void>
  /** 请求中断并等待 SDK 真正停止与资源清理完成 */
  interrupt(reason?: AbortReason): Promise<void>
  /** 当前运行状态 */
  readonly status: 'running' | 'stopping' | 'done'
  /** SDK query 真正结束后 resolve（供 interrupt 等待） */
  readonly settled: Promise<void>
}

/**
 * 启动设计 Agent — 严格按方案 §4.2 配置
 */
export function runDesignAgent(opts: AgentRunOptions): AgentRunHandle {
  const {
    sessionId,
    taskKind,
    userMessage,
    canvasContext,
    workspacePath,
    designLibrary,
    designSkillId,
    providerSessionId: resumeSessionId,
    providerContextIdentity: previousProviderContextIdentity,
    assistantMessageId,
    telemetry,
    host,
    executionConfig,
    onProviderSessionId,
    onDone,
  } = opts
  const sdkTelemetry = telemetry
    ? { ...telemetry, sessionId, taskKind }
    : undefined

  const designSkill = taskKind === 'design' ? prepareDesignSkillForRun(designSkillId) : undefined
  const selectedDesignLibrary = taskKind === 'design'
    ? resolveDesignLibrary(designLibrary)
    : undefined
  const designSkillContextRoot = designSkill
    ? prepareDesignSkillContextView(designSkill)
    : undefined

  const completionGate = new HostCompletionGate(taskKind, workspacePath)
  const systemPrompt = buildSystemPrompt(taskKind)
  const designTaskContext = designSkill
    ? buildDesignTaskContext(selectedDesignLibrary, designSkill, designSkillContextRoot)
    : undefined
  const sdkUserMessage = designTaskContext
    ? composeDesignTaskMessage(
        userMessage,
        designTaskContext,
        previousProviderContextIdentity,
        canvasContext,
      )
    : canvasContext
      ? `${canvasContext}\n\n<user_request>\n${userMessage}\n</user_request>`
      : userMessage
  const additionalDirectories = taskKind === 'design'
    ? [designSkillContextRoot!, ...buildAdditionalDirectories(selectedDesignLibrary, taskKind)]
    : []
  const allowedReadRoots = [workspacePath, ...additionalDirectories]

  const abortController = new AbortController()
  const mcpOperations = new McpOperationLatch()
  const waitingForUser = { current: false }
  const terminalLatch = new AgentTerminalLatch()
  const toolLoopFailure = { current: null as string | null }
  const toolFailureGuard = new ToolFailureGuard(executionConfig.toolFailureGuard)
  const reportedToolErrorIds = new Set<string>()
  let status: 'running' | 'stopping' | 'done' = 'running'
  let interruptReason: AbortReason | null = null
  let hostEventRejection: Extract<AgentHostEmitResult, { accepted: false }> | null = null
  let interruptForHostEventFailure: (() => void) | null = null
  let pendingTerminalResult: AgentRunDoneResult | undefined

  // The host owns durable runtime state. Once it rejects an event, continuing the
  // provider stream can only create an unpersistable transcript. Latch one terminal
  // failure, stop emitting, and interrupt after the SDK query has been constructed.
  const rejectHostEvent = (
    reason: 'event_budget_exceeded' | 'event_rejected',
    detail: string,
  ): Extract<AgentHostEmitResult, { accepted: false }> => {
    if (hostEventRejection) return hostEventRejection
    hostEventRejection = { accepted: false, reason, detail }
    terminalLatch.fail({
      kind: reason === 'event_budget_exceeded' ? 'max_budget' : 'agent_error',
      message: reason === 'event_budget_exceeded'
        ? '运行事件超过平台预算，本轮已停止'
        : '运行状态无法保存，本轮已停止',
      detail,
    })
    console.error(`[agent] host rejected an event for session ${sessionId}:`, detail)
    interruptForHostEventFailure?.()
    return hostEventRejection
  }

  const emitAgentEvent = (event: AgentEvent): ReturnType<AgentHost['emit']> => {
    if (hostEventRejection) return hostEventRejection
    try {
      const result = host.emit(event)
      if (!result.accepted) {
        rejectHostEvent(result.reason, result.detail ?? result.reason)
      }
      return result
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      return rejectHostEvent('event_rejected', failure.message)
    }
  }

  let cliStderrDiagnosticReported = false
  const claudeProcess = new ClaudeProcessTracker(
    (data) => {
      const message = data.trim()
      if (!message) return
      console.log(`[agent:stderr] ${message}`)
      if (cliStderrDiagnosticReported) return
      cliStderrDiagnosticReported = true
      emitAgentEvent({
        type: 'run.diagnostic',
        data: {
          source: 'cli',
          kind: 'stderr',
          severity: 'warning',
          occurredAt: Date.now(),
          message: message.slice(0, 16_000),
        },
      })
    },
    [
      { value: workspacePath, replacement: '<workspace>' },
      { value: PROJECT_CLAUDE_DIR, replacement: '<claude-config>' },
    ],
  )

  let cliExitDiagnosticReported = false
  const reportCliExit = (): void => {
    if (cliExitDiagnosticReported) return
    const diagnostic = claudeProcess.getExitDiagnostic()
    if (!diagnostic) return
    cliExitDiagnosticReported = true
    const summary = diagnostic.spawnError
      ? `Claude CLI spawn failed: ${diagnostic.spawnError}`
      : `Claude CLI exited with code ${diagnostic.code ?? 'null'}${diagnostic.signal ? ` signal ${diagnostic.signal}` : ''}`
    emitAgentEvent({
      type: 'run.diagnostic',
      data: {
        source: 'cli',
        kind: diagnostic.spawnError ? 'spawn_error' : 'exit',
        severity: diagnostic.spawnError || diagnostic.code !== 0 ? 'error' : 'info',
        occurredAt: Date.now(),
        message: `${summary}${diagnostic.stderr ? `\n${diagnostic.stderr}` : ''}`.slice(0, 16_000),
        ...(diagnostic.code === null ? {} : { exitCode: diagnostic.code }),
        ...(diagnostic.signal ? { signal: diagnostic.signal } : {}),
      },
    })
  }

  const progressTracker = new SdkRunProgressTracker({
    softStallTimeoutMs: executionConfig.softStallTimeoutMs,
    hardStallTimeoutMs: executionConfig.watchdogTimeoutMs,
    statusEventIntervalMs: executionConfig.statusEventIntervalMs,
    emit: (runStatus) => emitAgentEvent({ type: 'run.status', data: runStatus }),
    emitDiagnostic: (diagnostic) => emitAgentEvent({
      type: 'run.diagnostic',
      data: diagnostic,
    }),
  })
  progressTracker.start()

  const onToolLoopDetected = (message: string): void => {
    const failure: AgentRunFailure = {
      kind: 'tool_loop',
      message: '同一工具操作连续失败，本轮已停止',
      detail: message,
    }
    if (toolLoopFailure.current || !terminalLatch.fail(failure)) return
    toolLoopFailure.current = message
    console.error(`[agent] tool failure guard stopped the turn: ${message}`)
    emitAgentEvent({
      type: 'error',
      data: {
        scope: 'run',
        error: {
          v: 1,
          code: 'AGENT_TOOL_LOOP',
          message: failure.message,
        },
      },
    })
  }

  const onToolError: SdkOptionsArgs['onToolError'] = (toolUseId, code, message, attempt) => {
    if (reportedToolErrorIds.has(toolUseId)) return
    reportedToolErrorIds.add(toolUseId)
    emitAgentEvent({
      type: 'error',
      data: {
        scope: 'tool',
        toolUseId,
        error: toolError(code, sanitizePublicToolError(message), { attempt }),
      },
    })
  }

  const onAskUserQuestion = async (questions: AskUserQuestionItem[]) => {
    progressTracker.poll(true)
    try {
      return await host.waitForUserAnswers(questions)
    } finally {
      progressTracker.poll(false)
    }
  }

  const canvasWriteRoots = { current: [] as string[] }
  const publishableCanvasPaths = { current: new Set<string>() }
  const generatedFiles = snapshotHtmlFilesInWorkspace(workspacePath, executionConfig)
  const declareCanvasGenerationIntent: NonNullable<AgentHost['declareCanvasGenerationIntent']> =
    async (intent) => {
      const result = host.declareCanvasGenerationIntent
        ? await host.declareCanvasGenerationIntent(intent)
        : {
            status: 'rejected' as const,
            reason: 'Canvas generation is not bound to the active runtime.',
          }
      if (result.status === 'accepted') {
        publishableCanvasPaths.current = new Set(
          result.manifest.targets.map((target) => target.path),
        )
        canvasWriteRoots.current = result.manifest.targets.flatMap((target) => [
          resolve(workspacePath, target.path),
          resolve(workspacePath, target.projectId, 'assets'),
        ])
        recordHtmlFileBaselines(
          workspacePath,
          generatedFiles,
          result.manifest.targets.map((target) => target.path),
          executionConfig,
        )
      }
      return result
    }

  const onAskUserInterruption = (interruption: AskUserInterruption): void => {
    if (interruption.kind === 'timeout') {
      terminalLatch.fail({
        kind: 'question_timeout',
        message: '等待回答超时，本轮已停止',
      })
      return
    }
    interruptReason ??= interruption.abortReason
  }

  const sdkOptions: Options = buildSdkOptions({
    sessionId,
    workspacePath,
    systemPrompt,
    additionalDirectories,
    allowedReadRoots,
    designSkill,
    taskKind,
    onAskUserQuestion,
    onAskUserInterruption,
    waitingForUser,
    toolFailureGuard,
    onToolError,
    onToolLoopDetected,
    executionConfig,
    telemetry: sdkTelemetry,
    spawnClaudeCodeProcess: claudeProcess.spawnClaudeCodeProcess,
    mcpOperations,
    completionGate,
    declareCanvasGenerationIntent,
    allowedWriteRoots: () => canvasWriteRoots.current,
    resume: resumeSessionId,
  })

  console.log(`[agent] starting SDK query for session ${sessionId}`)
  const registeredHostTools = taskKind === 'skill_authoring'
    ? SKILL_AUTHORING_HOST_TOOL_NAMES
    : DESIGN_HOST_TOOL_NAMES
  console.log(
    `[agent] workspace: ${workspacePath}\n` +
    `[agent] designLibrary: ${designLibrary || 'none'}\n` +
    `[agent] designSkill: ${designSkill ? `${designSkill.id}${designSkill.versionLabel} (${designSkill.source})` : 'none (skill authoring)'}\n` +
    `[agent] resume: ${resumeSessionId || '(new)'}\n` +
    `[agent] design context: ${designTaskContext?.identity === previousProviderContextIdentity ? 'reused' : designTaskContext ? 'injected' : 'none'}\n` +
    `[agent] sub-agents: none (main-agent only)\n` +
    `[agent] host tools: ${registeredHostTools.join(', ')}\n` +
    `[agent] image tool: ${taskKind === 'design' ? IMAGE_TOOL_NAME : 'none'}\n` +
    `[agent] task kind: ${taskKind}\n` +
    `[agent] sandbox: ${sdkOptions.sandbox ? 'enabled' : 'disabled'}\n` +
    `[agent] model: ${(sdkOptions as any).model || 'sonnet'}, effort: ${(sdkOptions as any).effort || 'high'}`
  )

  const toolUseMap = new Map<string, string>()
  const toolPartIds = new Map<string, string>()
  const toolInputMap = new Map<string, Record<string, unknown>>()
  const streamParts: SdkMessageContext['streamParts'] = []
  const reasoningStartedAt = new Map<string, number>()
  const projectDeviceType = { current: readProjectDeviceType(workspacePath) }
  const providerSessionIdRef = { current: resumeSessionId ?? null as string | null }

  try {
    const promptQueue = createPromptQueue(sdkUserMessage)
    const q = query({
      prompt: promptQueue,
      options: { ...sdkOptions, abortController },
    })

    // 中断触发器（参考 opencode RunCoordinator：stopping=true + 触发中断 + 等待清理）
    const triggerInterrupt = (reason: AbortReason): void => {
      if (status !== 'running') return
      interruptReason ??= reason
      status = 'stopping'
      // 优先用 SDK 的 interrupt()（流式输入模式专用，干净中断当前 turn）
      // 兜底用 abortController（SDK 会先关 stdin 等 2 秒再 abort signal）
      q.interrupt().catch((e) => {
        console.warn(`[agent] q.interrupt() failed, falling back to abortController:`, (e as Error).message)
        promptQueue.interrupt()
        abortController.abort()
      })
      // 关键：在流式输入模式下，SDK 中断当前 turn 后仍会等待 prompt iterable 结束
      // 才关闭 for-await 流。如果不调用 done()，settled promise 永不 resolve。
      // handleResultMessage 也会调用 done()（幂等），但此处提前调用作为兜底，
      // 防止 result 消息未到达时（如 q.interrupt() 失败的场景）流不关闭。
      promptQueue.done()
    }
    interruptForHostEventFailure = () => triggerInterrupt('error')
    if (hostEventRejection) interruptForHostEventFailure()

    const streamResult = consumeMessageStream({
      q,
      sessionId,
      assistantMessageId,
      workspacePath,
      generatedFiles,
      toolUseMap,
      toolPartIds,
      toolInputMap,
      streamParts,
      reasoningStartedAt,
      reportedToolErrorIds,
      projectDeviceType,
      canvasScannerLimits: executionConfig,
      publishableCanvasPaths: () => publishableCanvasPaths.current,
      waitingForUser,
      host: {
        emit: emitAgentEvent,
        waitForUserAnswers: (questions, timeoutMs) => (
          host.waitForUserAnswers(questions, timeoutMs)
        ),
      },
      providerSessionIdRef,
      designTaskContextIdentity: designTaskContext?.identity,
      terminalLatch,
      completionGate,
      onProviderSessionId,
      abortController,
      promptQueue,
      getInterruptReason: () => interruptReason,
      onInterrupt: triggerInterrupt,
      getToolLoopFailure: () => toolLoopFailure.current,
      executionConfig,
      progressTracker,
    })

    // A terminal model result is not a releasable run. The session remains owned
    // until the SDK iterator, mutating MCP handlers, and Claude CLI have all exited.
    const deliverTerminalResult = (result: AgentRunDoneResult): void => {
      // Keep the result until the Host/Server callback returns. If persistence
      // throws, a later forced-cleanup retry can safely deliver the same
      // terminal decision without inventing a different outcome.
      pendingTerminalResult = result
      onDone(result)
      pendingTerminalResult = undefined
    }

    const settled = deliverRunResultAfterCleanup({
      result: streamResult,
      cleanup: async () => {
        claudeProcess.markRunSettled()
        await Promise.all([
          mcpOperations.drain(),
          claudeProcess.waitForExit(),
        ])
        reportCliExit()
      },
      forceCleanup: async () => {
        claudeProcess.markRunSettled()
        await Promise.all([
          mcpOperations.terminate(executionConfig.terminationTimeoutMs),
          claudeProcess.terminate(executionConfig.terminationTimeoutMs),
        ])
        reportCliExit()
      },
      cleanupTimeoutMs: executionConfig.cleanupGraceTimeoutMs,
      onCleanupFallback: (error) => {
        console.warn(`[agent] graceful cleanup timed out or failed; forcing cleanup: ${error.message}`)
      },
      onCleanupFailure: (error, result) => {
        pendingTerminalResult = result
        console.error(`[agent] forced cleanup failed for session ${sessionId}:`, error.message)
      },
      deliver: deliverTerminalResult,
      onDeliveryFailure: (error, result) => {
        // The SDK and its resource owners are already settled at this point.
        // Retry the same terminal decision once: turning a persistence outage
        // into a synthetic success/failure would change the meaning of the
        // completed run. AgentRuntimeState keeps the owner in finalizing until
        // this retry (or an explicit stop) commits the turn.
        console.error(`[agent] terminal result delivery failed for session ${sessionId}:`, error.message)
        try {
          deliverTerminalResult(result)
        } catch (retryError) {
          console.error(
            `[agent] terminal result retry failed for session ${sessionId}:`,
            retryError instanceof Error ? retryError.message : String(retryError),
          )
        }
      },
    })

    observeRunSettled(settled, () => {
      status = 'done'
    })

    const waitForCleanup = async (force: boolean): Promise<void> => {
      const processExit = force
        ? claudeProcess.terminate(executionConfig.terminationTimeoutMs)
        : claudeProcess.waitForExit()
      // A forced process timeout must release this await path as a failure;
      // otherwise an SDK iterator that never settles could hide a live child.
      const settledFence = force
        ? forcedCleanupFence(settled, processExit)
        : settled
      const results = await Promise.allSettled([
        settledFence,
        force
          ? mcpOperations.terminate(executionConfig.terminationTimeoutMs)
          : mcpOperations.drain(),
        processExit,
      ])
      const failures = results
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map((result) => result.reason)
      if (failures.length) throw new AggregateError(failures, 'Agent run cleanup failed')
      if (force && pendingTerminalResult) {
        deliverTerminalResult(pendingTerminalResult)
      }
    }

    const interrupt = async (reason: AbortReason = 'user'): Promise<void> => {
      if (status === 'running') {
        console.log(`[agent] interrupt requested (reason=${reason}) for session ${sessionId}`)
        triggerInterrupt(reason)
      }
      await waitForCleanup(false)
    }

    const terminate = async (reason: AbortReason = 'user'): Promise<void> => {
      if (status === 'running') {
        console.log(`[agent] terminate requested (reason=${reason}) for session ${sessionId}`)
        triggerInterrupt(reason)
      }
      promptQueue.interrupt()
      promptQueue.done()
      abortController.abort()
      await waitForCleanup(true)
    }

    return {
      terminate,
      interrupt,
      get status() { return status },
      settled,
    }
  } catch (err) {
    const e = err as Error
    console.error(`[agent] failed to start SDK query:`, e.message)
    throw e
  }
}

/** Observe a stream completion without creating an ignored rejected Promise. */
export function observeRunSettled(settled: Promise<void>, onSettled: () => void): void {
  void settled.then(onSettled, onSettled)
}

// ============================================================================
// SDK Options 构建
// ============================================================================

interface SdkOptionsArgs {
  sessionId: string
  workspacePath: string
  systemPrompt: string
  additionalDirectories: string[]
  allowedReadRoots: string[]
  designSkill?: ResolvedDesignSkill
  taskKind: AgentTaskKind
  onAskUserQuestion: (questions: AskUserQuestionItem[]) => Promise<string[]>
  onAskUserInterruption: (interruption: AskUserInterruption) => void
  waitingForUser: { current: boolean }
  toolFailureGuard: ToolFailureGuard
  onToolError: (
    toolUseId: string,
    code: ToolErrorCode,
    message: string,
    attempt: number | undefined,
  ) => void
  onToolLoopDetected: (message: string) => void
  executionConfig: AgentExecutionConfig
  telemetry?: ClaudeTelemetryContext
  spawnClaudeCodeProcess?: Options['spawnClaudeCodeProcess']
  mcpOperations?: McpOperationLatch
  completionGate: HostCompletionGate
  declareCanvasGenerationIntent: NonNullable<AgentHost['declareCanvasGenerationIntent']>
  allowedWriteRoots: () => readonly string[]
  resume?: string
}

const READ_ONLY_DISCOVERY_TOOLS = ['Read', 'Grep', 'Glob'] as const
const DESIGN_BUILTIN_TOOLS = [
  ...READ_ONLY_DISCOVERY_TOOLS,
  'Write',
  'Edit',
  'AskUserQuestion',
  'TaskCreate',
  'TaskUpdate',
  'TaskGet',
  'TaskList',
] as const
const SKILL_AUTHORING_BUILTIN_TOOLS = [
  ...READ_ONLY_DISCOVERY_TOOLS,
  'AskUserQuestion',
] as const
const DISALLOWED_BUILTIN_TOOLS = ['Bash', 'Skill'] as const
function toolsForTask(taskKind: AgentTaskKind): {
  builtins: string[]
  host: string[]
  exposed: Set<string>
} {
  const builtins = taskKind === 'skill_authoring'
    ? [...SKILL_AUTHORING_BUILTIN_TOOLS]
    : [...DESIGN_BUILTIN_TOOLS]
  const host = taskKind === 'skill_authoring'
    ? [...SKILL_AUTHORING_HOST_TOOL_NAMES]
    : [...DESIGN_HOST_TOOL_NAMES]
  const taskSpecific = taskKind === 'design' ? [IMAGE_TOOL_NAME] : []
  return {
    builtins,
    host,
    exposed: new Set([...builtins, ...host, ...taskSpecific]),
  }
}

export function buildSdkOptions(args: SdkOptionsArgs): Options {
  const runtime = loadAgentRuntimeConfig(args.executionConfig)
  const taskTools = toolsForTask(args.taskKind)
  const hostOwnedProjectAssetPaths = args.taskKind === 'design'
    ? [...new Set([
        ...(args.designSkill?.projectAssets.map((asset) => asset.path) ?? []),
        ...discoverHostOwnedProjectAssetPaths(args.workspacePath, listResolvedDesignSkills()),
      ])]
    : []

  const processEnvironment = buildClaudeProcessEnvironment(
    {
      ...process.env,
      ...runtime.sdkEnv,
    },
    args.telemetry,
  )

  return {
    // 工作目录
    cwd: args.workspacePath,
    ...(args.resume ? { resume: args.resume } : {}),
    systemPrompt: args.taskKind === 'skill_authoring'
      ? args.systemPrompt
      : {
      type: 'preset',
      preset: 'claude_code',
      append: args.systemPrompt,
      excludeDynamicSections: true,
    } as any,
    tools: taskTools.builtins,
    // Bare denies remove these tools from model context. `tools` and
    // `allowedTools` alone do not form a deny boundary in the SDK.
    disallowedTools: [...DISALLOWED_BUILTIN_TOOLS],
    mcpServers: {
      host: createHostToolsServer(args.workspacePath, {
        taskKind: args.taskKind,
        mcpOperations: args.mcpOperations,
        completionGate: args.completionGate,
        declareCanvasGenerationIntent: args.declareCanvasGenerationIntent,
      }),
      ...(args.taskKind === 'design'
        ? {
            [IMAGE_MCP_SERVER_ID]: createImageToolsServer({
              workspacePath: args.workspacePath,
              mcpOperations: args.mcpOperations,
              hostOwnedProjectAssetPaths,
              allowedWriteRoots: args.allowedWriteRoots,
            }),
          }
        : {}),
    },
    strictMcpConfig: true,
    permissionMode: 'default',
    hooks: createToolFailureHooks({
      guard: args.toolFailureGuard,
      sessionId: args.sessionId,
      policy: {
        workspacePath: args.workspacePath,
        allowedReadRoots: args.allowedReadRoots,
        allowedToolNames: taskTools.exposed,
        hostOwnedProjectAssetPaths,
        allowedWriteRoots: args.allowedWriteRoots,
      },
      onToolError: args.onToolError,
      onToolLoopDetected: args.onToolLoopDetected,
    }),
    canUseTool: createPermissionGate({
      sessionId: args.sessionId,
      workspacePath: args.workspacePath,
      allowedReadRoots: args.allowedReadRoots,
      allowedToolNames: taskTools.exposed,
      hostOwnedProjectAssetPaths,
      allowedWriteRoots: args.allowedWriteRoots,
      onAskUserQuestion: args.onAskUserQuestion,
      onAskUserInterruption: args.onAskUserInterruption,
      waitingForUser: args.waitingForUser,
      toolFailureGuard: args.toolFailureGuard,
      onToolError: args.onToolError,
      onToolLoopDetected: args.onToolLoopDetected,
    }),
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: false,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      filesystem: {
        allowWrite: [args.workspacePath],
      },
    } as any,
    model: runtime.model as any,
    effort: runtime.effort as any,
    thinking: runtime.thinking as any,
    maxTurns: args.executionConfig.maxTurns,
    agentProgressSummaries: true,
    includePartialMessages: true,
    settingSources: [] as any,
    settings: runtime.sdkSettings,
    additionalDirectories: args.additionalDirectories,
    ...(args.spawnClaudeCodeProcess ? { spawnClaudeCodeProcess: args.spawnClaudeCodeProcess } : {}),
    env: {
      ...processEnvironment,
      CLAUDE_CONFIG_DIR: PROJECT_CLAUDE_DIR,
    },
    stderr: (data: string) => {
      const trimmed = data.trim()
      if (trimmed) console.log(`[agent:stderr] ${trimmed}`)
    },
  }
}

// ============================================================================
// 消息流消费
// ============================================================================

interface ConsumeStreamArgs {
  q: AsyncIterable<SDKMessage> & { streamInput: (stream: AsyncIterable<any>) => Promise<void>; interrupt?: () => Promise<unknown> }
  sessionId: string
  assistantMessageId: string
  workspacePath: string
  generatedFiles: Map<string, string>
  toolUseMap: Map<string, string>
  toolPartIds: Map<string, string>
  toolInputMap: Map<string, Record<string, unknown>>
  streamParts: SdkMessageContext['streamParts']
  reasoningStartedAt: Map<string, number>
  reportedToolErrorIds: Set<string>
  projectDeviceType: { current: DesignDeviceType }
  canvasScannerLimits: import('./workspace-scanner.js').CanvasScannerLimits
  publishableCanvasPaths: () => ReadonlySet<string>
  waitingForUser: { current: boolean }
  host: AgentHost
  providerSessionIdRef: { current: string | null }
  designTaskContextIdentity?: string
  terminalLatch: AgentTerminalLatch
  completionGate: HostCompletionGate
  onProviderSessionId: (providerSessionId: string) => void | Promise<void>
  abortController: AbortController
  promptQueue: PromptQueue
  getInterruptReason: () => AbortReason | null
  onInterrupt: (reason: AbortReason) => void
  getToolLoopFailure: () => string | null
  executionConfig: AgentExecutionConfig
  progressTracker: SdkRunProgressTracker
}

/**
 * 消费 SDK 消息流。
 *
 * 返回 settled promise：在 for-await 循环真正结束 + 所有资源清理完成后 resolve。
 * 这让 interrupt() 能 await 真正的清理完成（参考 opencode RunCoordinator.interrupt
 * 等待 Fiber 清理的模式）。
 *
 * 清理路径统一在 finally 块：无论正常结束/中断/错误/看门狗，都执行相同清理。
 */
function consumeMessageStream(args: ConsumeStreamArgs): Promise<AgentRunDoneResult> {
  const {
    q, sessionId, assistantMessageId, workspacePath, generatedFiles, toolUseMap,
    toolPartIds, toolInputMap, streamParts, reasoningStartedAt, reportedToolErrorIds,
    projectDeviceType, canvasScannerLimits, publishableCanvasPaths,
    waitingForUser, host, providerSessionIdRef, terminalLatch, completionGate,
    onProviderSessionId,
    abortController, promptQueue, getInterruptReason, onInterrupt, getToolLoopFailure,
    executionConfig, progressTracker,
  } = args

  const onEvent = (e: AgentEvent) => host.emit(e)
  const streamAssistantUuid = { current: null as string | null }
  const loggedStreamKinds = new Set<string>()

  const recordRunFailure = (failure: AgentRunFailure): boolean => {
    if (!terminalLatch.fail(failure)) return false
    host.emit({
      type: 'error',
      data: {
        scope: 'run',
        error: {
          v: 1,
          code: failure.kind === 'tool_loop' ? 'AGENT_TOOL_LOOP' : 'AGENT_FAILED',
          message: failure.message,
        },
      },
    })
    return true
  }

  const onToolControlStreamClosed = (
    toolUseId: string,
    toolName: string,
    detail: string,
  ): void => {
    // A superseding steer or an explicit stop already owns the terminal state.
    if (getInterruptReason() !== null) return
    const failure: AgentRunFailure = {
      kind: 'control_stream',
      message: '工具授权连接已中断，本轮已停止',
      detail,
    }
    if (!recordRunFailure(failure)) return
    console.error(
      `[agent] SDK control stream closed during ${toolName} (${toolUseId}); stopping query`,
    )
    onInterrupt('error')
  }

  const scanTimer = setInterval(() => {
    const newCount = scanAndEmitPageGenerated(
      workspacePath,
      generatedFiles,
      onEvent,
      projectDeviceType.current,
      executionConfig,
      publishableCanvasPaths(),
    )
    if (newCount > 0) {
      console.log(`[agent:periodic-scan] found ${newCount} new HTML file(s)`)
    }
  }, executionConfig.canvasScanIntervalMs)

  const watchdogTimer = setInterval(() => {
    if (progressTracker.poll(waitingForUser.current).hardStalled) {
      const idleMs = Date.now() - progressTracker.lastProgressAt
      console.error(`[agent:watchdog] no progress for ${Math.round(idleMs / 1000)}s, aborting session ${sessionId}`)
      recordRunFailure({
        kind: 'watchdog',
        message: `长时间无进展，已自动停止`,
        detail: `${Math.round(idleMs / 1000)}s without SDK activity`,
      })
      args.onInterrupt('watchdog')
    }
  }, executionConfig.watchdogPollIntervalMs)

  const resultBase = (): AgentRunResultBase => ({
    ...(providerSessionIdRef.current ? { providerSessionId: providerSessionIdRef.current } : {}),
    ...(args.designTaskContextIdentity
      ? { providerContextIdentity: args.designTaskContextIdentity }
      : {}),
  })

  const donePayload = (): AgentRunDoneResult => {
    const reason = getInterruptReason()
    if (reason === 'user' || reason === 'superseded' || reason === 'shutdown') {
      return { ...resultBase(), status: 'interrupted', reason }
    }
    const terminal = terminalLatch.current
    if (terminal?.status === 'failed') {
      return {
        ...resultBase(),
        status: 'failed',
        failure: terminal.failure,
        summary: terminal.failure.message,
      }
    }
    if (terminal?.status === 'succeeded') {
      return { ...resultBase(), status: 'succeeded', summary: terminal.summary }
    }
    const failure: AgentRunFailure = {
      kind: 'provider_error',
      message: '模型连接结束但没有返回终态',
    }
    recordRunFailure(failure)
    return { ...resultBase(), status: 'failed', failure, summary: failure.message }
  }

  return (async () => {
    try {
      for await (const message of q) {
        progressTracker.observe(message)
        // 可观测：确认网关/SDK 是否把 stream_event（含 thinking_delta）交给迭代器
        if (message.type === 'stream_event') {
          const ev = (message as { event?: { type?: string; delta?: { type?: string } } }).event
          const key = ev?.delta?.type || ev?.type || 'stream_event'
          if (!loggedStreamKinds.has(key)) {
            loggedStreamKinds.add(key)
            console.log(`[agent:stream] saw ${key} session=${sessionId}`)
          }
        }
        await handleSDKMessage(message, {
          designSessionId: sessionId,
          assistantMessageId,
          onEvent,
          onProviderSessionId,
          generatedFiles,
          workspacePath,
          toolUseMap,
          toolPartIds,
          toolInputMap,
          streamParts,
          reasoningStartedAt,
          reportedToolErrorIds,
          streamAssistantUuid,
          promptQueue,
          projectDeviceType,
          canvasScannerLimits,
          publishableCanvasPaths,
          providerSessionId: providerSessionIdRef,
          terminalLatch,
          completionGate,
          getInterruptReason,
          getToolLoopFailure,
          onToolControlStreamClosed,
        })
      }
      console.log(`[agent] SDK query completed for session ${sessionId}`)
      console.log(`[agent] tracked canvas files: ${Array.from(generatedFiles.keys()).join(', ') || 'none'}`)
      const reason = getInterruptReason()
      if (reason === 'user' || reason === 'superseded' || reason === 'shutdown') {
        console.log(`[agent] SDK query stopped by ${reason} for session ${sessionId}`)
      }
      return donePayload()
    } catch (err) {
      const e = err as Error & { name?: string }
      const reason = getInterruptReason()

      if (getToolLoopFailure()) {
        console.log(`[agent] SDK query stopped by tool failure guard for session ${sessionId}`)
      } else if (reason !== null) {
        console.log(`[agent] SDK query stopped by ${reason} for session ${sessionId} (via exception)`)
      } else {
        console.error(`[agent] SDK query error for session ${sessionId}:`, e.message)
        recordRunFailure({
          kind: 'agent_error',
          message: 'Agent 执行失败',
          detail: e.message,
        })
      }
      return donePayload()
    } finally {
      clearInterval(watchdogTimer)
      clearInterval(scanTimer)
      promptQueue.done()
    }
  })()
}
