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
} from '@anthropic-ai/claude-agent-sdk'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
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
  writeActiveSkillPointer,
  DEFAULT_DESIGN_SKILL_ID,
  type ResolvedDesignSkill,
} from './design-skills.js'
import {
  evaluateBashPermission,
  logBashPermissionDenied,
} from './bash-script-policy.js'
import { resolveWorkspacePath } from './path-safety.js'
import {
  buildAppendPrompt, buildAdditionalDirectories,
} from './agent-definitions.js'
import { emitAssistantPlaceholder, handleSDKMessage } from './sdk-message-handler.js'
import type { AgentHost } from './host.js'
import { updateSession } from './session-store/index.js'
import { scanAndEmitPageGenerated } from './workspace-scanner.js'
import { readProjectDeviceType } from './project-device.js'
import { createPromptQueue, type PromptQueue } from './prompt-queue.js'
import type { DesignLibrary, SSEEvent, AskUserQuestionItem, DesignDeviceType } from '@design-agent/shared'

// ============================================================================
// 项目级 .claude 配置：SDK 从 REPO_ROOT/.claude 读取 settings 和 skills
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
//
// 注意：当 allowedTools 列出 bare 工具名时，SDK 会自动审批整个工具调用，
// canUseTool 回调不会被调用（参见 SDK 警告 CLAUDE_SDK_CAN_USE_TOOL_SHADOWED）。
// 因此 Bash / AskUserQuestion / 裸 Skill 故意不列入 allowedTools：
// - Bash：在 canUseTool 里做官方脚本白名单
// - AskUserQuestion：必须走 UI 答案注入
// - Skill：由 options.skills 注入当前 Design Skill；未列出的落到 canUseTool 拒绝

/**
 * 权限审批闸门。
 *
 * - AskUserQuestion：等 UI 答案后 allow + updatedInput.answers
 * - Bash：node 官方脚本白名单；拒绝时打 `[agent:permission] DENY Bash` 日志
 * - Skill：仅允许本会话选定的设计 Skill（兜底；正常路径由 skills 选项作用域批准）
 * - 其它落到 prompt 的工具：透传 allow
 */
