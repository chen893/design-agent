# 现役 Design Skills Diff 审查

> 审查时间：2026-08-09  
> Git 基线：`HEAD 5a3b54a`  
> Diff 范围：暂存区中 `skills/` 下的现役 Skill 变更  
> 明确排除：`skills/_archive/` 的全部删除

## 1. 执行摘要

本次范围内共有 6 个现役 Skill、25 个变更文件，合计新增 329 行、删除 2,102 行：

| Skill | 变更文件 | 新增 | 删除 | 总体判断 |
| --- | ---: | ---: | ---: | --- |
| `claude-design` | 16 | 226 | 1,771 | 大幅去除旧运行时耦合，方向合理；有 1 个确定的来源说明错误 |
| `design-prompts` | 3 | 44 | 312 | 主动删除固定品类到固定风格的硬编码，方向合理 |
| `design-taste-frontend` | 1 | 21 | 8 | 将无法由 Agent 自证的浏览器检查移到外部 QA，方向合理但术语需澄清 |
| `huashu-design` | 1 | 8 | 1 | 增加复杂任务 fallback，不是单用例硬编码 |
| `od-craft` | 1 | 8 | 1 | 增加密集产品任务 fallback，不是单用例硬编码 |
| `vercel-design` | 3 | 22 | 9 | `project-assets` 配置合理；主文件与品牌 reference 存在高风险冲突 |

结论：没有发现按某个 session ID、用户名、页面名、客户数据、固定日期或单条测试 Prompt
写入的直接单用例补丁。相反，`design-prompts` 明确删除了旧的
“SaaS -> ModernDark”“后台 -> ModernDark”等固定映射。

当前不建议不加修正就提交。至少应先处理以下两个确定问题：

1. `vercel-design` 的新 Host 资产规则与仍被强制读取的品牌 reference 相互矛盾。
2. `claude-design/SOURCE.txt` 仍声明已经删除的 `references/system-prompt.md`，并错误地把两个
   不同脚本的全部职责概括为由 Host validation 替代。

## 2. 风险结论

### P1：Vercel 主 Skill 与 reference 给出相反的资产指令

`skills/vercel-design/SKILL.md:18` 要求通过平台 project-resource metadata 使用 CSS，禁止 Agent
读取、复制、搜索、内联或重建资源；metadata 缺失时只允许降级并报告。

但 `skills/vercel-design/references/vercel-brand-guidelines.md:37` 仍要求：

- 从 Skill 位置解析 `assets/vercel-brand.css`；
- 运行时加载失败时复制资产或内联精确字节；
- 在 standalone HTML 中直接写 `assets/vercel-brand.css`；
- 按通用 Next.js、Tailwind、shadcn、React 19 等宿主分支处理。

该 reference 本身不在本次 diff 中，但主 Skill 的 Load Order 仍要求完整读取它，因此它是本次
变更后的有效运行合同。模型读取 reference 后很可能执行较晚出现的旧指令，重新 Glob
`project-assets`、尝试复制或内联不可读资源。仓库现有轨迹已经记录过这类无效 discovery：
`docs/skill-trajectory-observations.md:42` 和
`docs/chrome-devtools-serial-task-observations.md:440`。

这不是“Vercel 专属 CSS 路径不该存在”的问题。真正的问题是同一个 Skill 对同一资产同时给出
Host-owned 和 Agent-owned 两套互斥流程。应同步改写 reference 的 “Integrate with the caller's
project” 段，使其只描述品牌与 VBG API，不再描述资源发现、复制和宿主框架协议。

### P2：Claude Design 的来源说明已经悬空

`skills/claude-design/SOURCE.txt:2` 仍写着：

```text
references/system-prompt.md  <- claude/system-prompt.md
```

但该文件已在本次 diff 中删除。`SOURCE.txt:6` 又写成 “Host validation replaces the removed
local script workflow”，也不够准确：

- `scan-minimal.mjs` 主要做旧项目结构扫描，确实可由新 Host contract 的部分结构校验取代；
- `apply-theme-head.mjs` 还负责生成 HTML head、注入主题变量、字体和 CDN 依赖，这不是 Host
  validation 的职责。

运行时 snapshot 会排除 `SOURCE.txt`，所以这不会直接误导模型，但会误导维护者和来源审计。
应删除悬空映射，并分别说明“上游内容已内聚到 `SKILL.md`”与“旧脚本因运行时边界变化而移除”。

### P2：`Host QA` 容易被误解为已实现的自动验收

