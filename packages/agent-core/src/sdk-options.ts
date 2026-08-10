import type { Options } from '@anthropic-ai/claude-agent-sdk'
import type { AskUserQuestionItem, ToolErrorCode } from '@design-agent/shared'
import type { AgentTaskKind } from './agent-definitions.js'
import type { AgentExecutionConfig } from './agent-execution-config.js'
import { loadAgentRuntimeConfig } from './agent-runtime-config.js'
import {
  buildClaudeProcessEnvironment,
  type ClaudeTelemetryContext,
} from './claude-telemetry.js'
import { listResolvedDesignSkills, type ResolvedDesignSkill } from './design-skills.js'
import { discoverHostOwnedProjectAssetPaths } from './host-contract-scaffold.js'
import { HostCompletionGate } from './host-completion.js'
import {
  createHostToolsServer,
  DESIGN_HOST_TOOL_NAMES,
  SKILL_AUTHORING_HOST_TOOL_NAMES,
} from './host-tools.js'
import type { AgentHost } from './host.js'
import {
  createImageToolsServer,
  IMAGE_MCP_SERVER_ID,
  IMAGE_TOOL_NAME,
} from './mcp-tools.js'
import { McpOperationLatch } from './mcp-operation-latch.js'
import { PROJECT_CLAUDE_DIR } from './paths.js'
import { ToolFailureGuard } from './tool-failure-guard.js'
import {
  createPermissionGate,
  createToolFailureHooks,
  type AskUserInterruption,
} from './tool-permission.js'

export interface SdkOptionsArgs {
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
