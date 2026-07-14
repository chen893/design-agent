/**
 * Agent 模块 — 严格按《基于 Claude-Agent-SDK 的类 Design Agent 系统技术方案》实现
 *
 * 架构分层（方案 §1.1）：
 *   接入层 → 编排层（Main Agent = solo_design_remote 等价） → 执行层（Sub Agent = general_purpose_task 等价）
 *         → 资源层（solo-design skill + design_libraries） → 沙箱与会话层
 *
 * 本文件只关心 query 的启停与生命周期，消息解析在 sdk-message-handler.ts，
 * 工具在 mcp-tools.ts，子 Agent 在 agent-definitions.ts，扫描在 workspace-scanner.ts。
 *
 * 主 Agent 工作流（方案 §2.2，create-project 54 步映射）：
 *   [0] Skill: solo-design → skills 选项启用
 *   [1-9] Read 14 约束文件 → 模型按 SKILL.md「Constraint File Index」读取
 *   [10] TodoWrite          → TaskCreate
 *   [11] AskUserQuestion    → 不入 allowedTools；canUseTool 等 UI 答案后写入 updatedInput.answers
 *   [13-14] mkdir           → Bash
 *   [15-18] Write ×4 元数据  → Write
 *   [20-23] GenerateImage ×4 → mcp__design_agent__generate_image
 *   [27] no_need_execute    → Agent(shell-generator)
 *   [38] no_need_execute    → Agent(page-generator)
 *   [47-48] fill-html-head  → 子 Agent Bash 调官方脚本
 *   [51] scan-design-directory → 主 Agent Bash 调官方脚本
 *   [53] finish             → query() 自然结束，产出 SDKResultMessage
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
  SOLO_DESIGN_SKILL_DIR,
} from './paths.js'
import { designServer } from './mcp-tools.js'
import {
  evaluateBashPermission,
  logBashPermissionDenied,
} from './bash-script-policy.js'
import {
  pageAgent, shellAgent,
  loadSkillMdContent, buildAppendPrompt, buildAdditionalDirectories,
} from './agent-definitions.js'
import { emitAssistantPlaceholder, handleSDKMessage } from './sdk-message-handler.js'
import type { AgentHost } from './host.js'
import { updateSession } from './session-store/index.js'
import { scanAndEmitPageGenerated } from './workspace-scanner.js'
import { readProjectDeviceType } from './project-device.js'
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
// 因此 Bash 故意不列入 allowedTools，才能在 canUseTool 里做官方脚本白名单。
// AskUserQuestion 同样不列入，必须走 UI 答案注入。

/**
 * 权限审批闸门。
 *
 * - AskUserQuestion：等 UI 答案后 allow + updatedInput.answers
 * - Bash：node 官方脚本白名单；拒绝时打 `[agent:permission] DENY Bash` 日志
 * - 其它落到 prompt 的工具：透传 allow
 */
