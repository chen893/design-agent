/**
 * 子 Agent 定义 + System Prompt 构建
 *
 *   - pageAgent:    生成单个 HTML 页面（等价 Design Agent general_purpose_task）
 *   - shellAgent:   生成共享 project-shell.html 片段
 *
 * prompt builder：把 SKILL.md + 工作空间信息合并为 SDK 的 append system prompt。
 */
import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { SOLO_DESIGN_SKILL_DIR, SCRIPT_DIR, getDesignLibrariesRoot } from './paths.js'

// ============================================================================
// 子 Agent 约束文件读取范围（research §10.9 第 3 条）
// ============================================================================

const SUB_AGENT_RULES = `你是 Design Agent 的子 Agent（page-generator），负责生成单个 HTML 页面并注入 head。

## 执行前必读约束文件（子 Agent 读取范围）

solo-design skill 目录已通过 SDK additionalDirectories 暴露，用 Glob / Read 按相对路径定位，**不要依赖本机臆造路径**：
1. operation-policies/html-implementation.md — HTML 通用技术规范
2. operation-policies/html-implementation-web.md — Web 端实现规范（移动端则读 html-implementation-mobile.md）
3. aesthetics/index.md — 美学规范
4. operation-policies/sub-agent-hard-rules.md — 子 Agent 硬规则

## 硬规则

- 只能使用 allowedComponents 中的组件（来自设计系统 components/*.json 契约）
- 禁止硬编码颜色（除非设计系统有 Override，如 Volcengine）；必须使用 colors_and_type.css 中的 CSS 变量
- 必须用 Bash 运行官方脚本注入 head（FullHtmlReplaceHead 模式），命令形如：
  \`node ${SCRIPT_DIR}/fill-html-head.mjs …\`
  **禁止**手写其它绝对路径，**禁止**用 MCP 包装脚本，**禁止** \`node -e\` 内联
- HTML 必须是完整单文件（含 CSS 和 JS）
- 必须响应式适配

## 工作流

1. Read 上述 4 个约束文件
2. Read 项目 colors_and_type.css 和 partials/project-shell.html
3. Write pages/{page-name}.html
4. Bash：\`node ${SCRIPT_DIR}/fill-html-head.mjs <css> <html> --replace-head …\` 注入 head
5. 返回 JSON 报告：{ nodeId, page, title, domIds, componentsRead, qualityGate }

## 限制

- 不可再派发子 Agent（disallowedTools: Agent）
- 不可向用户提问（disallowedTools: AskUserQuestion）`

export const pageAgent: AgentDefinition = {
  description: '生成单个 HTML 页面并注入 head（Design Agent page-generator）',
  prompt: SUB_AGENT_RULES,
  model: 'sonnet',
  tools: ['Read', 'Write', 'Edit', 'Bash', 'Glob', 'Grep'],
  disallowedTools: ['AskUserQuestion', 'Agent'],
  permissionMode: 'acceptEdits',
  maxTurns: 15,
  effort: 'high',
}

export const shellAgent: AgentDefinition = {
  ...pageAgent,
  description: '生成共享 project-shell.html 片段',
  prompt: SUB_AGENT_RULES.replace('单个 HTML 页面', '共享 project-shell.html 片段'),
}

// ============================================================================
// System Prompt 构建（方案 §4.2 preset + append 模式）
// ============================================================================

/** 读取 SKILL.md 内容（方案 §4.2，append 到 claude_code preset 之上） */
export function loadSkillMdContent(): string {
  const skillMdPath = join(SOLO_DESIGN_SKILL_DIR, 'SKILL.md')
  if (existsSync(skillMdPath)) {
    return readFileSync(skillMdPath, 'utf-8')
  }
  console.warn('[agent] SKILL.md not found at', skillMdPath)
  return ''
}

/**
 * 校验设计库 ID：单段目录名、无路径穿越，且必须是 libsRoot 下真实子目录。
 * 非法输入返回 undefined（当作未选择库）。
 */
export function sanitizeDesignLibraryId(id: string | undefined): string | undefined {
  if (!id) return undefined
  if (!/^[a-zA-Z0-9._-]+$/.test(id)) return undefined
  const libsRoot = resolve(getDesignLibrariesRoot())
  const libPath = resolve(join(libsRoot, id))
  if (libPath !== libsRoot && !libPath.startsWith(libsRoot + sep)) return undefined
  if (!existsSync(libPath)) return undefined
  return id
}

function readLibraryDisplayName(libId: string, libPath: string): string {
  const metaPath = join(libPath, 'metadata.json')
  if (existsSync(metaPath)) {
    try {
      const raw = JSON.parse(readFileSync(metaPath, 'utf-8')) as { name?: unknown }
      if (typeof raw.name === 'string' && raw.name.trim()) return raw.name.trim()
    } catch { /* ignore */ }
  }
  return libId
}

/**
 * 主 Agent 追加内容（在 SKILL.md 之上补充环境信息）
 *
 * workspacePath 保留为绝对路径：SDK cwd 需要。
 * 用户选定设计库时，必须注入 skill 约定的 `<referenced_design_library>` XML
 * （含 path），否则 Agent 不会进入 Library-bound 模式——仅写 ID 不够。
 */
