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
  qualifiedDesignSkillName,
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

export function isDesignSkillAuthoringRequest(message: string): boolean {
  const text = message.trim()
  return /(?:创建|新建|制作|编写|封装)(?:一个|一套|新的)?(?:设计\s*)?skill\b/i.test(text)
    || /\b(?:create|write|build|package|install)\s+(?:a\s+|an\s+)?(?:design\s+)?skill\b/i.test(text)
}

/**
 * 主 Agent 追加内容：环境与约束摘要。完整 skill 正文走 Skill 工具加载。
 */
export function buildAppendPrompt(
  workspacePath: string,
  designLibrary?: string,
  designSkill?: ResolvedDesignSkill,
  allowSkillInstall = false,
): string {
  const safeLib = sanitizeDesignLibraryId(designLibrary)
  const skill = designSkill ?? resolveDesignSkill(DEFAULT_DESIGN_SKILL_ID)
  const skillToolName = qualifiedDesignSkillName(skill.id)

  let append = `

## Design Agent Runtime

cwd: \`${workspacePath}\`
当前设计 Skill：\`${skill.id}\`。

首先直接调用 Skill 工具加载 \`${skillToolName}\`。这个选择由会话确定，不要重新判断是否使用，也不要搜索 Skill 的安装位置或调试指针。

## 授权上下文

- 可读取：当前 session workspace、当前设计 Skill 明确引用的资料、用户选中的设计库。
- 可写入：仅当前 session workspace。
- 查找文件和内容优先使用 Read / Glob / Grep；必要时可用 Bash 的 \`ls\` 列出已授权目录，但不要用 find / grep / cat 绕过路径策略。
- 不要读取产品仓库源码、平台实现、项目级 \`CLAUDE.md\` 或未选中的 Skill。
- Skill 已给出资源或精确路径时直接读取，不要再次搜索安装位置或平台实现。

## 事实边界

- 用户输入、用户提供的素材和已授权设计库是业务事实来源。未提供的信息不是可自由补写的事实。
- 不要虚构日期、天气、地点、联系方式、品牌历史、用户量、奖项、评价、价格拆分、库存、物流/退款/支付承诺、服务时效、产品能力或运营流程。
- 缺少事实但不影响版式时，用中性文案完成结构，不增加具体承诺；缺失信息会实质改变设计时再用 AskUserQuestion。
- 只有输入完整且用户确实需要时才做业务数值推导，并让推导可核对。最终摘要不得把模型假设描述成“用户提供”或“严格按产品说明”。

`

  if (allowSkillInstall) {
    append += `

## 创建 Design Skill

用户明确要求创建 Design Skill。这不是页面生成任务，不要创建设计项目或产出 \`pages/*.html\`。

1. 直接读取当前 Skill，把它作为设计 Skill 结构与交付约束的参考；不要搜索其它 Skill 或平台源码。
2. 使用 AskUserQuestion 澄清目标场景、触发条件、设计原则、工作流、资源和完成标准。
3. 起草完整的 \`SKILL.md\` 和必要文本资源，只写设计领域知识、触发条件和工作流；不要复制项目目录、权限或 Host tool 协议。
4. 调用 \`mcp__host__install_design_skill\` 安装；不要要求用户在界面中粘贴完整 SKILL.md。

没有固定的前置工具次数限制；必要访谈和资料阅读应发生在安装前。`
  } else {
    append += `

## Host Contract（已直接提供，无需查找平台文档）

- 新建项目调用 \`mcp__host__create_design_project\`；不要手写 \`.design\` 或目录骨架。
- Host tool 会创建已存在的空 HTML 骨架，并返回每页的精确 \`htmlPath\`。
- Claude Code 对已有文件强制 read-before-write：首次 Write/Edit 前，必须先 Read 每个返回的 \`htmlPath\` 一次；不要用 Glob 猜路径。
- 只修改当前 workspace 中的页面与资源；禁止读写 \`.da\`。
- 交付前调用 \`mcp__host__validate_host_contract\`，按其结构化错误修复后重验。

## 设计与执行

1. 按当前 Skill 阅读必要资料；不要为了赶进度跳过 Skill 要求的 discovery。
2. 当 Skill 要求澄清，或缺失信息会实质改变设计时，使用 AskUserQuestion。问题解决前可以继续分析已知内容。
3. 编码前规划信息架构、页面关系、组件、状态、交互和响应式行为。规划要足以指导实现，但不要通过搜索平台源码来确认设计决策。
4. 页面范围和组件规划明确后，调用 \`mcp__host__create_design_project\` 创建骨架；不要手写宿主目录结构。
5. 对返回的每个 \`htmlPath\` 先 Read 一次，再由主 Agent Write/Edit 页面；先完成核心流程，再补齐必要状态和细节。
6. 交付前调用 \`mcp__host__validate_host_contract\`；失败则修复后重验。

自检只使用 Host tools、Read/Grep/Glob 或当前 Design Skill 提供的官方脚本。不要猜测 Bash 命令，也不要用 heredoc、\`python -c\`、\`node -e\` 临时编写校验器。

任务跟踪应与复杂度匹配：明确的单页、单轮任务直接完成，不要创建 TaskCreate/TaskUpdate 清单；只有多页面、长链路或确实需要向用户展示进度时才使用任务工具。

没有固定的前置工具次数限制。AskUserQuestion、必要的 Skill 资料读取和组件规划都可以发生在建项前；与当前设计无关的环境发现不可以。`
  }

  if (safeLib) {
    const libPath = join(getDesignLibrariesRoot(), safeLib)
    const libName = readLibraryDisplayName(safeLib, libPath)
    append += `

## 用户指定的设计系统

用户选定了设计系统「${libName}」。读取其 tokens 和品牌资产后再设计；该目录只读。

<referenced_design_library>
- intent: REFERENCE (read-only)
- name: ${libName}
- id: ${safeLib}
- path: ${libPath}
Read-only. Extract visual vocabulary into the project; do not modify this directory.
</referenced_design_library>`
  }

  append += allowSkillInstall ? `

## 完成条件

- 新 Skill 已通过 \`mcp__host__install_design_skill\` 安装。
- Skill 的触发范围、工作流和资源引用完整且一致，不包含平台运行时契约。
- 用用户语言告知 skillId、用途、限制以及如何在下一次设计会话中选用。` : `

## 完成条件

- \`pages/*.html\` 有实质设计内容，核心交互可用。
- Host Contract 校验无 error。
- 完成当前 Skill 要求的必要 review / polish pass。
- 用用户语言简洁总结结果、限制和下一步。`

  return append
}

/** 主 Agent 可访问的额外目录 */
export function buildAdditionalDirectories(
  designLibrary?: string,
  designSkill?: ResolvedDesignSkill,
): string[] {
  const skill = designSkill ?? resolveDesignSkill(DEFAULT_DESIGN_SKILL_ID)
  const dirs: string[] = [skill.dir]
  const safeLib = sanitizeDesignLibraryId(designLibrary)
  if (safeLib) {
    dirs.push(join(getDesignLibrariesRoot(), safeLib))
  }
  return dirs
}