`design-taste-frontend`、`design-prompts`、`huashu-design`、`od-craft` 和 `vercel-design` 都新增了
Host QA 或类似表述。把不可执行的浏览器检查从 Agent 自检清单移走是正确的，也避免模型虚报
viewport、console、network 或键盘验证结果。

但当前权威文档 `docs/agent-runtime-technical-design.md:741` 明确区分外部浏览器证据，且
`docs/agent-runtime-technical-design.md:766` 说明浏览器验收仍是人工 DevTools 流程、尚未进入
Playwright CI。因而 “Host QA 在产物生成后验证” 容易让读者误以为 Host 自动执行了这些检查。

建议统一写成“平台外部/人工浏览器 QA；未执行时标记 pending”，除非未来真的增加自动 browser
verifier。这个问题是平台能力表述不精确，不是单用例硬编码。

### P3：固定 Skill 选择策略被复制进五个 Skill

五个 Skill 都新增了“始终保持本 Skill 被选中 / Keep this Skill selected”。这与当前平台的
single-selected-Skill、不可发现其它 Skill 的运行模式一致，也解决了旧“不适用就切换”的行为，
因此不是不恰当的业务硬编码。

不过它仍是平台不变量在可替换 Skill 内容中的重复。运行时本就只暴露选中的 Skill，这句话在
五处维护会增加漂移风险。更稳妥的边界是：平台上下文统一声明“不自动切换”，各 Skill 只保留
自身的 specialty fallback，例如如何降低 motion、提高 density 或保持三方向流程。

## 3. 判定口径

本审查使用以下分类，避免把所有固定值都叫作“硬编码”：

| 分类 | 例子 | 判定 |
| --- | --- | --- |
| 单用例补丁 | 固定 session、页面、用户、日期、测试输入或某一失败样本 | 不恰当 |
| 固定路由 | “SaaS 必选 ModernDark”、列表第一项永远胜出 | 通常不恰当 |
| 声明式资源配置 | Vercel CSS 的 source/path/href | 合理，属于 Skill manifest 数据 |
| 品牌专属规则 | Geist、VBG、Vercel 单色系统 | 合理，因为 Skill 本身就是 Vercel 专用 |
| 标准阈值 | WCAG 对比度、44px 触控目标 | 合理，来自通用质量标准 |
| 平台不变量 | Host-owned assets、selected Skill 不切换 | 合理但应尽量由平台集中表达 |
| 设计启发式 | 4/8px spacing、density/motion dials | 可讨论，但不是单用例补丁 |

## 4. `claude-design`

### 总体变化

原实现要求每次先读取 647 行 `references/system-prompt.md`，再由 14 个 procedural reference
继续触发工具、subagent、starter、verifier 和旧 Host 协议。本次把通用设计判断收敛进
`SKILL.md`，只在用户明确请求某类程序化任务时读取最小 reference，并删除运行时不可用的
system prompt 与脚本。

该方向是通用化和职责归位，不是针对某个失败案例写死。新主文件中的 WCAG 比率、16px 移动端
正文、44x44 触控目标、4/8px spacing 等固定数字属于标准或设计约束，不属于坏硬编码。

### 逐文件说明

