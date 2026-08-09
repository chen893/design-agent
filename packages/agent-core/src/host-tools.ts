/**
 * Host custom tools（Claude Agent SDK 官方路径）
 *
 * 文档：https://code.claude.com/docs/en/agent-sdk/custom-tools
 *   1. 用 `tool()` 定义工具（name / description / zod / handler）
 *   2. 用进程内 `createSdkMcpServer` 注册（不是对外 MCP 服务）
 *   3. 完整调用名：`mcp__{serverKey}__{toolName}` → 进入统一权限策略
 *
 * 本文件只放 Host Contract 能力；生图仍在 mcp-tools.ts。
 */
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import {
  CanvasGenerationIntentSchema,
  RUNTIME_PROTOCOL_LIMITS,
  type CanvasGenerationDeclarationResult,
  type CanvasGenerationIntent,
} from '@design-agent/shared'
import { resolveProjectDir, validateHostContract } from './host-contract-validate.js'
import { installUserDesignSkill } from './design-skills.js'
import { resolveWorkspacePath } from './path-safety.js'
import type { AgentTaskKind } from './agent-definitions.js'
import { McpOperationLatch } from './mcp-operation-latch.js'
import { HostCompletionGate } from './host-completion.js'

export type HostProjectValidationEntry =
  | { project: string; ok: false; error: string }
  | { project: string; ok: boolean; report: ReturnType<typeof validateHostContract> }

export interface HostProjectsValidationResult {
  ok: boolean
  reports: HostProjectValidationEntry[]
}

export function asStructuredHostToolResult(
  result: Record<string, unknown>,
  isError = false,
) {
  return {
    // Some SDK/provider combinations surface only content for isError results.
    // Keep structuredContent authoritative, but repeat the bounded Host result
    // as text so the Agent receives a reason it can act on.
    content: [{ type: 'text' as const, text: isError ? JSON.stringify(result) : 'ok' }],
    structuredContent: result,
    isError,
  }
}

/**
 * Host Contract 自检。
 * Agent 可见名：mcp__host__validate_host_contract
 */
function makeValidateHostContractTool(
  boundWorkspacePath?: string,
  completionGate?: HostCompletionGate,
) {
  return tool(
  'validate_host_contract',
  'Validate every target design project against the Host Contract in one call ' +
    '(layout, .design, pageId/htmlSrc, HTML ready). Pass all project IDs returned by the accepted ' +
    'Canvas intent. Structural failures set isError; empty <main> is warning-only.',
  {
    projects: z.array(z.string())
      .min(1)
      .max(RUNTIME_PROTOCOL_LIMITS.canvasIntentOutputs)
      .describe('Target project IDs relative to the active session workspace'),
  },
  async ({ projects }) => {
    if (!boundWorkspacePath) {
      return asStructuredHostToolResult({ ok: false, error: 'workspace is not bound' }, true)
    }
    const result = validateHostProjects(boundWorkspacePath, projects)
    for (const entry of result.reports) {
      if ('report' in entry) completionGate?.recordHostValidation(entry.report)
    }
    return asStructuredHostToolResult(result as unknown as Record<string, unknown>, !result.ok)
  },
  {
    annotations: { readOnlyHint: true, openWorldHint: false },
    alwaysLoad: true,
  },
  )
}

export function validateHostProjects(
  workspacePath: string,
  projects: readonly string[],
): HostProjectsValidationResult {
  const reports: HostProjectValidationEntry[] = []
  for (const project of new Set(projects)) {
    const candidate = resolveProjectDir(workspacePath, project)
    const projectDir = resolveWorkspacePath(workspacePath, candidate, { mustExist: true })
    if (!projectDir.ok) {
      reports.push({ project, ok: false, error: projectDir.error })
      continue
    }
    const report = validateHostContract(projectDir.path)
    reports.push({ project, ok: report.ok, report })
  }
  return {
    ok: reports.length > 0 && reports.every((entry) => entry.ok),
    reports,
  }
}

