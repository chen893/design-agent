/**
 * System prompt + skill loading for Design Agent.
 *
 * Active design skill = session designSkillId（默认 claude-design）。
 * Full SKILL.md is NOT inlined — loaded via Skill tool.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { getDesignLibrariesRoot } from './paths.js'
import {
  DEFAULT_DESIGN_SKILL_ID,
  type ResolvedDesignSkill,
  resolveDesignSkill,
} from './design-skills.js'

/**
 * @deprecated Skill 全文由 SDK Skill 工具按需加载；勿再 append 进 system prompt。
 */
export function loadSkillMdContent(designSkillId?: string): string {
  const resolved = resolveDesignSkill(designSkillId)
  const protoPath = join(resolved.dir, 'SKILL.md')
  if (existsSync(protoPath)) {
    return readFileSync(protoPath, 'utf-8')
  }
  console.warn('[agent] SKILL.md not found at', protoPath)
  return ''
}

/**
 * 校验设计库 ID：单段目录名、无路径穿越，且必须是 libsRoot 下真实子目录。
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
 * 主 Agent 追加内容：环境与约束摘要。完整 skill 正文走 Skill 工具加载。
 */
export function buildAppendPrompt(
  workspacePath: string,
  designLibrary?: string,
  designSkill?: ResolvedDesignSkill,
): string {
  const safeLib = sanitizeDesignLibraryId(designLibrary)
  const skill = designSkill ?? resolveDesignSkill(DEFAULT_DESIGN_SKILL_ID)
  const skillLabel = `${skill.id}${skill.versionLabel}`
  const scriptHint = skill.scriptDir
    ? `可选：\`node ${skill.scriptDir}/scan-minimal.mjs <project>\`（Bash；与 Host Contract 对齐）`
    : '本设计 Skill 无 script/ 目录'

  let append = `

## 当前工作空间（CRITICAL）

cwd: \`${workspacePath}\`
所有 Write/Edit 必须在此目录内。\`workspace_path\` 参数请传此路径。

## Host Contract（平台，不可改）

落盘形状由平台 Host tools 保证，不是靠你手写目录：
1. **新建项目**必须先调 \`mcp__host__create_design_project\`（传入 workspace_path / project_name / pages）
2. 布局：\`{name}/{name}.design\` + \`pages/{slug}.html\`；page id = \`page-{slug}\`
3. 填页面用 Write/Edit；交付前调 \`mcp__host__validate_host_contract\`
4. 禁止：\`partials/\`、\`orchestration-summary.json\`、\`generation-tree.json\`
详见仓库 \`docs/host-contract.md\`。

## Skill（设计怎么做）

开始设计前用 Skill 工具加载 \`${skill.id}\`${skill.versionLabel ? `（${skill.versionLabel}）` : ''}；不要假设全文已在上下文中。
按 skill 原文执行设计哲学与流程；**不要**手写项目骨架绕过 create_design_project。
主 Agent 直写页面内容。若 skill 要求并行 review 而工具不可用，则在主 Agent **顺序**审查并修复。**禁止**用 Agent tool 派发 page-generator。
**禁止**加载其它设计 Skill。

## 创建自定义设计 Skill（skill-creator）

当用户要求「创建 / 写 / 封装一个设计 Skill」时（类似 /skill-creator）：
按仓库 \`docs/design-skill-authoring.md\` 执行：访谈 → 起草 → 声明 Host Contract → 自审 → \`mcp__host__install_design_skill\` → 告知 skillId 并提示在输入框旁选用。
**不要**让用户在 UI 里粘贴整份 SKILL.md。
`

  if (safeLib) {
    const libPath = join(getDesignLibrariesRoot(), safeLib)
    const libName = readLibraryDisplayName(safeLib, libPath)
    append += `

## 用户指定的设计系统（可选约束）

用户选定了设计系统「${libName}」。先读取该目录的 tokens / 品牌资产，再设计；不要修改该目录。

<referenced_design_library>
- intent: REFERENCE (read-only)
- name: ${libName}
- id: ${safeLib}
- path: ${libPath}
Read-only. Extract visual vocabulary into the project; do not modify this directory.
</referenced_design_library>`
  }

  append += `

## 可用工具

- Skill: \`${skillLabel}\`（按需加载全文 + references）
- mcp__host__create_design_project — Host tool：新建骨架（必用）
- mcp__host__validate_host_contract — Host tool：交付前自检
- mcp__host__install_design_skill — Host tool：安装自定义设计 Skill（skill-creator 落盘）
- mcp__design_agent__generate_image — 按需生图
- Read / Write / Edit / Bash / Glob / Grep
- TaskCreate / TaskUpdate / TaskGet / TaskList
- AskUserQuestion：仅当**当前设计 Skill**明确要求访谈/澄清时使用；Skill 未要求或信号已足则不要主动问

**禁止**使用 Agent tool 派发 page-generator / shell-generator。

## 路径

Skill 目录：\`${skill.dir}\`
${scriptHint}

## 完成条件

1. 经 create_design_project 建项（或已有合规项目）；validate_host_contract 无 error（失败则修完再验，勿跳过）
2. \`pages/*.html\` 有实质设计内容（HTML ready）
3. 按需跑 skill 内 review / polish-pass
4. 输出完成摘要（用户语言：caveats + next steps）
5. 当前选用的设计 Skill 指针见工作区 \`.da/active-skill.json\`（只读调试用）`

  return append
}

/** 主 Agent 可访问的额外目录 */
export function buildAdditionalDirectories(
  designLibrary?: string,
  designSkill?: ResolvedDesignSkill,
): string[] {
  const libsRoot = getDesignLibrariesRoot()
  const skill = designSkill ?? resolveDesignSkill(DEFAULT_DESIGN_SKILL_ID)
  const dirs: string[] = [skill.dir, libsRoot]
  const safeLib = sanitizeDesignLibraryId(designLibrary)
  if (safeLib) {
    dirs.push(join(libsRoot, safeLib))
  }
  return dirs
}