| 文件 | 变更 | 判断 |
| --- | --- | --- |
| `SKILL.md` | 从 35 行入口改为 182 行自包含设计方法；新增 runtime boundary、核心工作流、内容/审美/布局/响应式/a11y/交互质量门和显式 reference router | 合理。去掉每次加载完整上游 prompt 和自动链式触发；无单用例常量 |
| `SOURCE.txt` | 把本地脚本说明改为 Host validation 替代 | 有缺陷。仍引用已删除 system prompt，且“替代全部脚本流程”不准确 |
| `references/UPSTREAM-README.md` | 删除 143 行上游 README 快照 | 合理。运行时不需要第二份入口；上游 URL 仍可保留在来源说明中 |
| `references/system-prompt.md` | 删除 647 行上游完整 system prompt | 合理。核心通用规则已经内聚到主文件，避免重复加载和旧运行时指令污染 |
| `script/apply-theme-head.mjs` | 删除 591 行旧 HTML head/theme/font/CDN 生成脚本 | 与当前禁用脚本、Host-owned scaffold 边界一致；但不能声称其所有功能都由 validator 取代 |
| `script/scan-minimal.mjs` | 删除 289 行旧 `.design`/HTML/assets 结构扫描 | 合理。大部分结构职责已进入 Host contract/scanner；不再让 Agent 运行 bundled script |
| `references/skills/accessibility-audit.md` | 四个并行 agent 改成同一流程的四个 review area，再统一去重修复 | 合理。保留覆盖面，去除不可保证的 subagent 工具依赖 |
| `references/skills/component-extract.md` | 将“读完整项目并强制写 inventory 文件”改为只使用授权上下文、按用户要求呈现 | 合理。减少越权 discovery 和多余过程文档 |
| `references/skills/design-system-extract.md` | 只允许从当前任务明确提供或授权的材料抽取 tokens | 合理的权限边界，不是某个代码库特例 |
| `references/skills/discovery-questions.md` | 移除 `questions_v2` 专属协议、结束 turn 约定和固定设备 frame 说法，改为通用的一轮结构化问题 | 合理。解除对不存在工具的硬耦合 |
| `references/skills/frontend-aesthetic-direction.md` | 不再主动搜索额外上下文；不再把设计推理写入源码 comment 和可见页面，改为向用户简要说明 | 合理。示例 hex 仅用于展示输出格式，不是强制 palette |
| `references/skills/hierarchy-rhythm-review.md` | 两个并行 agent 改为两个 review lens，并由当前流程统一修复 | 合理。去除 subagent 依赖 |
| `references/skills/make-a-deck.md` | 移除 `copy_starter_component/deck_stage.js` 和 verifier subagent；改为自包含 deck shell | 合理。保留比例、导航、打印等行为要求，不绑定旧 starter |
| `references/skills/make-a-prototype.md` | `device frame` 改为 `target device`；明确普通产品页设备壳由 preview Host 绘制 | 合理，且与 `preview.frame=host` 合同一致；这是平台适配，不是单页面补丁 |
| `references/skills/make-tweakable.md` | 删除 `postMessage` edit-mode 私有消息、注释 marker 和 Host 回写协议，改为页内控制器与可选 `localStorage` | 合理。仓库现役代码已无这些旧消息协议；本地存储是可选实现而非强制业务值 |
| `references/skills/polish-pass.md` | 四个并行 agent 改为四个 review lens，继续统一分级、去重和修复 | 合理。去除 subagent 依赖而不降低审查维度 |

未修改的 `ai-slop-check.md`、`generate-variations.md`、`interaction-states-pass.md` 和
`wireframe.md` 不属于本次 diff。

### 结论

没有不恰当的单用例硬编码。主要问题是 `SOURCE.txt` 未同步；其次，部分子 reference 仍使用
“invoke 另一个 procedural skill”的旧措辞，但主文件已经明确“reference 不触发 reference”，
属于低风险残留，可在后续统一措辞。

## 5. `design-prompts`

### 逐文件说明

| 文件 | 变更 | 判断 |
| --- | --- | --- |
| `SKILL.md` | 删除默认品类映射和手写别名表；改为读取 catalog 元数据，生成 2-4 个候选并做支持/冲突信号比较 | 明确消除硬编码。比“取第一项”更稳健 |
| `selection-guide.md` | 删除固定决策树、15 个产品映射、明暗速查、气质词速查和固定禁选表；改为任务合同、候选、冲突淘汰和无精确匹配 fallback | 合理。把品类从路由键降为弱证据 |
| `styles-mapping.json` | 保留 32 个风格自身的 `id/name/file/category/keywords/vibe/bestFor`；删除 12 个聚合 categories、17 个 intent mappings 和 15 个产品 recommendations | 合理。删除派生且会诱导固定首选的索引，保留领域 catalog 数据 |

### 是否存在硬编码

这组变更的主要目的就是删除不恰当硬编码。保留下来的 32 个风格元数据是 Skill 的领域数据，
不是针对某个用户请求的补丁。代价是每次未点名风格时需要读取并比较完整 catalog，context 成本
高于旧的最小读取路径，但这是质量与 token 成本的显式取舍，不是正确性问题。

## 6. `design-taste-frontend`

仅修改 `SKILL.md`：

- description 不再把密集 dashboard、数据表和多步骤流程判为完全不适用，而是进入任务优先
  fallback；
- CDN 检查拆成 Agent 可做的发行说明/版本/许可检查，与外部浏览器 QA 才能证明的 URL、
  Content-Type、CORS、模块解析；
- 交付检查从“声称桌面和 390px 已验证”改为源码层窄屏/reduced-motion/静态降级检查；
- 新增复杂产品的低 variance、低 motion、高 density fallback。

