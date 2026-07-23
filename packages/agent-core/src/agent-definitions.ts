/**
 * System prompt + skill loading for Design Agent.
 *
 * Active design skill = latest skills/solo-prototype@* (scanned at boot).
 * SDK discovers it via `.claude/skills/solo-prototype` → that version. No page/shell sub-agents.
 * Full SKILL.md is NOT inlined.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import {
  SOLO_PROTOTYPE_SKILL_DIR,
  SOLO_PROTOTYPE_VERSION,
  PROTOTYPE_SCRIPT_DIR,
  getDesignLibrariesRoot,
} from './paths.js'

/**
 * @deprecated Skill 全文由 SDK Skill 工具按需加载；勿再 append 进 system prompt。
 * 保留仅供调试 / 兼容旧调用。
 */
export function loadSkillMdContent(): string {
  const protoPath = join(SOLO_PROTOTYPE_SKILL_DIR, 'SKILL.md')
  if (existsSync(protoPath)) {
    return readFileSync(protoPath, 'utf-8')
  }
  console.warn('[agent] solo-prototype SKILL.md not found at', protoPath)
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
 * 主 Agent 追加内容：环境与约束摘要。完整 skill 正文走 Skill 工具加载。
 */
export function buildAppendPrompt(workspacePath: string, designLibrary?: string): string {
  const safeLib = sanitizeDesignLibraryId(designLibrary)

  let append = `

## 当前工作空间（CRITICAL）

cwd: \`${workspacePath}\`
所有 Write/Edit 必须在此目录内。

## Skill（唯一）

开始设计前先用 Skill 工具加载 \`solo-prototype\`（@${SOLO_PROTOTYPE_VERSION}；不要假设全文已在上下文中）。

本版本是 **Claude Design**（\`references/system-prompt.md\` + \`references/skills/\`）。按 skill 原文执行设计哲学与程序化流程；**不要**套用旧版 solo-prototype 的 Tailwind-only / apply-theme-head 工作流。

画布布局（唯一宿主约束，见 skill 内 \`file-specs/design-minimal.md\`）：
1. 项目目录：\`{name}/{name}.design\` + \`pages/{slug}.html\`（\`assets/\`、\`colors_and_type.css\` 可选）
2. 每个页面登记进 \`.design\` 的 \`data[]\`（\`htmlSrc: pages/{slug}.html\`）
3. HTML/CSS/JS/SVG 按 Claude Design 产出；相对资源可用 \`<link>\` / \`<img src>\`（预览会注入 base）

主 Agent 直写文件。若 skill 要求并行 review/verifier agent 而工具不可用，则在主 Agent **顺序**执行同等审查并修复。**禁止**用 Agent tool 派发 page-generator。
`

  if (safeLib) {
    const libPath = join(getDesignLibrariesRoot(), safeLib)
    const libName = readLibraryDisplayName(safeLib, libPath)
    append += `

## 用户指定的设计系统（可选约束）

用户选定了设计系统「${libName}」。按 Claude Design：先读取该目录的 tokens / 品牌资产（可走 \`design-system-extract\`），再设计；不要修改该目录。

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

- Skill: \`solo-prototype\`（@${SOLO_PROTOTYPE_VERSION}，按需加载全文 + references）
- Read / Write / Edit / Bash / Glob / Grep
- TaskCreate / TaskUpdate / TaskGet / TaskList
- AskUserQuestion: 按 Claude Design \`discovery-questions\`（新建/含糊时）；用户喊停或信号已足则跳过；已有项目小改默认不问
- mcp__design_agent__generate_image: 按需生成图片（默认可不用）

**禁止**使用 Agent tool 派发 page-generator / shell-generator。

## 路径

Skill 目录：\`${SOLO_PROTOTYPE_SKILL_DIR}\`
可选结构扫描：\`node ${PROTOTYPE_SCRIPT_DIR}/scan-minimal.mjs <project>\`（Bash only，勿 Read 源码；非设计质量闸门）

## 完成条件

1. 项目符合 \`file-specs/design-minimal.md\` 布局，\`.design\` 已登记各页
2. \`pages/*.html\` 有实质设计内容（按 Claude Design）
3. 交付前按需跑 review skills / \`polish-pass\`
4. 输出完成摘要（用户语言：caveats + next steps）`

  return append
}

/** 主 Agent 可访问的额外目录 */
export function buildAdditionalDirectories(designLibrary?: string): string[] {
  const libsRoot = getDesignLibrariesRoot()
  const dirs: string[] = [SOLO_PROTOTYPE_SKILL_DIR, libsRoot]
  const safeLib = sanitizeDesignLibraryId(designLibrary)
  if (safeLib) {
    dirs.push(join(libsRoot, safeLib))
  }
  return dirs
}