function createPermissionGate(args: {
  sessionId: string
  workspacePath: string
  allowedSkillIds: ReadonlySet<string>
  extraScriptDirs: readonly string[]
  onAskUserQuestion: (questions: AskUserQuestionItem[]) => Promise<string[]>
  waitingForUser: { current: boolean }
}): CanUseTool {
  const { sessionId, workspacePath, allowedSkillIds, extraScriptDirs, onAskUserQuestion, waitingForUser } = args
  return async (toolName, input, { toolUseID }) => {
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
              message: 'User cancelled the questions',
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
        console.warn(`[agent] AskUserQuestion denied:`, (e as Error).message)
        return {
          behavior: 'deny' as const,
          message: (e as Error).message || 'User did not answer the questions',
          toolUseID,
        }
      } finally {
        waitingForUser.current = false
      }
    }

    if (toolName === 'Bash') {
      const command = typeof input.command === 'string' ? input.command : ''
      const decision = evaluateBashPermission(command, workspacePath, extraScriptDirs)
      if (!decision.allow) {
        logBashPermissionDenied({
          sessionId,
          toolUseID,
          command,
          reason: decision.reason,
        })
        return {
          behavior: 'deny' as const,
          message: `Bash denied: ${decision.reason}`,
          toolUseID,
        }
      }
      return { behavior: 'allow' as const, updatedInput: input, toolUseID }
    }

    if (toolName === 'Write' || toolName === 'Edit') {
      const requestedPath = typeof input.file_path === 'string' ? input.file_path : ''
      const resolved = resolveWorkspacePath(workspacePath, requestedPath, {
        mustExist: toolName === 'Edit',
      })
      if (!resolved.ok) {
        return {
          behavior: 'deny' as const,
          message: `${toolName} denied: ${resolved.error}`,
          toolUseID,
        }
      }
      return {
        behavior: 'allow' as const,
        updatedInput: { ...input, file_path: resolved.path },
        toolUseID,
      }
    }

    // Skill 白名单兜底：skills 选项负责 listing + Skill(name) 自动批准；
    // 未批准的 Skill 调用落到此处时一律拒绝（含辅助市场 skill、plugin skills）。
    if (toolName === 'Skill') {
      const skill = typeof input.skill === 'string' ? input.skill.trim() : ''
      if (!skill || !allowedSkillIds.has(skill)) {
        const allowed = [...allowedSkillIds].join(', ') || DEFAULT_DESIGN_SKILL_ID
        console.warn(`[agent] Skill denied: only [${allowed}] allowed (got ${skill || '(empty)'})`)
        return {
          behavior: 'deny' as const,
          message: `Skill denied: only design skill [${allowed}] is allowed (got ${skill || '(empty)'})`,
          toolUseID,
        }
      }
      return { behavior: 'allow' as const, updatedInput: input, toolUseID }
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
// 本系统每次 runDesignAgent = 一次 query；可通过 PromptQueue.enqueue(steer)
// 在同一 query 内注入后续 user turn（priority: now），不再是严格单 turn。
// "完整对话结束" = for-await 循环结束 + 所有资源清理完成。

export type AbortReason = 'user' | 'error' | 'watchdog' | 'shutdown'

export interface AgentRunHandle {
  /** 请求中断并等待 SDK 真正停止与资源清理完成 */
  interrupt(reason?: AbortReason): Promise<void>
  /**
   * 向正在运行的会话注入一条消息（steer）。
   * 队列已关闭时返回 false —— 调用方必须对用户报错，禁止假装成功。
   */
  enqueue(message: unknown): boolean
  /** 兼容旧接口：fire-and-forget 中断（不等待清理） */
  abort(): void
  /** 兼容旧接口：通过 enqueue 注入而非 streamInput（避免关闭 stdin） */
  streamInput(msg: any): Promise<void>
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
  writeActiveSkillPointer(workspacePath, designSkill)
  const allowedSkillIds = new Set<string>([designSkill.id])
  const extraScriptDirs = designSkill.scriptDir ? [designSkill.scriptDir] : []

  const appendPrompt = buildAppendPrompt(workspacePath, designLibrary, designSkill)
  const additionalDirectories = buildAdditionalDirectories(designLibrary, designSkill)

  const abortController = new AbortController()
  const waitingForUser = { current: false }

  const onAskUserQuestion = (questions: AskUserQuestionItem[]) =>
    host.waitForUserAnswers(questions)

  const sdkOptions: Options = buildSdkOptions({
    sessionId,
    workspacePath,
    appendPrompt,
    additionalDirectories,
    designSkill,
    allowedSkillIds,
    extraScriptDirs,
    onAskUserQuestion,
    waitingForUser,
    resume: resumeSessionId,
  })

  console.log(`[agent] starting SDK query for session ${sessionId}`)
  console.log(
    `[agent] workspace: ${workspacePath}\n` +
    `[agent] designLibrary: ${designLibrary || 'none'}\n` +
    `[agent] designSkill: ${designSkill.id}${designSkill.versionLabel} (${designSkill.source})\n` +
    `[agent] resume: ${resumeSessionId || '(new)'}\n` +
    `[agent] sub-agents: none (main-agent only)\n` +
    `[agent] host tools: ${HOST_TOOL_NAMES.join(', ')}\n` +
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
  const generatedFiles = new Map<string, string>()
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
      enqueue: (message: unknown) => promptQueue.enqueue(message as Parameters<typeof promptQueue.enqueue>[0]),
      abort: () => { void interrupt('user') },
      streamInput: async (msg: any) => {
        // 保留兼容：通过 enqueue 注入而非 streamInput（避免关闭 stdin）
        if (!promptQueue.enqueue(msg)) {
          throw new Error('PromptQueue is closed; streamInput message was not accepted')
        }
      },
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
  designSkill: ResolvedDesignSkill
  allowedSkillIds: ReadonlySet<string>
  extraScriptDirs: readonly string[]
  onAskUserQuestion: (questions: AskUserQuestionItem[]) => Promise<string[]>
  waitingForUser: { current: boolean }
  resume?: string
}

function buildSdkOptions(args: SdkOptionsArgs): Options {
  const runtime = loadAgentRuntimeConfig()
  const skillNames = [...args.allowedSkillIds]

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
    // 仅本会话设计 Skill；勿写裸 'Skill'（会 shadow canUseTool）
    skills: skillNames,
    tools: { type: 'preset', preset: 'claude_code' },
    allowedTools: [
      'Read', 'Glob', 'Grep',
      'TaskCreate', 'TaskUpdate', 'TaskGet', 'TaskList',
      ...HOST_TOOL_NAMES,
      'mcp__design_agent__generate_image',
    ],
    mcpServers: {
      host: createHostToolsServer(args.workspacePath),
      'design-agent': createImageToolsServer(args.workspacePath),
    },
    permissionMode: 'default',
    canUseTool: createPermissionGate({
      sessionId: args.sessionId,
      workspacePath: args.workspacePath,
      allowedSkillIds: args.allowedSkillIds,
      extraScriptDirs: args.extraScriptDirs,
      onAskUserQuestion: args.onAskUserQuestion,
      waitingForUser: args.waitingForUser,
    }),
    sandbox: {
      enabled: false,
      autoAllowBashIfSandboxed: true,
      failIfUnavailable: false,
    } as any,
    model: runtime.model as any,
    effort: runtime.effort as any,
    thinking: runtime.thinking as any,
    maxTurns: 40,
    agentProgressSummaries: true,
    forwardSubagentText: false,
    includePartialMessages: true,
    settingSources: ['project'] as any,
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
    toolPartIds, toolInputMap, streamPartIds, reasoningStartedAt, projectDeviceType,
    waitingForUser, host, turnSummary, claudeSessionIdRef, onDone, onError,
    abortController, promptQueue, getInterruptReason,
  } = args

  let lastActivityAt = Date.now()
  const onEvent = (e: SSEEvent) => host.emit(e)
  const streamAssistantUuid = { current: null as string | null }
  const loggedStreamKinds = new Set<string>()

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
          streamAssistantUuid,
          promptQueue,
          projectDeviceType,
          turnSummary,
          claudeSessionId: claudeSessionIdRef,
        })
      }
      console.log(`[agent] SDK query completed for session ${sessionId}`)
      console.log(`[agent] generated files: ${Array.from(generatedFiles.keys()).join(', ') || 'none'}`)
      const reason = getInterruptReason()
      if (reason === 'watchdog') {
        onError(new Error(`Agent 看门狗触发：${Math.round(WATCHDOG_TIMEOUT_MS / 1000)}s 无进展，已自动停止`))
      } else if (reason === 'user' || reason === 'shutdown') {
        console.log(`[agent] SDK query stopped by ${reason} for session ${sessionId}`)
        onDone(donePayload())
      } else {
        onDone(donePayload())
      }
    } catch (err) {
      const e = err as Error & { name?: string }
      const reason = getInterruptReason()

      if (reason !== null) {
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