这不是单一 dashboard 用例补丁，而是对整类高密度任务定义连续退化策略。旧的 390px 精确案例
反而被删除。风险只在 `Host 浏览器 QA` 命名可能暗示平台自动执行；实际应标记为外部人工证据。

## 7. `huashu-design`

仅修改 `SKILL.md`：description 删除“生产级 Web App/需后端系统不适用”，增加复杂产品流程的
任务优先降级；正文新增 specialty fallback，要求三方向只比较信息架构、密度、状态与关键操作，
选定后只实现当前 HTML 环境能诚实承载的路径。

这不是特定 App 的硬编码，而是保持当前 Skill 方法时的范围扩展。需要注意，原有“所有新视觉
必须三方向”的硬门没有在本次 diff 中新增；本次 fallback 反而限制它不要把复杂产品误做成
marketing 展示页。

## 8. `od-craft`

仅修改 `SKILL.md`：description 增加 dense workflow；正文新增 specialty fallback，遇到密集后台、
复杂表格或多步骤任务时降低 variance/motion、提高 density，并优先扫描、比较、批量操作、状态和
错误恢复。

这是按任务属性调整现有 design dials 的通用策略，不包含某个后台页面、字段或数据结构的固定
分支。`Host QA` 术语问题与上一节相同。

## 9. `vercel-design`

### 逐文件说明

| 文件 | 变更 | 判断 |
| --- | --- | --- |
| `SKILL.md` | frontmatter 新增 `project-assets` source/path/href；Load Order 改为使用平台资源 metadata；删除具体 Host tool 名和 `installedAssets` 字段依赖；新增源码检查、QA 边界和 specialty fallback | 主方向合理。manifest 中固定 CSS 路径是声明式品牌资产配置，不是坏硬编码 |
| `SOURCE.txt` | 本地 CSS 来源路径从 `assets/` 改为 `project-assets/`，注明由 Host 安装 | 合理，与新 manifest 和源码目录一致 |
| `assets/vercel-brand.css` -> `project-assets/vercel-brand.css` | 100% rename，字节未变 | 合理。让 Host 安装不可被 Agent 读取/改写的品牌基础文件 |

frontmatter 的精确值：

```yaml
project-assets:
  - source: project-assets/vercel-brand.css
    path: assets/vercel-brand.css
    href: ../assets/vercel-brand.css
```

是当前通用 `ProjectAssetSchema` 的一条数据记录；`packages/agent-core/test/design-skills.test.ts`
和 `packages/agent-core/test/host-contract.test.ts` 已按通用机制验证 source、目标 path、页面 href、
隔离和安装行为。它虽然“固定”，但固定的是这个品牌 Skill 自己拥有的资产，不应归类为单用例
硬编码。

真正需要阻断提交的是前述未同步 reference。只改主文件不足以消除旧资产 discovery/copy 指令。

## 10. 建议的提交前动作

按优先级建议：

1. 改写 `skills/vercel-design/references/vercel-brand-guidelines.md` 的资源与宿主集成段，只保留
   品牌/VBG 设计规则，统一服从 manifest metadata。
2. 修正 `skills/claude-design/SOURCE.txt`：删除已不存在的 system-prompt 映射，并准确说明两个
   脚本为何移除。
3. 将五个 Skill 的 `Host QA` 统一改成“平台外部/人工浏览器 QA”，明确 pending 不等于已执行。
4. 可选：把“selected Skill 不自动切换”集中到 runtime task context；各 Skill 仅保留自身 fallback。
5. 增加一个轻量静态一致性测试：校验 Skill 正文引用的相对路径存在，并扫描 reference 中与
   `project-assets` 隔离合同冲突的 read/copy/inline 指令。

## 11. 最终判断

本次现役 Skill diff 的主体不是为单一失败用例打补丁，而是在做三类通用收敛：

1. 删除旧 Host/tool/subagent/script 耦合；
2. 将无法由 Agent 证明的浏览器验收移到外部证据；
3. 删除固定场景路由，给 specialty Skill 增加任务优先 fallback。

其中 `design-prompts` 是明确的“去硬编码”；Vercel 的精确品牌资产配置属于合理声明式配置。
当前主要风险来自迁移不完整：主 Skill 已切换到新平台合同，但旧 reference 和来源说明没有全部
同步。修复这两处后，整体变更可以被视为通用架构调整，而不是针对某个特定用例的不恰当修改。
