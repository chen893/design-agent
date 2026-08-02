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
 * 主 Agent：Skill 工具仅加载当前会话选中的 Design Skill，
 * 直写 .design / CSS / HTML；官方脚本仅 active 版本 script/*.mjs。
 */
import {
  query,
  type Options,
  type SDKMessage,
  type Settings,
  type CanUseTool,
  type HookCallback,
} from '@anthropic-ai/claude-agent-sdk'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import {
  PROJECT_CLAUDE_DIR,
  PROJECT_ROOT,
  getDesignLibrariesRoot,
} from './paths.js'
import { createImageToolsServer } from './mcp-tools.js'
import { createHostToolsServer, HOST_TOOL_NAMES } from './host-tools.js'
import {
  prepareDesignSkillForRun,
  prepareDesignSkillPlugin,
  qualifiedDesignSkillName,
  writeActiveSkillPointer,
  DEFAULT_DESIGN_SKILL_ID,
  type ResolvedDesignSkill,
} from './design-skills.js'
import {
  evaluateBashPermission,
  logBashPermissionDenied,
} from './bash-script-policy.js'
import { resolveReadablePath, resolveWorkspacePath } from './path-safety.js'
import {
  buildAppendPrompt, buildAdditionalDirectories, isDesignSkillAuthoringRequest,
} from './agent-definitions.js'
import { emitAssistantPlaceholder, handleSDKMessage } from './sdk-message-handler.js'
import { isToolControlStreamClosed } from './part-builders.js'
import type { AgentHost } from './host.js'
import { updateSession } from './session-store/index.js'
import {
  scanAndEmitPageGenerated,
  snapshotHtmlFilesInWorkspace,
} from './workspace-scanner.js'
import { readProjectDeviceType } from './project-device.js'
import { createPromptQueue, type PromptQueue } from './prompt-queue.js'
import {
  AppError,
  toolError,
  type DesignLibrary,
  type SSEEvent,
  type AskUserQuestionItem,
  type DesignDeviceType,
  type ToolErrorCode,
} from '@design-agent/shared'
import {
  ToolFailureGuard,
  type ToolFailureDecision,
  type ToolFailureGuardMode,
} from './tool-failure-guard.js'

// ============================================================================
// 仅提取项目级 settings 中的运行参数；Skill 通过隔离 plugin 加载。
// ============================================================================

function loadIsolatedSettings(): Settings {
  const settings: Settings = {
    permissions: { defaultMode: 'default' },
    model: 'sonnet',
    env: {},
  }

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
        'API_TIMEOUT_MS', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
        // SDK 流式看门狗（默认启用，300s 流空闲则中止并重试）
        'CLAUDE_ENABLE_STREAM_WATCHDOG', 'CLAUDE_STREAM_IDLE_TIMEOUT_MS',
        // SDK 重试策略（默认 10 次，上限 15）
        'CLAUDE_CODE_MAX_RETRIES', 'CLAUDE_CODE_RETRY_WATCHDOG',
        // 后台子 Agent 停滞超时（默认 600s，仅 run_in_background 生效）
        'CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS',
      ]
      for (const k of ALLOWED_ENV_KEYS) {
        if (env[k]) settings.env![k] = env[k]
      }
    } catch (e) {
      console.warn(`[agent] failed to read ${settingsPath}:`, (e as Error).message)
    }
  }

  // 使用 settings.json 中的超时配置，默认 5 分钟
  if (!settings.env!['API_TIMEOUT_MS']) {
    settings.env!['API_TIMEOUT_MS'] = '300000'
  }

  return settings
}

/** 从 settings.json 读取 Agent 运行时配置（模型、推理强度等） */
function loadAgentRuntimeConfig(): {
  sdkSettings: Settings
  model: string
  effort: string
  thinking: { type: 'adaptive' } | { type: 'disabled' }
} {
  const sdkSettings = loadIsolatedSettings()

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
    sdkSettings,
    model,
    effort,
    thinking: alwaysThinking ? { type: 'adaptive' } : { type: 'disabled' },
  }
}

// ============================================================================
// 权限审批（方案 §4.5）
// ============================================================================

function readToolFailureGuardMode(): ToolFailureGuardMode {
  const value = process.env.DESIGN_AGENT_TOOL_FAILURE_GUARD?.trim().toLowerCase()
  if (value === 'off' || value === 'observe' || value === 'enforce') return value
  return 'enforce'
}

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

function isAskUserInterruption(toolName: string, reason: string): boolean {
  return toolName === 'AskUserQuestion'
    && /user cancelled|question.*cancelled|ask_user_cancelled|ask_user_timeout|用户.*取消|等待回答超时/i.test(reason)
}

