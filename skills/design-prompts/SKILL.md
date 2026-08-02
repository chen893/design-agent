---
name: design-prompts
description: Autonomously selects and applies a distinctive design style from the designprompts.dev catalog (32 production-ready systems). Use when building, designing, restyling, or prototyping frontend UI, landing pages, dashboards, or visual systems — especially when the user did not name a style. Trigger on UI/UX, frontend, landing page, prototype, 设计风格, 视觉风格.
---

# design-prompts（自主选型）

基于 [designprompts.dev](https://www.designprompts.dev/) 的设计系统库。**人不手动挑风格；agent 根据产品语境自主选定一套，读完整 prompt，再按该系统实现。**

## 硬性规则

1. **禁止向用户征询风格**（除非用户明确说「给我几个选项」或点名某风格）。
2. **选定后必须先 Read 完整** `prompts/<File>.md`，再写代码；禁止只凭风格名臆造 token。
3. **一次只用一套风格**，全项目保持一致。
4. 用户点名风格 → 映射到对应文件，仍要 Read 全文。
5. 选定后用**一行**告知：`选用设计风格：<Name>（理由：…）`，然后直接实现。
6. **最小读取**：只加载完成当前选型所需的资料。SKILL.md 已能确定风格时，直接 Read 对应 prompt；不要再读完整映射表或重复索引。

## 工作流

### 1. 抽取选型信号

| 信号 | 例子 |
|------|------|
| 产品类型 | SaaS、电商、作品集、仪表盘、教育、加密、健康、开发者工具 |
| 受众/气质 | 企业、年轻、高端、趣味、极简、编辑向 |
| 明暗偏好 | dark / 夜间 → 优先 Dark 系 |
| 形态 | 落地页、后台、移动 App、文档站 |

### 2. 自主选型（按优先级）

先使用本文件中的别名和默认启发式完成选型。只有本文件无法消除歧义时才读取 `selection-guide.md`；只有需要查询本文件未列出的名称或候选关系时才读取 `styles-mapping.json`。

1. 用户点名 → 映射（见下方别名）
2. 产品语境或气质可由默认启发式确定 → 直接选定
3. 仍有多个合理候选 → 读取 `selection-guide.md`
4. 仍需完整索引 → 再读取 `styles-mapping.json`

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

### 3. 加载风格 → 落地

1. `Read prompts/<File>.md`
2. 内化 Design Philosophy + Visual Signatures；抽出 tokens → CSS 变量
3. 按 Component patterns 实现；落实 **Bold Factor**；避开 **Anti-Patterns**
4. 完成响应式实现和质量复核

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

本表没有覆盖的名称才查 `styles-mapping.json`；不要为了确认已知映射而读取完整索引。

## 质量标准

- 一眼能认出选定风格（Bold Factor 到位），不是通用 AI 紫白渐变
- Token 集中管理；可访问性不降级；响应式可用