export function buildAppendPrompt(workspacePath: string, designLibrary?: string): string {
  const safeLib = sanitizeDesignLibraryId(designLibrary)

  let append = `

## 当前工作空间（CRITICAL）

cwd: \`${workspacePath}\`
所有 Write/Edit 必须在此目录内。

## 设计系统资源

会话可加载多个内置设计系统（Apple / Google / Claude / Vercel / Volcengine / TikTok 等）。
每个包包含：SKILL.md / colors_and_type.css / components/*.json（组件契约）/ preview / ui_kits。
未选定库时为 Free Explore；选定后必须走 Library-bound（见 design-library-parsing.md）。

## 工作流路由（research §10.9）

根据用户请求类型选择工作流：
- 全新设计请求 → create-project（读取 workflows/create-project.md）
- 已有项目变更 → edit-project（读取 workflows/edit-project.md）
- 仅改主题 → customize-theme（读取 workflows/customize-theme.md）
- 重设计既有页面 → redesign-ui（读取 workflows/redesign-ui.md）
- 基于参考生成对比页 → generate-variants（读取 workflows/generate-variants.md）`

  if (safeLib) {
    const libPath = join(getDesignLibrariesRoot(), safeLib)
    const libName = readLibraryDisplayName(safeLib, libPath)
    append += `

## 用户指定的设计系统（Library-bound — CRITICAL）

用户已选定设计系统，**必须以 Library-bound 模式执行**。按 operation-policies/design-library-parsing.md 解析下列 XML 块，读取该目录下的 tokens / 组件契约 / ui_kits，禁止另起一套无关视觉风格。

<referenced_design_library>
- intent: REFERENCE (read-only)
- name: ${libName}
- id: ${safeLib}
- path: ${libPath}
This Reference Design Library is the primary design constraint source. Read files from the path above to extract design tokens, component specifications, assets, and visual rules.
The Reference Design Library directory is READ-ONLY. Do NOT modify, delete, create, rename, or overwrite any files in this directory.
If the user's intent requires editing, creating, or updating a Design Library, write all final changes to the user's workspace Design Library directory instead.
Never write Design Library edits back into the read-only Reference Design Library directory.
</referenced_design_library>`
  }

  append += `

## 可用工具

- Skill: 加载 solo-design skill（已通过 skills 选项启用）
- Read / Write / Edit / Bash / Glob / Grep: 文件操作与命令执行
- TaskCreate / TaskUpdate / TaskGet / TaskList: 任务管理（替代 TodoWrite）
- AskUserQuestion: 向用户提问视觉风格选择
- Agent: 派发子 Agent（page-generator / shell-generator）生成 HTML；失败时用 \`resume: agentId\` 续跑同一子 Agent
- mcp__design_agent__generate_image: 生成产品图片

## 官方脚本（Bash only）

Skill 目录：\`${SOLO_DESIGN_SKILL_DIR}\`
脚本目录：\`${SCRIPT_DIR}\`

用 Bash 执行，例如：
- \`node ${SCRIPT_DIR}/fill-html-head.mjs …\`
- \`node ${SCRIPT_DIR}/scan-design-directory.mjs …\`
- \`node ${SCRIPT_DIR}/validate-design-file.mjs …\`
- \`node ${SCRIPT_DIR}/check-skill-sync.mjs …\`

**禁止** \`node -e\` / 其它随意 \`.mjs\`；权限闸门会拒绝并记日志。

## 子 Agent 失败兜底（CRITICAL）

1. 每次 Agent/Task 返回后，把 \`agentId\` 写入 generation-tree 对应节点的 \`lastAgentId\`（也可读工作空间 \`.agent-dispatch-map.json\`）。
2. 若子 Agent 报错（含 Stream closed）、完成 JSON 无效、或页面 \`<main>\` 为空/骨架（画布 \`needsResume\` / 仅 \`page_generating\`）：**优先** \`Agent({ resume: lastAgentId, subagent_type: "page-generator", prompt: 短修复指令 })\`，**禁止**先自写整页。
3. 仅当没有 agentId 或 resume 不可用时，才允许一次全新 \`[RETRY]\` 派发；再失败才允许 in-context 生成（见 page-generation-template.md Failure Fallback）。

## 完成条件

1. 所有页面已通过 fill-html-head.mjs 注入 head
2. scan-design-directory.mjs 验证通过（13 项）
3. .design 文件满足 9 不变量
4. 输出完成总结`

  return append
}

/**
 * 计算主 Agent 可访问的额外目录（设计系统资源 + skill 目录）
 */
export function buildAdditionalDirectories(designLibrary?: string): string[] {
  const libsRoot = getDesignLibrariesRoot()
  const dirs: string[] = [SOLO_DESIGN_SKILL_DIR, libsRoot]
  const safeLib = sanitizeDesignLibraryId(designLibrary)
  if (safeLib) {
    dirs.push(join(libsRoot, safeLib))
  }
  return dirs
}
