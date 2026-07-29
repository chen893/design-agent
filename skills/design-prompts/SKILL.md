---
name: design-prompts
description: Autonomously selects and applies a distinctive design style from the designprompts.dev catalog (32 production-ready systems). Use when building, designing, restyling, or prototyping frontend UI, landing pages, dashboards, or visual systems — especially when the user did not name a style. Trigger on UI/UX, frontend, landing page, prototype, 设计风格, 视觉风格.
---

# design-prompts（自主选型）

基于 [designprompts.dev](https://www.designprompts.dev/) 的设计系统库。**人不手动挑风格；agent 根据产品语境自主选定一套，读完整 prompt，再按该系统实现。**

## Host Contract（平台，不可改）

遵守 **Host Contract**（`docs/host-contract.md`）：

1. **新建项目**必须先调 `mcp__host__create_design_project`
2. 布局：`{name}/{name}.design` + `pages/{slug}.html`（见 `file-specs/design-minimal.md`）
3. 交付前 `mcp__host__validate_host_contract`
4. 主 Agent 直写；禁止 Sub-Agent page-generator / 旁路骨架

选型与视觉实现服从本 skill；落盘形状永远服从 Host Contract。

## 硬性规则

1. **禁止向用户征询风格**（除非用户明确说「给我几个选项」或点名某风格）。
2. **选定后必须先 Read 完整** `prompts/<File>.md`，再写代码；禁止只凭风格名臆造 token。
3. **一次只用一套风格**，全项目保持一致。
4. 用户点名风格 → 映射到对应文件，仍要 Read 全文。
5. 选定后用**一行**告知：`选用设计风格：<Name>（理由：…）`，然后直接实现。

## 工作流

### 1. 抽取选型信号

| 信号 | 例子 |
|------|------|
| 产品类型 | SaaS、电商、作品集、仪表盘、教育、加密、健康、开发者工具 |
| 受众/气质 | 企业、年轻、高端、趣味、极简、编辑向 |
| 明暗偏好 | dark / 夜间 → 优先 Dark 系 |
| 形态 | 落地页、后台、移动 App、文档站 |

### 2. 自主选型（按优先级）

查 `styles-mapping.json` 与 `selection-guide.md`。

1. 用户点名 → 映射（见下方别名）
2. 产品类型命中 `recommendations`
3. 气质词命中 `userIntentToStyle`
4. 仍模糊时用默认启发式（勿追问）：

| 情境 | 默认风格 |
|------|----------|
| 通用 SaaS / 工具落地页 | `ModernDark.md` |
| 企业后台 / B2B | `Enterprise.md` |
| 消费级移动工具 | `Saas.md` 或 `Material.md` |
| 作品集 / 创意品牌 | `Neo-brutalism.md` 或 `Swiss.md` |
| 阅读 / 内容 / 文档 | `HumanistLiterary.md` 或 `Newsprint.md` |
| 开发者 CLI / infra | `TerminalCLI.md` |
| 健康 / 自然 | `Botanical.md` |
| 加密 / Web3 | `Web3.md` |

### 3. 建项 → 加载风格 → 落地

1. 需要新项目时：`mcp__host__create_design_project`
2. `Read prompts/<File>.md`
3. 内化 Design Philosophy + Visual Signatures；抽出 tokens → CSS 变量（可用 `colors_and_type.css`）
4. 按 Component patterns 实现；落实 **Bold Factor**；避开 **Anti-Patterns**
5. 写入 `pages/*.html`；交付前 `validate_host_contract`

### 4. 与品牌/库协作

已有 design system 或用户选定设计库 → 用选定风格**强化气质**，冲突时以品牌/库为准，风格作表达层。

## 常见别名 → 文件

| 用户说法 | 文件 |
|----------|------|
| brutalist, neo-brutalism, 新粗野 | `Neo-brutalism.md` |
| modern dark, linear, vercel-like | `ModernDark.md` |
| swiss, international typographic | `Swiss.md` |
| material, material you | `Material.md` |
| terminal, CLI, hacker | `TerminalCLI.md` |
| cyberpunk, neon | `Cyberpunk.md` |
| saas, startup clean | `Saas.md` |
| newspaper, editorial print | `Newsprint.md` |
| clay, claymorphism | `Claymorphism.md` |
| neumorphic, soft UI | `Neumorphism.md` |

完整索引见 `prompts/` 与 `styles-mapping.json`。

## 质量标准

- 一眼能认出选定风格（Bold Factor 到位），不是通用 AI 紫白渐变
- Token 集中管理；可访问性不降级；响应式可用
