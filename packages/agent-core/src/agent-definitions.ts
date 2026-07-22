/**
 * System prompt + skill loading for Design Agent.
 *
 * solo-prototype is the only design skill. No page/shell sub-agents.
 * Full SKILL.md is NOT inlined — SDK discovers it via `.claude/skills/solo-prototype` symlink.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import {
  SOLO_PROTOTYPE_SKILL_DIR,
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

开始设计前先用 Skill 工具加载 \`solo-prototype\`（不要假设全文已在上下文中）。
主 Agent 直写；**禁止** Sub-Agent / Agent tool 生成页面。

设计资源契约（摘要）：
1. 写 \`colors_and_type.css\`（**无前缀** token：\`--primary\` / \`--background\` / \`--primary-foreground\` + 系统字体）
2. \`node ${PROTOTYPE_SCRIPT_DIR}/apply-theme-head.mjs <css绝对或项目内路径> <html> …\` 生成/刷新 head
   - **必须**把脚本路径写成完整字面量（如上，直接照抄）；**禁止** \`SKILL=…; node $SKILL\` / \`SKILL_SCRIPT=… && node $SKILL_SCRIPT\`
   - CSS/HTML 路径相对 cwd 或绝对均可，但必须指向项目目录内真实文件
   - **禁止** Read/Grep \`*.mjs\` 源码——直接 Bash，失败看 stderr
3. 只编辑 \`<main>\`：Tailwind 布局 + CSS 变量 / 语义色类 + Lucide
4. \`node ${PROTOTYPE_SCRIPT_DIR}/scan-minimal.mjs\` 校验后交付

**禁止** \`<link rel="stylesheet" href="colors_and_type.css">\`（必须内联）。
**禁止** Tailwind 调色盘色与大段自创 CSS 组件框架。
**禁止** \`node -e\`；校验只用 scan-minimal。
**禁止** 为「修 prefix」反复重写 CSS 成 \`--brand-*\`——无前缀骨架即可。
`

  if (safeLib) {
    const libPath = join(getDesignLibrariesRoot(), safeLib)
    const libName = readLibraryDisplayName(safeLib, libPath)
    append += `

## 用户指定的设计系统（可选约束）

用户选定了设计系统「${libName}」。在 solo-prototype 流程下：从该目录读取 colors_and_type.css / tokens 作为配色与字体约束写入项目 \`colors_and_type.css\`，仍用 apply-theme-head 内联；不要启用 Sub-Agent 或 Library 组件契约流水线。

<referenced_design_library>
- intent: REFERENCE (read-only)
- name: ${libName}
- id: ${safeLib}
- path: ${libPath}
Read-only. Copy token inspiration into the project colors_and_type.css; do not modify this directory.
</referenced_design_library>`
  }

  append += `

## 可用工具

- Skill: \`solo-prototype\`（按需加载全文）
- Read / Write / Edit / Bash / Glob / Grep
- TaskCreate / TaskUpdate / TaskGet / TaskList
- AskUserQuestion: 风格选择（最多一次）
- mcp__design_agent__generate_image: 按需生成图片（默认可不用）

**禁止**使用 Agent tool 派发 page-generator / shell-generator。

## 官方脚本（Bash only — 勿 Read 源码）

Skill 目录：\`${SOLO_PROTOTYPE_SKILL_DIR}\`
脚本目录：\`${PROTOTYPE_SCRIPT_DIR}\`

照抄下面两行（路径已是绝对字面量）：

- \`node ${PROTOTYPE_SCRIPT_DIR}/apply-theme-head.mjs …\`
- \`node ${PROTOTYPE_SCRIPT_DIR}/scan-minimal.mjs …\`

**禁止** \`node -e\` / 其它随意 \`.mjs\` / Read 上述脚本源码 / 用 shell 变量拼脚本路径。

## 完成条件

1. 各页 \`theme-vars\` + Tailwind + Lucide 已就位（apply-theme-head）
2. \`<main>\` 有实质内容
3. scan-minimal.mjs 通过
4. 输出完成摘要（用户语言）`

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
