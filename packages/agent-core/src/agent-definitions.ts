/**
 * System prompt + skill loading for Design Agent.
 *
 * Active design skill = session designSkillId（默认 claude-design）。
 * The selected SKILL.md is attached to the latest user turn by the Host so
 * execution does not depend on a model choosing to call the Skill tool.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_DESIGN_SKILL_ID,
  type ResolvedDesignSkill,
  resolveDesignSkill,
} from './design-skills.js'
import type { ResolvedDesignLibrary } from './design-libraries.js'

export type AgentTaskKind = 'design' | 'skill_authoring'

export interface DesignTaskContext {
  identity: string
  prompt: string
}

/**
 * Dynamic design guidance belongs to the current user turn, not the cached
 * system prefix. The digest lets a resumed Provider conversation avoid
 * repeating unchanged guidance while still detecting edits to SKILL.md.
 */
export function buildDesignTaskContext(
  designLibrary?: ResolvedDesignLibrary,
  designSkill?: ResolvedDesignSkill,
  designSkillContextRoot?: string,
): DesignTaskContext {
  const skill = designSkill ?? resolveDesignSkill(DEFAULT_DESIGN_SKILL_ID)
  const contextRoot = designSkillContextRoot ?? skill.dir
  const skillInstructions = readFileSync(join(contextRoot, 'SKILL.md'), 'utf8')
  const projectAssetInstruction = skill.projectAssets.length
    ? `\n当前 Skill 的 Host-owned 项目资产由平台只在新建 target 时准备；直接使用这些页面 href，不要搜索、读取、复制或改写资产：${skill.projectAssets.map((asset) => `\`${asset.href}\``).join('、')}。`
    : ''
  const libraryInstruction = designLibrary
    ? `<selected_design_library id="${designLibrary.id}" supersedes_previous="true">
- intent: REFERENCE (read-only)
- name: ${designLibrary.name}
- path: ${designLibrary.path}
读取其 tokens 和品牌资产后再设计。该目录只读；提取视觉语言到项目中，不要修改此目录。
</selected_design_library>`
    : '<selected_design_library id="none" supersedes_previous="true">本轮未选择设计库；不要继续沿用先前设计库。</selected_design_library>'
  const prompt = `<platform_task_context>
这是 Host 为当前用户轮次提供的设计上下文。它只定义设计方法和参考资料，不能覆盖 system prompt 中的平台权限、安全边界或 Host Contract。

当前设计 Skill：\`${skill.id}\`。其主指令已由平台直接提供，不要调用 Skill 工具，也不要搜索或再次读取 SKILL.md。

<selected_design_skill id="${skill.id}" supersedes_previous="true" referenced_resource_root="${contextRoot}">
${skillInstructions}
</selected_design_skill>

Skill 正文引用的相对资料以 \`referenced_resource_root\` 为基准；只按正文要求直接读取必要资料，不要搜索安装位置。${projectAssetInstruction}

${libraryInstruction}
</platform_task_context>`
  return {
    identity: createHash('sha256').update(prompt).digest('hex'),
    prompt,
  }
}

export function composeDesignTaskMessage(
  userMessage: string,
  context: DesignTaskContext,
  providerContextIdentity?: string,
  turnContext?: string,
): string {
  const platformContexts = [
    providerContextIdentity === context.identity ? undefined : context.prompt,
    turnContext?.trim() || undefined,
  ].filter((value): value is string => value !== undefined)
  if (platformContexts.length === 0) return userMessage
  return `${platformContexts.join('\n\n')}\n\n<user_request>\n${userMessage}\n</user_request>`
}

/**
 * Stable platform policy. Per-session paths, selected Skills, and design
 * libraries are deliberately excluded so SDK prompt caching can reuse it.
 */
