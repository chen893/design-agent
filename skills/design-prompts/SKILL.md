---
name: design-prompts
description: Autonomously selects and applies a distinctive design style from the designprompts.dev catalog (32 production-ready systems). Use when building, designing, restyling, or prototyping frontend UI, landing pages, dashboards, or visual systems — especially when the user did not name a style. Trigger on UI/UX, frontend, landing page, prototype, 设计风格, 视觉风格.
---

# design-prompts（多信号自主选型）

基于 [designprompts.dev](https://www.designprompts.dev/) 的设计系统库。**人不手动挑风格；agent 根据产品语境自主选定一套，读完整 prompt，再按该系统实现。**

## 硬性规则

1. **禁止向用户征询风格**（除非用户明确说「给我几个选项」或点名某风格）。
2. **选定后必须先 Read 完整** `prompts/<File>.md`，再写代码；禁止只凭风格名臆造 token。
3. **一次只用一套风格**，全项目保持一致。
4. 用户点名风格 → 映射到对应文件，仍要 Read 全文。
5. 选定后用**一行**告知：`选用设计风格：<Name>（理由：…）`，然后直接实现。
6. **最小读取**：只加载完成当前选型所需的资料；不要为了确认已经读过的信息重复加载索引。

## 工作流

### 1. 抽取选型信号

| 信号 | 例子 |
|------|------|
| 产品类型 | SaaS、电商、作品集、仪表盘、教育、加密、健康、开发者工具 |
| 受众/气质 | 企业、年轻、高端、趣味、极简、编辑向 |
| 明暗偏好 | dark / 夜间 → 优先 Dark 系 |
| 形态 | 落地页、后台、移动 App、文档站 |

### 2. 自主选型

读取 `styles-mapping.json` 中每个风格自身的 `keywords`、`vibe`、`bestFor` 和限制，按
`selection-guide.md` 做多信号比较。产品品类只能生成候选，不能直接决定风格；至少同时
考虑主要任务、使用频率、信息密度、错误代价、品牌角色、受众、内容形态、明暗偏好和
用户提供的参考。

1. 用户点名风格时，按 `id`、`name` 和 `keywords` 解析候选。
2. 未点名时，选出 2-4 个能解释全部主要信号的候选。
3. 明确每个候选支持和冲突的信号，淘汰会损害核心任务的候选。
4. 选择冲突最少且能形成清晰设计判断的一项；并列时选择对核心任务更稳健的一项。
5. Read 选中风格的完整 prompt 后再实现，不读取未选候选的完整 prompt。

### 3. 加载风格 → 落地

1. `Read prompts/<File>.md`
2. 内化 Design Philosophy + Visual Signatures；抽出 tokens → CSS 变量
3. 按 Component patterns 实现；落实 **Bold Factor**；避开 **Anti-Patterns**
4. 完成响应式实现和质量复核

### 4. 与品牌/库协作

已有 design system 或用户选定设计库 → 用选定风格**强化气质**，冲突时以品牌/库为准，风格作表达层。

## Specialty fallback

始终保持本 Skill 被选中。若目录中没有完全匹配的风格，不切换到其他 Design Skill，也不
强套最接近的品类模板；选择冲突最少的视觉原则，降低装饰强度，以语义结构、任务层级、
可访问性、响应式和诚实内容完成。浏览器能力不可用时只做源码复核，并把渲染/交互检查
标为 Host QA 待完成，不得声称已经验证。

## 质量标准

- 一眼能认出选定风格（Bold Factor 到位），不是通用 AI 紫白渐变
- Token 集中管理；可访问性不降级；响应式可用
