/**
 * Host custom tools（Claude Agent SDK 官方路径）
 *
 * 文档：https://code.claude.com/docs/en/agent-sdk/custom-tools
 *   1. 用 `tool()` 定义工具（name / description / zod / handler）
 *   2. 用进程内 `createSdkMcpServer` 注册（不是对外 MCP 服务）
 *   3. 完整调用名：`mcp__{serverKey}__{toolName}` → 列入 allowedTools
 *
 * 本文件只放 Host Contract 能力；生图仍在 mcp-tools.ts。
 */
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { DesignDeviceTypeSchema } from '@design-agent/shared'
import { createDesignProject } from './host-contract-scaffold.js'
import { resolveProjectDir, validateHostContract } from './host-contract-validate.js'
import { installUserDesignSkill, type ResolvedDesignSkill } from './design-skills.js'
import { resolveWorkspacePath } from './path-safety.js'
import { resolve } from 'node:path'

function asStructured(result: Record<string, unknown>, isError = false) {
  return {
    // structuredContent 有值时，SDK 不把 content 里的 text 转发给模型（见官方 docs）
    content: [{ type: 'text' as const, text: isError ? 'tool error' : 'ok' }],
    structuredContent: result,
    isError,
  }
}

/**
 * 新建设计项目骨架。
 * Agent 可见名：mcp__host__create_design_project
 */
function makeCreateDesignProjectTool(
  boundWorkspacePath?: string,
  designSkill?: ResolvedDesignSkill,
) {
  return tool(
  'create_design_project',
  'Create a Host Contract–compliant design project skeleton under the session workspace: ' +
    '{project}/{project}.design + pages/{slug}.html (empty <main>). ' +
    'The returned htmlPath files already exist: Read each one before its first Write/Edit. ' +
    'Do not hand-create or rediscover the directory layout.',
  {
    workspace_path: z.string().describe('Absolute session workspace path (cwd from append prompt)'),
    project_name: z.string().describe('kebab-case project id / folder / .design basename, e.g. coffee-app'),
    device_type: DesignDeviceTypeSchema.optional().describe('desktop | tablet | mobile | freeSize; default desktop'),
    project_display_name: z.string().optional().describe('Human title → config.projectName'),
    pages: z
      .array(z.object({
        slug: z.string().describe('kebab-case → pages/{slug}.html'),
        title: z.string().describe('Page title'),
      }))
      .min(1)
      .describe('Pages to register'),
  },
  async (args) => {
    const workspacePath = boundWorkspacePath
      ? resolveWorkspacePath(boundWorkspacePath, args.workspace_path, { mustExist: true })
      : { ok: true as const, path: args.workspace_path }
    if (!workspacePath.ok || (boundWorkspacePath && workspacePath.path !== resolve(boundWorkspacePath))) {
      const error = workspacePath.ok
        ? 'workspace_path must equal the active session workspace'
        : workspacePath.error
      return asStructured({ ok: false, error }, true)
    }
    const result = createDesignProject({
      workspacePath: workspacePath.path,
      projectName: args.project_name,
      deviceType: args.device_type,
      projectDisplayName: args.project_display_name,
      pages: args.pages,
      projectAssets: designSkill?.projectAssets.map((asset) => ({
        ...asset,
        sourceRoot: designSkill.dir,
      })),
    })
    return asStructured(result as unknown as Record<string, unknown>, !result.ok)
  },
  {
    annotations: { readOnlyHint: false, openWorldHint: false },
    alwaysLoad: true,
  },
  )
}

export const createDesignProjectTool = makeCreateDesignProjectTool()

/**
 * Host Contract 自检。
 * Agent 可见名：mcp__host__validate_host_contract
 */
function makeValidateHostContractTool(boundWorkspacePath?: string) {
  return tool(
  'validate_host_contract',
  'Validate a design project against the Host Contract (layout, .design, pageId/htmlSrc, HTML ready). ' +
    'Call before finishing. Structural failures set isError; empty <main> is warning-only.',
  {
    workspace_path: z.string().describe('Absolute session workspace path'),
    project: z.string().describe('Project name relative to workspace, or absolute project path'),
  },
  async ({ workspace_path, project }) => {
    const workspace = boundWorkspacePath
      ? resolveWorkspacePath(boundWorkspacePath, workspace_path, { mustExist: true })
      : { ok: true as const, path: workspace_path }
    if (!workspace.ok || (boundWorkspacePath && workspace.path !== resolve(boundWorkspacePath))) {
      const error = workspace.ok
        ? 'workspace_path must equal the active session workspace'
        : workspace.error
      return asStructured({ ok: false, error }, true)
    }
    const candidate = resolveProjectDir(workspace.path, project)
    const projectDir = boundWorkspacePath
      ? resolveWorkspacePath(boundWorkspacePath, candidate, { mustExist: true })
      : { ok: true as const, path: candidate }
    if (!projectDir.ok) return asStructured({ ok: false, error: projectDir.error }, true)
    const report = validateHostContract(projectDir.path)
    return asStructured(report as unknown as Record<string, unknown>, !report.ok)
  },
  {
    annotations: { readOnlyHint: true, openWorldHint: false },
    alwaysLoad: true,
  },
  )
}

export const validateHostContractTool = makeValidateHostContractTool()

/**
 * 安装用户设计 Skill（skill-creator 流程的落盘步骤）。
 * Agent 可见名：mcp__host__install_design_skill
 */
export const installDesignSkillTool = tool(
  'install_design_skill',
  'Install a user design skill after you drafted and self-reviewed it (skill-creator style). ' +
    'Writes SKILL.md under .data/design-skills/<skill_id>/ and symlinks for discovery. ' +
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
      .record(z.string())
      .optional()
      .describe('Optional extra files: relative path → text content'),
  },
  async (args) => {
    const result = installUserDesignSkill({
      skillId: args.skill_id,
      skillMd: args.skill_md,
      resources: args.resources,
    })
    return asStructured(
      result.ok
        ? { ok: true, path: result.path, skillId: args.skill_id }
        : { ok: false, error: result.error },
      !result.ok,
    )
  },
  {
    annotations: { readOnlyHint: false, openWorldHint: false },
    alwaysLoad: true,
  },
)

/** 进程内 server；mcpServers 的 key 决定前缀（host → mcp__host__*） */
export const hostToolsServer = createSdkMcpServer({
  name: 'host',
  version: '1.0.0',
  alwaysLoad: true,
  tools: [createDesignProjectTool, validateHostContractTool, installDesignSkillTool],
})

/** Per-run server that binds path-bearing Host tools to the authoritative workspace. */
export function createHostToolsServer(
  workspacePath: string,
  opts: { allowSkillInstall?: boolean; designSkill?: ResolvedDesignSkill } = {},
) {
  return createSdkMcpServer({
    name: 'host',
    version: '1.1.0',
    alwaysLoad: true,
    tools: [
      makeCreateDesignProjectTool(workspacePath, opts.designSkill),
      makeValidateHostContractTool(workspacePath),
      ...(opts.allowSkillInstall ? [installDesignSkillTool] : []),
    ],
  })
}

/** allowedTools 里要用的全名 */
export const HOST_TOOL_NAMES = [
  'mcp__host__create_design_project',
  'mcp__host__validate_host_contract',
  'mcp__host__install_design_skill',
] as const

export const DESIGN_HOST_TOOL_NAMES = [
  'mcp__host__create_design_project',
  'mcp__host__validate_host_contract',
] as const