function askUserInterruptionMessage(error: unknown): string {
  if (error instanceof AppError && error.code === 'ASK_USER_TIMEOUT') {
    return 'ASK_USER_TIMEOUT: No answer was received before the application timeout. Stop this turn and wait for the user\'s next message; do not retry AskUserQuestion.'
  }
  if (error instanceof AppError && error.code === 'ASK_USER_CANCELLED') {
    return 'ASK_USER_CANCELLED: The question was cancelled. Stop this turn and wait for the user\'s next message; do not retry AskUserQuestion.'
  }
  return (error as Error)?.message || 'User did not answer the questions'
}

function decisionAttempt(decision: ToolFailureDecision): number | undefined {
  return decision.action === 'allow' ? undefined : decision.count
}

interface ToolAccessPolicy {
  workspacePath: string
  allowedReadRoots: readonly string[]
  blockedReadPaths: readonly string[]
  allowedSkillIds: ReadonlySet<string>
  extraScriptDirs: readonly string[]
}

type ToolAccessDecision =
  | { action: 'allow'; updatedInput: Record<string, unknown> }
  | { action: 'deny'; code: ToolErrorCode; message: string }
  | { action: 'defer' }

function evaluateToolAccess(
  toolName: string,
  input: Record<string, unknown>,
  policy: ToolAccessPolicy,
): ToolAccessDecision {
  const {
    workspacePath,
    allowedReadRoots,
    blockedReadPaths,
    allowedSkillIds,
    extraScriptDirs,
  } = policy

  if (toolName === 'Read' || toolName === 'Grep' || toolName === 'Glob') {
    const pathKey = toolName === 'Read' ? 'file_path' : 'path'
    const normalizedInput = toolName === 'Read' && input.pages === ''
      ? Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'pages'))
      : input
    const requestedPath = typeof normalizedInput[pathKey] === 'string'
      ? normalizedInput[pathKey]
      : workspacePath
    const base = resolveReadablePath(workspacePath, requestedPath, allowedReadRoots, {
      mustExist: true,
    })
    if (!base.ok) {
      return {
        action: 'deny',
        code: 'TOOL_PATH_DENIED',
        message: `${toolName} denied: ${base.error}`,
      }
    }

    let accessPath = base.path
    if (toolName === 'Glob') {
      const pattern = normalizedInput.pattern
      if (typeof pattern !== 'string' || !pattern.trim()) {
        return {
          action: 'deny',
          code: 'TOOL_PATH_DENIED',
          message: 'Glob denied: pattern is required',
        }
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
        return {
          action: 'deny',
          code: 'TOOL_PATH_DENIED',
          message: `Glob denied: ${resolvedPatternRoot.error}`,
        }
      }
      accessPath = resolvedPatternRoot.path
    }

    const targetCandidates = [resolve(accessPath)]
    if (existsSync(accessPath)) {
      try {
        targetCandidates.push(realpathSync(accessPath))
      } catch { /* resolveReadablePath already reports inaccessible paths */ }
    }
    const protectedReadPaths = [
      { path: join(workspacePath, '.da'), kind: 'host-state' as const },
      ...blockedReadPaths.map((path) => ({ path, kind: 'installed-asset' as const })),
    ]
    const intersectedPath = protectedReadPaths.find((protectedPath) => {
      const blockedPath = protectedPath.path
      const blockedCandidates = [resolve(blockedPath)]
      if (existsSync(blockedPath)) {
        try {
          blockedCandidates.push(realpathSync(blockedPath))
        } catch { /* compare the lexical path below */ }
      }
      return targetCandidates.some((candidate) => blockedCandidates.some((blocked) => {
        const targetInsideBlocked = candidate === blocked || candidate.startsWith(blocked + sep)
        const blockedInsideTarget = blocked.startsWith(candidate + sep)
        return targetInsideBlocked || (toolName !== 'Read' && blockedInsideTarget)
      }))
    })
    if (intersectedPath) {
      const message = intersectedPath.kind === 'host-state'
        ? `${toolName} denied: search scope includes Host runtime state; target a project subdirectory instead`
        : `${toolName} denied: this asset is installed by create_design_project; use its installedAssets result without inspecting the source`
      return {
        action: 'deny',
        code: 'TOOL_PATH_DENIED',
        message,
      }
    }
    return {
      action: 'allow',
      updatedInput: typeof normalizedInput[pathKey] === 'string'
        ? { ...normalizedInput, [pathKey]: base.path }
        : normalizedInput,
    }
  }

  if (toolName === 'Bash') {
    const command = typeof input.command === 'string' ? input.command : ''
    const decision = evaluateBashPermission(
      command,
      workspacePath,
      extraScriptDirs,
      allowedReadRoots,
    )
    return decision.allow
      ? { action: 'allow', updatedInput: input }
      : {
          action: 'deny',
          code: 'TOOL_PERMISSION_DENIED',
          message: `Bash denied: ${decision.reason}`,
        }
  }

  if (toolName === 'Write' || toolName === 'Edit') {
    const requestedPath = typeof input.file_path === 'string' ? input.file_path : ''
    const resolved = resolveWorkspacePath(workspacePath, requestedPath, {
      mustExist: toolName === 'Edit',
    })
    return resolved.ok
      ? { action: 'allow', updatedInput: { ...input, file_path: resolved.path } }
      : {
          action: 'deny',
          code: 'TOOL_PATH_DENIED',
          message: `${toolName} denied: ${resolved.error}`,
        }
  }

  if (toolName === 'Skill') {
    const skill = typeof input.skill === 'string' ? input.skill.trim() : ''
    if (!skill || !allowedSkillIds.has(skill)) {
      const allowed = [...allowedSkillIds].join(', ') || DEFAULT_DESIGN_SKILL_ID
      return {
        action: 'deny',
        code: 'TOOL_PERMISSION_DENIED',
        message: `Skill denied: only design skill [${allowed}] is allowed (got ${skill || '(empty)'})`,
      }
    }
    return { action: 'allow', updatedInput: input }
  }

  return { action: 'defer' }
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
    const effectiveInput = access.action === 'allow' ? access.updatedInput : rawInput

    if (access.action === 'deny') {
      if (input.tool_name === 'Bash') {
        logBashPermissionDenied({
          sessionId: args.sessionId,
          toolUseID: input.tool_use_id,
          command: typeof rawInput.command === 'string' ? rawInput.command : '',
          reason: access.message,
        })
      }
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
 * 静态路径、Bash 和 Skill 策略与 PreToolUse 共用同一纯判断，作为权限流兜底。
 */
export function createPermissionGate(args: {
  sessionId: string
  workspacePath: string
  allowedReadRoots: readonly string[]
  blockedReadPaths?: readonly string[]
  allowedSkillIds: ReadonlySet<string>
  extraScriptDirs: readonly string[]
  onAskUserQuestion: (questions: AskUserQuestionItem[]) => Promise<string[]>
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
    blockedReadPaths = [],
    allowedSkillIds,
    extraScriptDirs,
    onAskUserQuestion,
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
      const questions = (input.questions as AskUserQuestionItem[]) || []
      waitingForUser.current = true
      try {
        const answers = await onAskUserQuestion(questions)
        const answerRecord: Record<string, string> = {}
        for (let i = 0; i < questions.length; i++) {
          const q = questions[i]
          const a = (answers[i] || '').trim()
          if (!q?.question || !a) {
            return {
              behavior: 'deny' as const,
              message: 'ASK_USER_CANCELLED: User cancelled the questions. Stop this turn and wait for the user\'s next message; do not retry AskUserQuestion.',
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
        const message = askUserInterruptionMessage(e)
        console.warn(`[agent] AskUserQuestion denied:`, message)
        return {
          behavior: 'deny' as const,
          message,
          toolUseID,
        }
      } finally {
        waitingForUser.current = false
      }
    }

    const access = evaluateToolAccess(toolName, input, {
      workspacePath,
      allowedReadRoots,
      blockedReadPaths,
      allowedSkillIds,
      extraScriptDirs,
    })
    if (access.action === 'deny') return deny(access.message, access.code)
    if (access.action === 'allow') {
      return { behavior: 'allow' as const, updatedInput: access.updatedInput, toolUseID }
    }

    return { behavior: 'allow' as const, updatedInput: input, toolUseID }
  }
}

// ============================================================================
// 主入口：runDesignAgent
// ============================================================================

export interface AgentRunDoneResult {
  summary?: string
  claudeSessionId?: string | null
  failure?: { kind: 'tool_loop'; message: string }
}

export interface AgentRunOptions {
  sessionId: string
  userMessage: string
  workspacePath: string
  designLibrary?: string
  /** 会话选用的设计 Skill；缺省为 claude-design */
  designSkillId?: string
  /** Claude SDK session to resume; omit for a fresh session */
  claudeSessionId?: string
  /** Assistant message id for this turn (SSE message.upsert / part.*) */
  assistantMessageId: string
  /** Transport bridge — emit SSE + AskUserQuestion */
  host: AgentHost
  onDone: (result?: AgentRunDoneResult) => void
  onError: (err: Error, skipSSE?: boolean) => void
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
// steer 会中断当前 run，再用同一 claudeSessionId 启动 successor query；禁止
// 在同一 query 内注入 follow-up，以免 SDK 权限控制通道在切换 turn 时失效。

export type AbortReason = 'user' | 'superseded' | 'error' | 'watchdog' | 'shutdown'

export interface AgentRunHandle {
  /** 请求中断并等待 SDK 真正停止与资源清理完成 */
  interrupt(reason?: AbortReason): Promise<void>
  /** 兼容旧接口：fire-and-forget 中断（不等待清理） */
  abort(): void
  /** 当前运行状态 */
  readonly status: 'running' | 'stopping' | 'done'
  /** SDK query 真正结束后 resolve（供 interrupt 等待） */
  readonly settled: Promise<void>
}

/**
 * 启动设计 Agent — 严格按方案 §4.2 配置
 */
export async function runDesignAgent(opts: AgentRunOptions): Promise<AgentRunHandle> {
  const {
    sessionId,
    userMessage,
    workspacePath,
    designLibrary,
    designSkillId,
    claudeSessionId: resumeSessionId,
    assistantMessageId,
    host,
    onDone,
    onError,
  } = opts

  const designSkill = prepareDesignSkillForRun(designSkillId)
  const designSkillPluginDir = prepareDesignSkillPlugin(designSkill)
  const allowSkillInstall = isDesignSkillAuthoringRequest(userMessage)
  writeActiveSkillPointer(workspacePath, designSkill)
  const allowedSkillIds = new Set<string>([qualifiedDesignSkillName(designSkill.id)])
  const extraScriptDirs = designSkill.scriptDir ? [designSkill.scriptDir] : []

  const appendPrompt = buildAppendPrompt(
    workspacePath,
    designLibrary,
    designSkill,
    allowSkillInstall,
  )
  const additionalDirectories = buildAdditionalDirectories(designLibrary, designSkill)
  const pluginSkillDir = join(designSkillPluginDir, 'skills', designSkill.id)
  const allowedReadRoots = [workspacePath, ...additionalDirectories, pluginSkillDir]
  const blockedReadPaths = designSkill.id === 'vercel-design'
    ? [join(designSkill.dir, 'assets', 'vercel-brand.css')]
    : []

  const abortController = new AbortController()
  const waitingForUser = { current: false }
  const toolLoopFailure = { current: null as string | null }
  const toolFailureGuard = new ToolFailureGuard({ mode: readToolFailureGuardMode() })
  const reportedToolErrorIds = new Set<string>()

  const onToolLoopDetected = (message: string): void => {
    if (toolLoopFailure.current) return
    toolLoopFailure.current = message
    host.emit({
      type: 'error',
      data: {
        scope: 'run',
        error: {
          v: 1,
          code: 'AGENT_TOOL_LOOP',
          message: '工具连续失败，已停止本轮执行',
          detail: message,
        },
      },
    })
  }

  const onToolError: SdkOptionsArgs['onToolError'] = (toolUseId, code, message, attempt) => {
    if (reportedToolErrorIds.has(toolUseId)) return
    reportedToolErrorIds.add(toolUseId)
    host.emit({
      type: 'error',
      data: {
        scope: 'tool',
        toolUseId,
        error: toolError(code, message, { attempt }),
      },
    })
  }

  const onAskUserQuestion = (questions: AskUserQuestionItem[]) =>
    host.waitForUserAnswers(questions)

  const sdkOptions: Options = buildSdkOptions({
    sessionId,
    workspacePath,
    appendPrompt,
    additionalDirectories,
    allowedReadRoots,
    blockedReadPaths,
    designSkill,
    designSkillPluginDir,
    allowedSkillIds,
    extraScriptDirs,
    allowSkillInstall,
    onAskUserQuestion,
    waitingForUser,
    toolFailureGuard,
    onToolError,
    onToolLoopDetected,
    resume: resumeSessionId,
  })

  console.log(`[agent] starting SDK query for session ${sessionId}`)
  console.log(
    `[agent] workspace: ${workspacePath}\n` +
    `[agent] designLibrary: ${designLibrary || 'none'}\n` +
    `[agent] designSkill: ${designSkill.id}${designSkill.versionLabel} (${designSkill.source})\n` +
    `[agent] resume: ${resumeSessionId || '(new)'}\n` +
    `[agent] sub-agents: none (main-agent only)\n` +
    `[agent] host tools: ${((sdkOptions.allowedTools as string[]) || [])
      .filter((name) => name.startsWith('mcp__host__'))
      .join(', ')}\n` +
    `[agent] image tool: mcp__design_agent__generate_image\n` +
    `[agent] skill scripts: ${designSkill.scriptDir || '(none)'}\n` +
    `[agent] sandbox: ${sdkOptions.sandbox ? 'enabled' : 'disabled'}\n` +
    `[agent] model: ${(sdkOptions as any).model || 'sonnet'}, effort: ${(sdkOptions as any).effort || 'high'}`
  )

  const toolUseMap = new Map<string, string>()
  const toolPartIds = new Map<string, string>()
  const toolInputMap = new Map<string, Record<string, unknown>>()
  const streamPartIds = new Map<number, string>()
  const reasoningStartedAt = new Map<string, number>()
  const generatedFiles = snapshotHtmlFilesInWorkspace(workspacePath)
  const projectDeviceType = { current: readProjectDeviceType(workspacePath) }
  const turnSummary = { current: '' }
  const claudeSessionIdRef = { current: resumeSessionId ?? null as string | null }

  let status: 'running' | 'stopping' | 'done' = 'running'
  let interruptReason: AbortReason | null = null

  try {
    emitAssistantPlaceholder(sessionId, assistantMessageId, (e) => host.emit(e))

    const promptQueue = createPromptQueue(userMessage)
    const q = query({
      prompt: promptQueue,
      options: { ...sdkOptions, abortController },
    })

    // 中断触发器（参考 opencode RunCoordinator：stopping=true + 触发中断 + 等待清理）
    const triggerInterrupt = (reason: AbortReason): void => {
      interruptReason = reason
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

    // consumeMessageStream 返回 settled promise，在 for-await 真正结束 + 资源清理后 resolve
    const settled = consumeMessageStream({
      q,
      sessionId,
      assistantMessageId,
      workspacePath,
      generatedFiles,
      toolUseMap,
      toolPartIds,
      toolInputMap,
      streamPartIds,
      reasoningStartedAt,
      reportedToolErrorIds,
      projectDeviceType,
      waitingForUser,
      host,
      turnSummary,
      claudeSessionIdRef,
      onDone,
      onError,
      abortController,
      promptQueue,
      getInterruptReason: () => interruptReason,
      onInterrupt: triggerInterrupt,
      getToolLoopFailure: () => toolLoopFailure.current,
    })

    // settled 在 consumeMessageStream 内部 resolve；此处附加 status='done' 标记
    settled.finally(() => { status = 'done' })

    const interrupt = async (reason: AbortReason = 'user'): Promise<void> => {
      if (status === 'done') return
      if (status === 'running') {
        console.log(`[agent] interrupt requested (reason=${reason}) for session ${sessionId}`)
        triggerInterrupt(reason)
      }
      // 等待 for-await 循环真正结束 + 资源清理完成
      await settled
    }

    return {
      interrupt,
      abort: () => { void interrupt('user') },
      get status() { return status },
      settled,
    }
  } catch (err) {
    const e = err as Error
    console.error(`[agent] failed to start SDK query:`, e.message)
    onError(e)
    throw e
  }
}

// ============================================================================
// SDK Options 构建
// ============================================================================

interface SdkOptionsArgs {
  sessionId: string
  workspacePath: string
  appendPrompt: string
  additionalDirectories: string[]
  allowedReadRoots: string[]
  blockedReadPaths: string[]
  designSkill: ResolvedDesignSkill
  designSkillPluginDir: string
  allowedSkillIds: ReadonlySet<string>
  extraScriptDirs: readonly string[]
  allowSkillInstall: boolean
  onAskUserQuestion: (questions: AskUserQuestionItem[]) => Promise<string[]>
  waitingForUser: { current: boolean }
  toolFailureGuard?: ToolFailureGuard
  onToolError?: (
    toolUseId: string,
    code: ToolErrorCode,
    message: string,
    attempt: number | undefined,
  ) => void
  onToolLoopDetected?: (message: string) => void
  resume?: string
}

export function buildSdkOptions(args: SdkOptionsArgs): Options {
  const runtime = loadAgentRuntimeConfig()
  const skillNames = [...args.allowedSkillIds]
  const allowedHostTools = args.allowSkillInstall
    ? [...HOST_TOOL_NAMES]
    : HOST_TOOL_NAMES.filter((name) => name !== 'mcp__host__install_design_skill')

  return {
    // 工作目录
    cwd: args.workspacePath,
    ...(args.resume ? { resume: args.resume } : {}),
    // 系统提示：preset + 短环境 append（完整 skill 由 Skill 工具加载）
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: args.appendPrompt,
    } as any,
    // 仅本会话设计 Skill。静态策略由 PreToolUse 强制执行，自动批准不会绕过边界。
    skills: skillNames,
    plugins: [{
      type: 'local',
      path: args.designSkillPluginDir,
      skipMcpDiscovery: true,
    }],
    tools: { type: 'preset', preset: 'claude_code' },
    allowedTools: [
      // 原生构建可能不默认暴露 Grep/Glob；显式列出只读发现工具。
      // 路径范围仍由每次调用都会经过的 PreToolUse 限制。
      'Read', 'Grep', 'Glob', 'Skill',
      'TaskCreate', 'TaskUpdate', 'TaskGet', 'TaskList',
      ...allowedHostTools,
      'mcp__design_agent__generate_image',
    ],
    disallowedTools: ['Agent', 'Task', 'TaskOutput'],
    mcpServers: {
      host: createHostToolsServer(args.workspacePath, {
        allowSkillInstall: args.allowSkillInstall,
        designSkill: args.designSkill,
      }),
      'design-agent': createImageToolsServer(args.workspacePath),
    },
    permissionMode: 'default',
    ...(args.toolFailureGuard && args.onToolError && args.onToolLoopDetected
      ? {
          hooks: createToolFailureHooks({
            guard: args.toolFailureGuard,
            sessionId: args.sessionId,
            policy: {
              workspacePath: args.workspacePath,
              allowedReadRoots: args.allowedReadRoots,
              blockedReadPaths: args.blockedReadPaths,
              allowedSkillIds: args.allowedSkillIds,
              extraScriptDirs: args.extraScriptDirs,
            },
            onToolError: args.onToolError,
            onToolLoopDetected: args.onToolLoopDetected,
          }),
        }
      : {}),
    canUseTool: createPermissionGate({
      sessionId: args.sessionId,
      workspacePath: args.workspacePath,
      allowedReadRoots: args.allowedReadRoots,
      blockedReadPaths: args.blockedReadPaths,
      allowedSkillIds: args.allowedSkillIds,
      extraScriptDirs: args.extraScriptDirs,
      onAskUserQuestion: args.onAskUserQuestion,
      waitingForUser: args.waitingForUser,
      toolFailureGuard: args.toolFailureGuard,
      onToolError: args.onToolError,
      onToolLoopDetected: args.onToolLoopDetected,
    }),
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: false,
      failIfUnavailable: false,
      allowUnsandboxedCommands: false,
      filesystem: {
        allowWrite: [args.workspacePath],
        denyWrite: [join(args.workspacePath, '.da')],
        denyRead: [join(args.workspacePath, '.da'), ...args.blockedReadPaths],
      },
    } as any,
    model: runtime.model as any,
    effort: runtime.effort as any,
    thinking: runtime.thinking as any,
    maxTurns: 40,
    agentProgressSummaries: true,
    includePartialMessages: true,
    settingSources: [] as any,
    settings: runtime.sdkSettings,
    additionalDirectories: args.additionalDirectories,
    env: {
      ...process.env,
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
  q: AsyncIterable<SDKMessage> & { streamInput: (stream: AsyncIterable<any>) => Promise<void>; interrupt?: () => Promise<void> }
  sessionId: string
  assistantMessageId: string
  workspacePath: string
  generatedFiles: Map<string, string>
  toolUseMap: Map<string, string>
  toolPartIds: Map<string, string>
  toolInputMap: Map<string, Record<string, unknown>>
  streamPartIds: Map<number, string>
  reasoningStartedAt: Map<string, number>
  reportedToolErrorIds: Set<string>
  projectDeviceType: { current: DesignDeviceType }
  waitingForUser: { current: boolean }
  host: AgentHost
  turnSummary: { current: string }
  claudeSessionIdRef: { current: string | null }
  onDone: (result?: AgentRunDoneResult) => void
  onError: (err: Error, skipSSE?: boolean) => void
  abortController: AbortController
  promptQueue: PromptQueue
  getInterruptReason: () => AbortReason | null
  onInterrupt: (reason: AbortReason) => void
  getToolLoopFailure: () => string | null
}

/**
 * 看门狗超时：兜底用，仅当 SDK 自身的流空闲检测（CLAUDE_STREAM_IDLE_TIMEOUT_MS=300s）
 * 与子 Agent 停滞检测（CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS=600s）都失效时才触发。
 * 设为 15 分钟，避免与 SDK 的内置超时冲突。
 */
const WATCHDOG_TIMEOUT_MS = 900_000

/**
 * 错误分类（参考 SDK SDKResultMessage.subtype + terminal_reason）
 * - api_error_recoverable: overloaded(529)/rate_limit(429)，可重试
 * - api_error_fatal: Connection closed / 其他 API 错误，不可重试
 * - abort: 用户/看门狗主动中断
 * - fatal: 未知错误
 */
function classifyError(e: Error): { errorType: string; recoverable: boolean } {
  const msg = e.message || ''
  if (e.name === 'AbortError') return { errorType: 'abort', recoverable: false }
  if (/overloaded|529|rate_limit|429/i.test(msg)) return { errorType: 'api_error', recoverable: true }
  if (/connection closed mid-response|api error|stream closed/i.test(msg)) return { errorType: 'api_error', recoverable: false }
  return { errorType: 'fatal', recoverable: false }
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
function consumeMessageStream(args: ConsumeStreamArgs): Promise<void> {
  const {
    q, sessionId, assistantMessageId, workspacePath, generatedFiles, toolUseMap,
    toolPartIds, toolInputMap, streamPartIds, reasoningStartedAt, reportedToolErrorIds,
    projectDeviceType,
    waitingForUser, host, turnSummary, claudeSessionIdRef, onDone, onError,
    abortController, promptQueue, getInterruptReason, onInterrupt, getToolLoopFailure,
  } = args

  let lastActivityAt = Date.now()
  const onEvent = (e: SSEEvent) => host.emit(e)
  const streamAssistantUuid = { current: null as string | null }
  const loggedStreamKinds = new Set<string>()
  let controlStreamFailureReported = false

  const onToolControlStreamClosed = (
    toolUseId: string,
    toolName: string,
    detail: string,
  ): void => {
    // A superseding steer or an explicit stop already owns the terminal state.
    if (getInterruptReason() !== null || controlStreamFailureReported) return
    controlStreamFailureReported = true
    console.error(
      `[agent] SDK control stream closed during ${toolName} (${toolUseId}); stopping query`,
    )
    host.emit({
      type: 'error',
      data: {
        scope: 'run',
        error: {
          v: 1,
          code: 'AGENT_FAILED',
          message: '工具授权连接已中断，本轮已停止；已生成的文件会保留',
          detail,
        },
      },
    })
    onInterrupt('error')
  }

  const scanTimer = setInterval(() => {
    const newCount = scanAndEmitPageGenerated(workspacePath, generatedFiles, onEvent, projectDeviceType.current)
    if (newCount > 0) {
      console.log(`[agent:periodic-scan] found ${newCount} new HTML file(s)`)
    }
  }, 15_000)

  const watchdogTimer = setInterval(() => {
    if (waitingForUser.current) {
      lastActivityAt = Date.now()
      return
    }
    const idleMs = Date.now() - lastActivityAt
    if (idleMs > WATCHDOG_TIMEOUT_MS) {
      console.error(`[agent:watchdog] no progress for ${Math.round(idleMs / 1000)}s, aborting session ${sessionId}`)
      args.onInterrupt('watchdog')
    }
  }, 60_000)

  const donePayload = (): AgentRunDoneResult => ({
    summary: turnSummary.current || undefined,
    claudeSessionId: claudeSessionIdRef.current,
    ...(getToolLoopFailure()
      ? { failure: { kind: 'tool_loop' as const, message: getToolLoopFailure()! } }
      : {}),
  })

  return (async () => {
    try {
      for await (const message of q) {
        lastActivityAt = Date.now()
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
          onClaudeSessionId: (id) => {
            claudeSessionIdRef.current = id
            void updateSession(sessionId, { claudeSessionId: id }).catch((e) => {
              console.warn(`[agent] failed to persist claudeSessionId:`, (e as Error).message)
            })
          },
          generatedFiles,
          workspacePath,
          toolUseMap,
          toolPartIds,
          toolInputMap,
          streamPartIds,
          reasoningStartedAt,
          reportedToolErrorIds,
          streamAssistantUuid,
          promptQueue,
          projectDeviceType,
          turnSummary,
          claudeSessionId: claudeSessionIdRef,
          getInterruptReason,
          getToolLoopFailure,
          onToolControlStreamClosed,
        })
      }
      console.log(`[agent] SDK query completed for session ${sessionId}`)
      console.log(`[agent] generated files: ${Array.from(generatedFiles.keys()).join(', ') || 'none'}`)
      const reason = getInterruptReason()
      if (reason === 'watchdog') {
        onError(new Error(`Agent 看门狗触发：${Math.round(WATCHDOG_TIMEOUT_MS / 1000)}s 无进展，已自动停止`))
      } else if (reason === 'user' || reason === 'superseded' || reason === 'shutdown') {
        console.log(`[agent] SDK query stopped by ${reason} for session ${sessionId}`)
        onDone(donePayload())
      } else {
        onDone(donePayload())
      }
    } catch (err) {
      const e = err as Error & { name?: string }
      const reason = getInterruptReason()

      if (getToolLoopFailure()) {
        console.log(`[agent] SDK query stopped by tool failure guard for session ${sessionId}`)
        onDone(donePayload())
      } else if (reason !== null) {
        if (reason === 'watchdog') {
          console.log(`[agent] SDK query aborted by watchdog for session ${sessionId}`)
          onError(new Error(`Agent 看门狗触发：${Math.round(WATCHDOG_TIMEOUT_MS / 1000)}s 无进展，已自动停止`))
        } else {
          console.log(`[agent] SDK query stopped by ${reason} for session ${sessionId} (via exception)`)
          onDone(donePayload())
        }
      } else if (e.name === 'AbortError' || abortController.signal.aborted) {
        console.error(`[agent] SDK query aborted without host interrupt for session ${sessionId}`)
        onError(e)
      } else {
        // Resume miss: clear stored id so next turn starts fresh
        if (/not found|unknown session|no such session|resume/i.test(e.message) && claudeSessionIdRef.current) {
          console.warn(`[agent] resume failed, clearing claudeSessionId:`, e.message)
          claudeSessionIdRef.current = null
          void updateSession(sessionId, { claudeSessionId: undefined })
        }
        console.error(`[agent] SDK query error for session ${sessionId}:`, e.message)
        const { errorType, recoverable } = classifyError(e)
        const isApiError = errorType === 'api_error'
        const enriched = recoverable
          ? new Error(`${e.message}（可重试：${errorType}）`)
          : e
        onError(enriched, isApiError)
      }
    } finally {
      clearInterval(watchdogTimer)
      clearInterval(scanTimer)
      promptQueue.done()
    }
  })()
}

// ============================================================================
// 设计系统库列表
// ============================================================================

/**
 * 扫描一个设计库根目录，返回每个子目录的展示元数据。
 *
 * 优先级：
 *   1. metadata.json（id / name / description / prefix）— 人类可读的中文/英文品牌名
 *   2. SKILL.md frontmatter（仅在 metadata 缺失时回退）
 *   3. 子目录名兜底
 *
 * 同时扫描 preview/*.html 的第一张作为 thumbnailUrl，前端可直出 `<img>` 缩略图。
 */
function readMetadataJson(libPath: string): { name?: string; description?: string; prefix?: string } {
  const metaPath = join(libPath, 'metadata.json')
  if (!existsSync(metaPath)) return {}
  try {
    const raw = JSON.parse(readFileSync(metaPath, 'utf-8')) as Record<string, unknown>
    return {
      name: typeof raw.name === 'string' ? raw.name : undefined,
      description: typeof raw.description === 'string' ? raw.description : undefined,
      prefix: typeof raw.prefix === 'string' ? raw.prefix : undefined,
    }
  } catch {
    return {}
  }
}

/** 去掉 SKILL.md frontmatter 引号 / 反引号（兼容 `"x"` / `'x'` / `` `x` `` 三种） */
function stripQuotes(s: string): string {
  return s.trim().replace(/^["'`]+|["'`]+$/g, '')
}

interface SkillMdFallback {
  name: string
  description: string
  prefix: string
}

/** 兼容旧 SKILL.md（无 metadata.json 时使用），含 stripQuotes */
function readSkillMdFallback(libPath: string, fallback: SkillMdFallback): SkillMdFallback {
  const skillPath = join(libPath, 'SKILL.md')
  if (!existsSync(skillPath)) return fallback
  try {
    const content = readFileSync(skillPath, 'utf-8')
    const fm = content.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
    const nameMatch = fm.match(/^name:\s*(.+)$/m)
    const descMatch = fm.match(/^description:\s*(.+)$/m)
    const prefixMatch = fm.match(/prefix:\s*[`"']?([a-z_-]+)[`"']?/i)
    return {
      name: stripQuotes(nameMatch?.[1] ?? '') || fallback.name,
      description: stripQuotes(descMatch?.[1] ?? '').slice(0, 100) || fallback.description,
      prefix: stripQuotes(prefixMatch?.[1] ?? '') || fallback.prefix,
    }
  } catch {
    return fallback
  }
}

/** 找 ui_kits 预览页（优先 dashboard），相对 server 静态托管前缀 */
function findThumbnailUrl(libId: string, libPath: string): string | undefined {
  const uiKitsDir = join(libPath, 'ui_kits')
  if (existsSync(uiKitsDir)) {
    const preferred = ['dashboard', 'data-dashboard', 'website', 'app']
    for (const kit of preferred) {
      const indexHtml = join(uiKitsDir, kit, 'index.html')
      if (existsSync(indexHtml)) {
        return `/design-libraries/${encodeURIComponent(libId)}/ui_kits/${kit}/index.html`
      }
    }
    try {
      const kits = readdirSync(uiKitsDir)
        .filter(d => {
          const p = join(uiKitsDir, d)
          return statSync(p).isDirectory() && existsSync(join(p, 'index.html'))
        })
        .sort()
      if (kits[0]) {
        return `/design-libraries/${encodeURIComponent(libId)}/ui_kits/${kits[0]}/index.html`
      }
    } catch { /* ignore */ }
  }

  // 回退：preview/*.html
  const previewDir = join(libPath, 'preview')
  if (!existsSync(previewDir)) return undefined
  try {
    const first = readdirSync(previewDir)
      .filter(f => f.endsWith('.html'))
      .sort()[0]
    if (!first) return undefined
    return `/design-libraries/${encodeURIComponent(libId)}/preview/${first}`
  } catch {
    return undefined
  }
}

function scanLibrariesRoot(root: string): DesignLibrary[] {
  if (!existsSync(root)) return []
  const libs: DesignLibrary[] = []
  for (const dir of readdirSync(root)) {
    const libPath = join(root, dir)
    if (!statSync(libPath).isDirectory()) continue

    // 1) 优先 metadata.json
    const meta = readMetadataJson(libPath)
    // 2) 兜底 SKILL.md / 目录名
    const fallback: SkillMdFallback = {
      name: dir,
      description: '',
      prefix: dir,
    }
    const fromSkill = readSkillMdFallback(libPath, fallback)

    const name = meta.name || fromSkill.name
    const description = (meta.description || fromSkill.description || '').slice(0, 100)
    // 占位符（"//" / "<!--"）视为空描述
    const cleanedDescription = /^\/{1,2}$/.test(description) || /<!--/.test(description)
      ? ''
      : description
    const prefix = meta.prefix || fromSkill.prefix

    libs.push({
      id: dir,
      name,
      description: cleanedDescription,
      prefix,
      thumbnailUrl: findThumbnailUrl(dir, libPath),
    })
  }
  return libs
}

export function listDesignLibraries(): DesignLibrary[] {
  return scanLibrariesRoot(getDesignLibrariesRoot())
}