function createPermissionGate(args: {
  sessionId: string
  workspacePath: string
  onAskUserQuestion: (questions: AskUserQuestionItem[]) => Promise<string[]>
  waitingForUser: { current: boolean }
}): CanUseTool {
  const { sessionId, workspacePath, onAskUserQuestion, waitingForUser } = args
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
      const decision = evaluateBashPermission(command, workspacePath)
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
// 本系统每次 runDesignAgent = 一次 query = 一个 turn，不支持 successor run。
// "完整对话结束" = for-await 循环结束 + 所有资源清理完成。

export type AbortReason = 'user' | 'error' | 'watchdog' | 'shutdown'

export interface AgentRunHandle {
  /** 请求中断并等待 SDK 真正停止与资源清理完成 */
  interrupt(reason?: AbortReason): Promise<void>
  /** 向正在运行的会话注入一条消息（steer）：AskUserQuestion 的 tool_result 等 */
  enqueue(message: unknown): void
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
    claudeSessionId: resumeSessionId,
    assistantMessageId,
    host,
    onDone,
    onError,
  } = opts

  const skillMdContent = loadSkillMdContent()
  const appendPrompt = buildAppendPrompt(workspacePath, designLibrary)
  const additionalDirectories = buildAdditionalDirectories(designLibrary)

  const abortController = new AbortController()
  const waitingForUser = { current: false }

  const onAskUserQuestion = (questions: AskUserQuestionItem[]) =>
    host.waitForUserAnswers(questions)

  const sdkOptions: Options = buildSdkOptions({
    sessionId,
    workspacePath,
    skillMdContent,
    appendPrompt,
    additionalDirectories,
    onAskUserQuestion,
    waitingForUser,
    resume: resumeSessionId,
  })

  console.log(`[agent] starting SDK query for session ${sessionId}`)
  console.log(
    `[agent] workspace: ${workspacePath}\n` +
    `[agent] designLibrary: ${designLibrary || 'none'}\n` +
    `[agent] resume: ${resumeSessionId || '(new)'}\n` +
    `[agent] skill: solo-design (via skills option)\n` +
    `[agent] sub-agents: page-generator, shell-generator\n` +
    `[agent] mcp tools: generate_image\n` +
    `[agent] official scripts: Bash → ${SOLO_DESIGN_SKILL_DIR}/script/*.mjs (allowlist)\n` +
    `[agent] sandbox: ${sdkOptions.sandbox ? 'enabled' : 'disabled'}\n` +
    `[agent] model: ${(sdkOptions as any).model || 'sonnet'}, effort: ${(sdkOptions as any).effort || 'high'}`
  )

  const toolUseMap = new Map<string, string>()
  const toolPartIds = new Map<string, string>()
  const toolInputMap = new Map<string, Record<string, unknown>>()
  const streamPartIds = new Map<number, string>()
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
      enqueue: (message: unknown) => promptQueue.enqueue(message),
      abort: () => { void interrupt('user') },
      streamInput: async (msg: any) => {
        // 保留兼容：通过 enqueue 注入而非 streamInput（避免关闭 stdin）
        promptQueue.enqueue(msg)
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
  skillMdContent: string
  appendPrompt: string
  additionalDirectories: string[]
  onAskUserQuestion: (questions: AskUserQuestionItem[]) => Promise<string[]>
  waitingForUser: { current: boolean }
  resume?: string
}

function buildSdkOptions(args: SdkOptionsArgs): Options {
  const runtime = loadAgentRuntimeConfig()

  return {
    // 工作目录
    cwd: args.workspacePath,
    ...(args.resume ? { resume: args.resume } : {}),
    // 系统提示：preset + append（方案 §4.2）
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: args.skillMdContent + args.appendPrompt,
    } as any,
    // Skill：启用 solo-design（方案 §4.2，自动把 Skill 加入 allowedTools）
    skills: ['solo-design'],
    // 工具集：完整 Claude Code 工具 + 自定义 MCP
    tools: { type: 'preset', preset: 'claude_code' },
    // AskUserQuestion / Bash 故意不列入：
    // - AskUserQuestion：必须走 canUseTool 注入 UI 答案
    // - Bash：必须走 canUseTool 做官方脚本白名单（列入会 CLAUDE_SDK_CAN_USE_TOOL_SHADOWED）
    allowedTools: [
      'Skill', 'Read', 'Write', 'Edit', 'Glob', 'Grep',
      'TaskCreate', 'TaskUpdate', 'TaskGet', 'TaskList',
      'Agent',
      'mcp__design_agent__generate_image',
    ],
    // 子 Agent 定义（方案 §4.3）
    agents: {
      'page-generator': pageAgent,
      'shell-generator': shellAgent,
    },
    // 自定义 MCP 服务器（仅 generate_image；官方脚本走 Bash）
    mcpServers: { 'design-agent': designServer },
    permissionMode: 'default',
    canUseTool: createPermissionGate({
      sessionId: args.sessionId,
      workspacePath: args.workspacePath,
      onAskUserQuestion: args.onAskUserQuestion,
      waitingForUser: args.waitingForUser,
    }),
    // 沙箱配置（方案 §4.6）— 本地开发暂禁用，生产环境启用
    sandbox: {
      enabled: false,
      autoAllowBashIfSandboxed: true,
      failIfUnavailable: false,
    } as any,
    // 模型与推理 — 从 settings.json 读取，UI 配置页可修改
    model: runtime.model as any,
    effort: runtime.effort as any,
    thinking: runtime.thinking as any,
    maxTurns: 40,
    // 子 Agent 进度可见（方案 §4.7）
    agentProgressSummaries: true,
    forwardSubagentText: false,
    // 流式
    includePartialMessages: true,
    // SDK 隔离模式：读取项目级 .claude/settings.json
    settingSources: ['project'] as any,
    settings: runtime.sdkSettings,
    // 额外目录
    additionalDirectories: args.additionalDirectories,
    // 环境变量
    env: {
      ...process.env,
      // CLAUDE_CONFIG_DIR 指向项目内的 .claude 目录
      // SDK 会在该目录下查找 skills/、settings.json 等配置
      CLAUDE_CONFIG_DIR: PROJECT_CLAUDE_DIR,
    },
    // stderr 回调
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
    toolPartIds, toolInputMap, streamPartIds, projectDeviceType,
    waitingForUser, host, turnSummary, claudeSessionIdRef, onDone, onError,
    abortController, promptQueue, getInterruptReason,
  } = args

  let lastActivityAt = Date.now()
  const onEvent = (e: SSEEvent) => host.emit(e)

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
        console.log(`[agent] SDK query aborted for session ${sessionId}`)
        onDone(donePayload())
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

/**
 * 基于推送的 prompt 队列（替代一次性 AsyncIterable）
 *
 * 核心问题：SDK 的 query() 在内部对 prompt iterable 调用 streamInput()，
 * 当 iterable 完成时会调用 transport.endInput() → processStdin.end()，
 * 永久关闭 stdin。之后 handleAskUserQuestionTool 再次调用 streamInput()
 * 注入 tool_result 时，写入会被丢弃（"Dropping write to ended stdin stream"），
 * 导致用户答案无法到达 agent。
 *
 * 解决方案：使用保持开启的队列 iterable。SDK 的 streamInput 会持续等待
 * 下一条消息，我们通过 enqueue() 注入 AskUserQuestion 的 tool_result，
 * 而不是再次调用 streamInput()。仅在会话结束时调用 done() 关闭 iterable。
 *
 * interrupt() 与 done() 的区别：
 *   - done(): 优雅关闭，已 enqueue 的消息仍会被消费，然后 iterable 结束
 *   - interrupt(): 立即终止，丢弃所有未消费的消息，pull 立即返回 done
 *     用于 q.interrupt() 失败后的兜底，让 for-await 立即退出
 */
class PromptQueue {
  private queue: any[] = []
  private readResolve: ((r: IteratorResult<any>) => void) | null = null
  private isDone = false
  private isInterrupted = false
  private started = false

  // 实现 AsyncIterable<any> 接口
  // 注意：TypeScript 要求 [Symbol.asyncIterator] 必须是 async generator 方法
  async *[Symbol.asyncIterator](): AsyncGenerator<any> {
    if (this.started) throw new Error('PromptQueue can only be iterated once')
    this.started = true
    while (true) {
      const result = await this.pull()
      if (result.done) return
      yield result.value
    }
  }

  private pull(): Promise<IteratorResult<any>> {
    // interrupt 优先：立即终止迭代
    if (this.isInterrupted) {
      return Promise.resolve({ done: true, value: undefined })
    }
    if (this.queue.length > 0) {
      return Promise.resolve({ done: false, value: this.queue.shift() })
    }
    if (this.isDone) {
      return Promise.resolve({ done: true, value: undefined })
    }
    return new Promise((resolve) => {
      this.readResolve = resolve
    })
  }

  /** 推入一条消息（如 AskUserQuestion 的 tool_result） */
  enqueue(message: any): void {
    if (this.isDone || this.isInterrupted) {
      // 队列已关闭，丢弃消息（避免内存泄漏）
      return
    }
    if (this.readResolve) {
      const resolve = this.readResolve
      this.readResolve = null
      resolve({ done: false, value: message })
    } else {
      this.queue.push(message)
    }
  }

  /** 标记队列结束，不再接收新消息（优雅关闭：已入队消息仍会被消费） */
  done(): void {
    if (this.isDone || this.isInterrupted) return
    this.isDone = true
    if (this.readResolve) {
      const resolve = this.readResolve
      this.readResolve = null
      resolve({ done: true, value: undefined })
    }
  }

  /** 立即中断：丢弃所有未消费消息，pull 立即返回 done */
  interrupt(): void {
    this.isInterrupted = true
    this.queue.length = 0 // 清空待消费消息
    if (this.readResolve) {
      const resolve = this.readResolve
      this.readResolve = null
      resolve({ done: true, value: undefined })
    }
  }
}

/**
 * 创建 prompt 队列并推入首条用户消息
 * 方案 §4.7：支持通过 enqueue() 后续注入 AskUserQuestion 答案
 */
function createPromptQueue(firstMessage: string): PromptQueue {
  const queue = new PromptQueue()
  queue.enqueue({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'text', text: firstMessage }],
    },
  })
  return queue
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