function makeDeclareCanvasGenerationIntentTool(
  workspacePath: string,
  declareIntent?: (
    intent: CanvasGenerationIntent,
  ) => Promise<CanvasGenerationDeclarationResult>,
  mcpOperations?: McpOperationLatch,
  completionGate?: HostCompletionGate,
) {
  return tool(
    'declare_canvas_generation_intent',
    'Declare the Canvas outputs for this turn before any design Write/Edit. ' +
      'Selection is neutral context: use references for read-only inspiration and outputs[].basedOn ' +
      'only for source Frames that must be forked. The Host validates scope, prepares isolated drafts, ' +
      'and returns the only writable target paths. Set outputs[].groupKey on every grouped output. ' +
      'For a new Section, declare groups[].title. To add outputs to an existing Section without ' +
      'copying or moving its current members, declare groups[].targetSectionId and omit title. ' +
      'A whole-flow iteration, another round, or V2/V3 belongs in a new titled Section; use ' +
      'basedOnSection when duplicating every frozen member, or a new titled group when deriving a selected ' +
      'set of Frames. Use targetSectionId only when the user explicitly asks to add or append outputs to the ' +
      'same existing group. For "previous round" or "latest version", use every Frame from one complete latest ' +
      'generationBatches entry; never mix generations or backfill a missing page from an older batch. Ask the ' +
      'user to clarify when the intended latest batch is incomplete. Never expose project paths or IDs as ' +
      'information the user must understand. ' +
      'Never declare an empty group. ' +
      'A redesign, modification, optimization, variation, or new version of an existing Frame must ' +
      'use basedOn and keep the source logicalPageId; only a genuinely new screen omits basedOn. ' +
      'Putting a source in references never replaces basedOn, and a basedOn source does not also ' +
      'need to appear in references. Preserve every user-requested ' +
      'output and group when correcting a rejected declaration; the first accepted declaration is ' +
      'immutable. Do not provide operations, target IDs, or copy commands.',
    CanvasGenerationIntentSchema.shape,
    async (intent) => {
      const execute = async () => {
        if (!declareIntent) {
          return asStructuredHostToolResult({
            status: 'rejected',
            reason: 'Canvas generation is not bound to the active runtime.',
          }, true)
        }
        const result = await declareIntent(CanvasGenerationIntentSchema.parse(intent))
        if (result.status === 'accepted') {
          for (const projectId of new Set(result.manifest.targets.map((target) => target.projectId))) {
            const project = resolveWorkspacePath(workspacePath, projectId, { mustExist: true })
            if (project.ok) completionGate?.recordProjectMutation(project.path)
          }
        }
        return asStructuredHostToolResult(
          result as unknown as Record<string, unknown>,
          result.status === 'rejected',
        )
      }
      return mcpOperations ? mcpOperations.run(execute) : execute()
    },
    {
      annotations: { readOnlyHint: false, openWorldHint: false },
      alwaysLoad: true,
    },
  )
}

/**
 * 安装用户设计 Skill（skill-creator 流程的落盘步骤）。
 * Agent 可见名：mcp__host__install_design_skill
 */
function makeInstallDesignSkillTool(
  mcpOperations?: McpOperationLatch,
  completionGate?: HostCompletionGate,
) {
  return tool(
  'install_design_skill',
  'Install a user design skill after you drafted and self-reviewed it (skill-creator style). ' +
    'Atomically installs a validated SKILL.md and text resource bundle. ' +
    'Keep platform project-layout and permission rules out of the skill; the runtime supplies them. ' +
    'Do not ask the user to paste the full skill body in the UI.',
  {
    skill_id: z
      .string()
      .describe('kebab-case id, e.g. brand-x'),
    skill_md: z
      .string()
      .describe('Full SKILL.md with name/description frontmatter and domain workflow body.'),
    resources: z
      .record(z.string(), z.string())
      .optional()
      .describe('Optional extra files: relative path → text content'),
  },
  async (args) => {
    const execute = () => {
      const result = installUserDesignSkill({
        skillId: args.skill_id,
        skillMd: args.skill_md,
        resources: args.resources,
      })
      if (result.ok) completionGate?.recordSkillInstallation()
      return asStructuredHostToolResult(
        result.ok
          ? { ok: true, path: result.path, skillId: args.skill_id }
          : { ok: false, error: result.error },
        !result.ok,
      )
    }
    return mcpOperations ? mcpOperations.run(execute) : execute()
  },
  {
    annotations: { readOnlyHint: false, openWorldHint: false },
    alwaysLoad: true,
  },
  )
}

/** Per-run server that binds path-bearing Host tools to the authoritative workspace. */
export function createHostToolsServer(
  workspacePath: string,
  opts: {
    taskKind: AgentTaskKind
    mcpOperations?: McpOperationLatch
    completionGate?: HostCompletionGate
    declareCanvasGenerationIntent?: (
      intent: CanvasGenerationIntent,
    ) => Promise<CanvasGenerationDeclarationResult>
  },
) {
  const tools = opts.taskKind === 'skill_authoring'
    ? [makeInstallDesignSkillTool(opts.mcpOperations, opts.completionGate)]
    : [
        makeDeclareCanvasGenerationIntentTool(
          workspacePath,
          opts.declareCanvasGenerationIntent,
          opts.mcpOperations,
          opts.completionGate,
        ),
        makeValidateHostContractTool(workspacePath, opts.completionGate),
      ]
  return createSdkMcpServer({
    name: 'host',
    version: '1.1.0',
    alwaysLoad: true,
    tools,
  })
}

export const DESIGN_HOST_TOOL_NAMES = [
  'mcp__host__declare_canvas_generation_intent',
  'mcp__host__validate_host_contract',
] as const

export const SKILL_AUTHORING_HOST_TOOL_NAMES = [
  'mcp__host__install_design_skill',
] as const
