import type {
  CanUseTool,
  HookCallback,
  Options,
} from '@anthropic-ai/claude-agent-sdk'
import {
  AppError,
  AskUserQuestionItemsSchema,
  type AskUserQuestionItem,
  type ToolErrorCode,
} from '@design-agent/shared'
import { isToolControlStreamClosed } from './part-builders.js'
import {
  ToolFailureGuard,
  type ToolFailureDecision,
} from './tool-failure-guard.js'
import {
  evaluateToolAccess,
  type ToolAccessPolicy,
} from './tool-access-policy.js'

const ASK_USER_TIMEOUT_PERMISSION_MESSAGE =
  'ASK_USER_TIMEOUT: the host closed the unanswered question.'
const ASK_USER_CANCELLED_PERMISSION_MESSAGE =
  'ASK_USER_CANCELLED: the host cancelled the pending question.'

export type AskUserInterruption =
  | { kind: 'timeout'; message: string }
  | {
      kind: 'cancelled'
      message: string
      abortReason: 'user' | 'superseded' | 'shutdown'
    }

export function createToolFailureHooks(args: {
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

export function createPermissionGate(args: {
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
          const question = questions[i]
          const answer = (answers[i] || '').trim()
          if (!question?.question || !answer) {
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
          answerRecord[question.question] = answer
        }
        console.log(`[agent] AskUserQuestion answered via canUseTool (${questions.length} q)`)
        return {
          behavior: 'allow' as const,
          updatedInput: { questions, answers: answerRecord },
          toolUseID,
        }
      } catch (error) {
        const interruption = askUserInterruption(error)
        const message = interruption?.message
          || (error as Error)?.message
          || 'AskUserQuestion failed'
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
        .map((item) => item && typeof item === 'object'
          ? (item as Record<string, unknown>).text
          : undefined)
        .find((item): item is string => typeof item === 'string' && item.trim().length > 0)
      if (text) return text.slice(0, 1_000)
    }
    return 'MCP tool returned isError=true'
  }
  return undefined
}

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