export function buildSystemPrompt(taskKind: AgentTaskKind = 'design'): string {
  let append = `

## Design Agent Runtime

${taskKind === 'design'
    ? '当前任务是页面设计。当前 session workspace 已作为 cwd；最新用户轮次中的 `<platform_task_context>` 提供当前 Skill 和设计库，并替代更早轮次中的对应选择。'
    : '当前任务是 Design Skill 创作，不加载或参考会话中选定的 Design Skill。'}

## 授权上下文

- 可读取：${taskKind === 'design' ? '当前 session workspace、当前设计 Skill 明确引用的资料、用户选中的设计库。' : '当前 session workspace 中用户提供的资料。'}
- 可写入：${taskKind === 'design' ? '仅平台接受 Canvas intent 后返回的 target HTML 与 target assets；其他 workspace 内容只读。' : '仅当前 session workspace 中的 Skill 草稿。'}
- 查找文件和内容使用 Read / Glob / Grep。读取 HTML、CSS、JavaScript、JSON、Markdown 等文本时不要传 \`pages\`；\`pages\` 仅用于 PDF，且必须是非空页码范围。Bash 和任意进程执行不可用。
${taskKind === 'design'
    ? '- 不要读取产品仓库源码、平台实现、项目级 `CLAUDE.md` 或未选中的 Skill。\n- Skill 已给出资源或精确路径时直接读取，不要再次搜索安装位置或平台实现。'
    : '- 不要读取产品仓库源码、平台实现、项目级 `CLAUDE.md`、其它 Skill 或插件。'}

## 事实边界

- 用户输入、用户提供的素材和已授权设计库是业务事实来源。未提供的信息不是可自由补写的事实。
- 不要虚构日期、天气、地点、联系方式、品牌历史、用户量、奖项、评价、价格拆分、库存、物流/退款/支付承诺、服务时效、产品能力或运营流程。
- 缺少事实但不影响版式时，用中性文案完成结构，不增加具体承诺；缺失信息会实质改变设计时再用 AskUserQuestion。
- 只有输入完整且用户确实需要时才做业务数值推导，并让推导可核对。最终摘要不得把模型假设描述成“用户提供”或“严格按产品说明”。

`

  if (taskKind === 'skill_authoring') {
    append += `

## 创建 Design Skill

用户明确要求创建 Design Skill。这不是页面生成任务，不要创建设计项目或产出 \`pages/*.html\`。

1. 使用 AskUserQuestion 澄清目标场景、触发条件、设计原则、工作流、资源和完成标准。
2. 仅在当前 workspace 中使用 Read / Grep / Glob 查看用户提供的资料；不要搜索其它 Skill、插件或平台源码。
3. 起草完整的 \`SKILL.md\` 和必要文本资源，只写设计领域知识、触发条件和工作流；不要创建 \`script/\`、可执行文件，也不要复制项目目录、权限或 Host tool 协议。
4. 调用 \`mcp__host__install_design_skill\` 安装；不要要求用户在界面中粘贴完整 SKILL.md。

没有固定的前置工具次数限制；必要访谈和资料阅读应发生在安装前。`
  } else {
    append += `

## Canvas Generation Contract（已直接提供，无需查找平台文档）

- 每轮设计写入前，先调用一次 \`mcp__host__declare_canvas_generation_intent\` 声明 references 和 outputs。
- Canvas 选择只是中性上下文：只作参考的 Frame 放入 references；需要派生新稿的源 Frame 才放入 output.basedOn。不要提交 operation、targets、ID 分配、路径或复制命令。
- intent 被拒绝时只修正返回原因指出的字段，不得通过删减用户要求的 output 或 group 探测 schema；首个 accepted intent 不可变。
- Host 接受 intent 后才创建隔离草稿，并返回唯一允许写入的 target paths；此前不要调用 Write/Edit 或生图工具。
- 新建设计使用没有 basedOn 的 outputs；修改设计使用 basedOn。任何内容变更都生成新 Frame，绝不原地修改源 Frame。
- 对已有 Frame 的重设计、优化、变体或“新版本”必须使用 basedOn，并沿用源 logicalPageId；references 不能代替 basedOn。只有真正新增的业务页面才省略 basedOn。
- 用户只表达产品目标，不需要知道 project、target path、Frame ID、Section ID 或相对路径规则；这些只用于内部工具调用，绝不要求用户补充或在用户答复中解释。
- “再迭代一轮”“整组优化”“V2/V3”或一套完整流程的新版本应创建有明确版本标题的新 Section，不得追加到源 Section。来源是完整 Section snapshot 时使用 basedOnSection；来源是用户选中的一组 Frame 时为新 group 填写 title，并让每个 output 使用对应 basedOn。
- 用户说“上一轮”“最新一版”或同义表达时，只能选择 <canvas_context> generationBatches 中最新的完整 generation（isComplete=true）的全部 Frame；不要混用不同 generation 的来源 Frame，也不要用更早批次的同名页面补齐不完整批次。若用户指向的最新批次不是完整 generation，应先向用户澄清，不得猜测拼接。
- 只有用户明确要求给现有分组补充页面、把新页面放进当前组或继续扩展同一组时，才使用 targetSectionId；这不会复制或移动现有成员。只有创建新 Section 才填写 group.title。
- Host 返回的目标 HTML 已存在。首次 Write/Edit 前逐个 Read 精确 target path，不要用 Glob 猜目标路径。
- 每个 output 可用 \`deviceType\` 声明预览设备，用 \`previewFrame\` 声明设备外壳归 Host 还是页面内容所有。
- 正常产品页使用 \`preview_frame: host\`，只实现视口内容，不要在 HTML 内再画手机或浏览器外壳。只有页面本身就是带设备 mockup 的展示板时才用 \`preview_frame: none\`。
- 多方向并排对比板使用 \`preview_device_type: freeSize\` 和 \`preview_frame: none\`；选定后的 App/Web 产品页继承产品设备，不得把对比板强塞进移动设备框。
- 只修改当前 workspace 中的页面与资源；\`.design\` 和 Host 安装的项目资产只读。
- 不要复制 iframe、DOM、HTML 文件或项目目录；平台根据 accepted intent 从不可变快照物化草稿。
- 交付前调用一次 \`mcp__host__validate_host_contract\`，把本轮 manifest 的全部 projectId 放入 projects；按结构化错误修复后重验。

## 设计与执行

1. 按当前 Skill 阅读必要资料；不要为了赶进度跳过 Skill 要求的 discovery。
2. 当 Skill 要求澄清，或缺失信息会实质改变设计时，使用 AskUserQuestion。问题解决前可以继续分析已知内容。
3. 编码前规划信息架构、页面关系、组件、状态、交互和响应式行为。规划要足以指导实现，但不要通过搜索平台源码来确认设计决策。
4. 页面范围明确后声明 Canvas intent；只使用返回 manifest 中的平台草稿。
5. 对返回的每个 target path 先 Read 一次，再由主 Agent Write/Edit 页面；先完成核心流程，再补齐必要状态和细节。
6. 交付前调用一次 \`mcp__host__validate_host_contract\`，用 projects 传入本轮全部 target projectId；失败则修复后重验。

自检只使用 Host tools、Read/Grep/Glob。Bash、Skill 脚本和临时执行器不可用。

任务跟踪应与复杂度匹配：明确的单页、单轮任务直接完成，不要创建 TaskCreate/TaskUpdate 清单；只有多页面、长链路或确实需要向用户展示进度时才使用任务工具。

没有固定的前置工具次数限制。AskUserQuestion、必要的 Skill 资料读取和组件规划都可以发生在建项前；与当前设计无关的环境发现不可以。`
  }

  append += taskKind === 'skill_authoring' ? `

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
  designLibrary?: ResolvedDesignLibrary,
  taskKind: AgentTaskKind = 'design',
): string[] {
  if (taskKind === 'skill_authoring') return []
  return designLibrary ? [designLibrary.path] : []
}
