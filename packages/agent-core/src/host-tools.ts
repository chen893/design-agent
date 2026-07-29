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
import { installUserDesignSkill } from './design-skills.js'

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
export const createDesignProjectTool = tool(
  'create_design_project',
  'Create a Host Contract–compliant design project skeleton under the session workspace: ' +
    '{project}/{project}.design + pages/{slug}.html (empty <main>). ' +
    'Call this before writing page content. Do not hand-create the directory layout.',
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
    overwrite: z.boolean().optional().describe('Overwrite existing project (default false)'),
  },
  async (args) => {
    const result = createDesignProject({
      workspacePath: args.workspace_path,
      projectName: args.project_name,
      deviceType: args.device_type,
      projectDisplayName: args.project_display_name,
      pages: args.pages,
      overwrite: args.overwrite,
    })
    return asStructured(result as unknown as Record<string, unknown>, !result.ok)
  },
  {
    annotations: { readOnlyHint: false, openWorldHint: false },
    alwaysLoad: true,
  },
)

/**
 * Host Contract 自检。
 * Agent 可见名：mcp__host__validate_host_contract
 */
export const validateHostContractTool = tool(
  'validate_host_contract',
  'Validate a design project against the Host Contract (layout, .design, pageId/htmlSrc, HTML ready). ' +
    'Call before finishing. Structural failures set isError; empty <main> is warning-only.',
  {
    workspace_path: z.string().describe('Absolute session workspace path'),
    project: z.string().describe('Project name relative to workspace, or absolute project path'),
  },
  async ({ workspace_path, project }) => {
    const projectDir = resolveProjectDir(workspace_path, project)
    const report = validateHostContract(projectDir)
    return asStructured(report as unknown as Record<string, unknown>, !report.ok)
  },
  {
    annotations: { readOnlyHint: true, openWorldHint: false },
    alwaysLoad: true,
  },
)

/**
 * 安装用户设计 Skill（skill-creator 流程的落盘步骤）。
 * Agent 可见名：mcp__host__install_design_skill
 */
export const installDesignSkillTool = tool(
  'install_design_skill',
  'Install a user design skill after you drafted and self-reviewed it (skill-creator style). ' +
    'Writes SKILL.md under .data/design-skills/<skill_id>/ and symlinks for discovery. ' +
    'SKILL.md MUST declare Host Contract. Do not ask the user to paste the full skill body in the UI.',
  {
    skill_id: z
      .string()
      .describe('kebab-case id, e.g. brand-x (cannot be solo-prototype@*)'),
    skill_md: z
      .string()
      .describe('Full SKILL.md (YAML frontmatter + body). Must mention Host Contract.'),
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

/** allowedTools 里要用的全名 */
export const HOST_TOOL_NAMES = [
  'mcp__host__create_design_project',
  'mcp__host__validate_host_contract',
  'mcp__host__install_design_skill',
] as const
