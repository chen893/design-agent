---
name: solo-prototype
version: "0.3"
description: Design web pages and UI prototypes on a local design canvas with UX-quality gates and demand-alignment grilling. Creates .design + colors_and_type.css + pages/*.html in one main-agent pass (no sub-agents). Use for 官网, 落地页, 产品页, App mockup, 原型, 多屏流程, 改版, 换配色, 先对齐需求, grill, 逐题确认后再出稿, and any request to design or generate UI pages.
---

# solo-prototype@0.3

本仓库**唯一**设计 skill。主 Agent 直写文件；不做 Sub-Agent。

目标：对齐后再画——在 0.2 的工程契约与 UX 闸门上，把 **grill-me 协议**融入新建流程（逐题追问至共享理解，可逃逸），再生成好看的原型。

相对 0.2 的变化：

1. **新建默认 grilling**（嵌入的 grill-me：按依赖解耦——有依赖才串行一题；独立维度同轮批量；每题带推荐；直到共识或用户喊停）
2. 共识后再写「产品类型 → 风格关键词 → token」内部 brief → 生成（Grill-then-Canvas）
3. 已有项目改版/微调默认不 grill；仅用户点名「先对齐 / grill」时开
4. 工程契约、质量优先级、脚本与 0.2 相同

## 强制

1. 产出可打开的 `.design` + 真实 `pages/*.html`
2. 全项目一份 `colors_and_type.css`（配色唯一真相）；**禁止**页面硬编码颜色 / Tailwind 调色盘色（`bg-blue-500` 等）
3. HTML `<head>` 必须含内联 theme 基础设施（见「设计资源」）；**禁止**用 `<link rel="stylesheet">` 引入 brand CSS（srcdoc 预览不可靠）
4. 主 Agent 独占：写 CSS、`.design`、HTML、连线、校验
5. 用户可见文案用自然语言（禁用词短表）
6. 交付前过 UX 质量闸门（见「质量优先级」与 `references/ux-quality.md`）
7. 新建且未跳过时：先完成 grilling，再写 CSS / `.design` / 页面（禁止边问边生成）

## 禁止

- Sub-Agent / `Agent` tool 生成页面
- 向用户暴露内部步骤、脚本名、dispatch、质量清单原文、grill-me / 决策树 / AskUserQuestion
- 自创一整套自定义 CSS 组件框架替代 Tailwind（如大段 `.btn-primary` / `.card` 体系）——布局用 Tailwind，品牌用 CSS 变量
- 用 emoji 当结构图标 / 导航图标（用 Lucide 或内联 SVG）
- 把信息只靠颜色传达（须配合文案或图标）
- 默认套用 AI 三件套外观（除非用户点名）：紫光 neon、暖奶油底+衬线+陶土强调、报纸细线密栏
- grilling 未结束就写 `colors_and_type.css` / `.design` / `pages/*.html`

## Grilling 协议（嵌入）

细则见 `references/grill-protocol.md`（按需 Read，勿贴给用户）。摘要：

| 规则 | 要求 |
|---|---|
| 触发 | **新建默认进入**；已有项目默认跳过（除非用户点名对齐） |
| 跳过 | 「直接做 / 别问了 / 跳过对齐 / 先出一版」；或产品+受众已可推断且风格/device 有合理默认 |
| 节奏 | **有依赖 → 串行一题**；**无依赖 → 同轮批量**；每题带 **推荐答案** + 短理由（勿把独立题拆成多轮） |
| 深度 | 沿决策树解依赖，**无预设题数上限**；上游未解不问真下游 |
| 探索优先 | 能靠工作区 / 附件 / 用户原文回答的，先 Read/Glob，勿重复问 |
| 退出 | 「设计方向」表 + 页面清单已共识；或用户逃逸词 → 立刻写内部 brief 并生成 |

用户可见说法：用「先对齐几个关键点」——不要说 grill / 决策树。

## 设计方向（内部 brief，必做）

grilling 结束（或跳过）后，锁定下表再写 token / 页面（不向用户播报表格原文）：

| 维度 | 要定什么 |
|---|---|
| 产品类型 | SaaS / 电商 / 作品集 / 仪表盘 / 内容站 / 工具 / 落地页 / App 壳 … |
| 受众与场景 | 谁、在什么情境用（工作 / 消费 / 展示） |
| 风格关键词 | 2–4 个：如 minimal、editorial、warm、dense、playful——须匹配产品，勿万能「现代科技」 |
| 密度 | 营销页偏疏（大留白）；仪表盘偏密（8–32px 节奏） |
| deviceType | `desktop` \| `mobile` \| `tablet` \| `freeSize`（默认 desktop） |
| 签名元素 | **一个**可被记住的视觉主张（主色材质 / 版式节奏 / 某一区块结构）；其余保持克制 |

然后才写 `colors_and_type.css`：主色、表面、字阶必须服务上述 brief，而不是默认蓝。

## 质量优先级（实现时按 1→7）

完整检查项见 `references/ux-quality.md`（按需 Read，勿整份贴给用户）。

| P | 类别 | 必须做到 | 严禁 |
|---|---|---|---|
| 1 | 无障碍 | 正文对比度 ≥4.5:1；可见 focus；图标按钮有 `aria-label`；标题层级连续 | 去掉 focus ring；仅靠颜色表意 |
| 2 | 触控与反馈 | 可点区域 ≥44×44（mobile 更严）；目标间距 ≥8px；`cursor-pointer`；按下/悬停有反馈 | 只靠 hover 才能用；0ms 闪切 |
| 3 | 布局响应 | viewport meta（脚本已带）；无横向滚动；桌面内容 `max-w-*` + 水平 gutter；mobile 正文 ≥16px | 固定死宽容器；内容被 sticky 栏挡住 |
| 4 | 风格一致 | 全页同一风格与图标语汇；每屏一个主 CTA | 扁平+拟物乱混；emoji 当图标 |
| 5 | 字体与色 | 语义 token；字阶一致；行高约 1.5；长文行宽可控 | 正文 &lt;12px；灰上灰；组件内写死 HEX |
| 6 | 动效 | 150–300ms；只动 `transform`/`opacity`；尊重克制（默认少动） | 装饰性狂动；动 width/height |
| 7 | 表单与导航 | 可见 label（非仅 placeholder）；错误靠近字段；返回可预期；底栏入口 ≤5 | 无 label 表单；断掉的返回 |

## 设计资源（free-explore SSOT）

没有 Design Library 时，在会话内即席定义资源，**不是**加载 Ant Design / Element 代码。

### 1. 配色 / Token → `colors_and_type.css`

手写语义化 CSS 变量，全项目唯一真相。默认：

| 类别 | 约定 |
|---|---|
| 主色 | **恰好一个** brand 主色（及 hover/浅底）；不要 secondary/accent brand hue |
| 中性 | 优先 `rgba(0,0,0,0.88/0.65/0.45/0.25/0.06)` 叠白，少用死灰 HEX |
| 状态 | `--success` / `--warning` / `--error` / `--info` 仅表语义状态 |
| 圆角 | `--radius-sm/md/lg`，默认上限 12–16px（brutal/密集产品可更小） |
| 字号 | 紧凑阶梯（xs→2xl）；控件高度约 32 / 36；**mobile 正文勿低于 16px** |
| 间距 | 心中用 4/8 节奏（Tailwind `p-2/4/6/8`…）；同级区块间距一致 |

示例骨架见 `file-specs/design-minimal.md`。页面只用 `var(--…)` 或经 `@theme inline` 桥接的语义类（`bg-primary`、`text-foreground`）。

### 2. 字体

**不引入 Web 字体。** 系统栈（与 0.1 相同；个性靠字号/字重/字距与版式，不靠外链字体）：

```css
--font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
  "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
--font-mono: "SF Mono", "Cascadia Code", Consolas, "Liberation Mono", monospace;
```

### 3. 图标

- 优先 **Lucide** CDN：`<i data-lucide="arrow-right"></i>`，页尾 `lucide.createIcons()`
- 或内联 SVG（stroke **统一** 1.5–2px；同层不要混 filled/outline）
- 图标按钮必须 `aria-label`（或可见文案）
- 禁止 emoji 作结构图标；禁止未声明的外部图标字体包

### 4. CSS 框架

- **Tailwind CSS v4** Browser CDN（`@tailwindcss/browser`）管布局 / 间距 / 响应式
- 把 token 桥到 `@theme inline`，使 `bg-primary`、`text-muted-foreground` 等语义类可用
- **禁止** Tailwind 调色盘色（`bg-blue-500`、`text-red-600`）
- 交互态用语义色 + `transition-colors duration-200` 等；focus 用 `focus-visible:ring-*` 且 ring 色走 token

### 5. 组件观感

无组件库文件。用简短「组件语言」约束，用 Tailwind + 变量实现：

- 主按钮：主色填充、对比前景、h-9/h-10（mobile 触控友好）、radius-md；每屏一个主 CTA
- 次按钮：border / ghost，视觉弱于主按钮
- 卡片：border 或极浅阴影（alpha ≤ 0.05）；可点卡片需 hover 反馈且不造成布局抖动
- 表单：可见 label、统一控件高、错误在字段旁
- 表格：紧凑行高；数字列可考虑等宽感

复刻观感 ≠ 加载真实 UI 库。

### 6. Head 生成（官方脚本）

写完 `colors_and_type.css` 后，用 Bash **直接跑**脚本生成/刷新每页 `<head>`（内联 theme-vars + Tailwind + Lucide + `@theme`）。

**路径怎么写（CRITICAL）**

1. Skill 工具返回的首行 `Base directory for this skill: <ABS>` —— 把 `<ABS>` 当作脚本根
2. 系统提示「官方脚本」段已给出字面量绝对路径（优先照抄）
3. 命令里的脚本路径必须是**展开后的绝对字面量**，一行写完

```bash
# 新建空壳（把 <SKILL_BASE> 换成 Base directory 或系统提示里的脚本目录的父级）
node <SKILL_BASE>/script/apply-theme-head.mjs {project}/colors_and_type.css {project}/pages/{slug}.html \
  --title="{标题}" --lang=zh-CN --theme=light

# 已有正文时只换 head
node <SKILL_BASE>/script/apply-theme-head.mjs {project}/colors_and_type.css {project}/pages/{slug}.html --replace-head
```

Token 命名用 **无前缀** 骨架（见 `design-minimal.md`：`--primary` / `--background` / `--primary-foreground`）。  
**不要**为绕过脚本而改成 `--brand-*`；脚本会自动识别无前缀模式。

**禁止（会浪费上下文 / 被闸门 DENY）**

- **Read / Grep / 通读** `script/*.mjs` 源码（含 apply-theme-head / scan-minimal）——CLI 契约以本段为准，失败只看 Bash stderr
- `node $VAR` / `SKILL=…; node $SKILL` / `SKILL_SCRIPT=… && node $SKILL_SCRIPT`（权限闸门不展开变量）
- `node -e`；校验只用 `scan-minimal.mjs`
- 先 `ls` skill/script 再决定怎么调——路径已在 Base directory / 系统提示里

主 Agent 只编辑 `<main>`（及必要时 body 内少量自定义 style）。换主题 = 改 CSS + 对所有页 `--replace-head`。

## 用户可见语言（短表）

| 禁止 | 改用 |
|---|---|
| Sub-Agent / apply-theme-head / Token / UX 清单 | 「正在设计…」「设计风格」「配色」「检查体验细节」 |
| grill-me / 决策树 / AskUserQuestion / Discovery | 「先对齐几个关键点」 |
| `.design` / wiring | 「设计项目」「配置页面导航」 |

**Grill-then-Canvas（新建）**：按依赖对齐（独立题同轮、依赖题串行）→ 共识后直接生成。用户喊停或信号已足则跳过对齐。已有项目默认直接改，不无故开问。

## 风格克制

- 避免默认 neon / 紫光 / cyberpunk（除非用户点名）
- 静态表面优先 border；阴影 alpha ≤ 0.05（浮层可更深）
- 身份/分类用中性或主色浅阶，不要额外色相
- 动效服务于因果（展开、反馈），不为「显得高级」而动

## 工作流

### 1 — Grilling（新建默认）

按「Grilling 协议」与 `references/grill-protocol.md` 逐题对齐。跳过条件命中则本步为空操作。

### 2 — 内部 brief + 页面清单

完成「设计方向」表；列出 `{slug, title}[]`、`deviceType`、tone。不向用户播报表格。

### 3 — 写 `colors_and_type.css`

按 brief +「设计资源 §1–2」写完整 token（含字体栈）。主色必须像「这个产品的」，不是通用蓝。

### 4 — 初始化画布

读 `file-specs/design-minimal.md` → `mkdir assets pages` → 写 `{name}.design`（全部 page 骨架）→ `autoLayout` + `deviceType` + `projectName`。

### 5 — 生成页面

对每个 slug：

1. Bash 跑 `apply-theme-head.mjs` 生成骨架（或已有页则先写 main 再 `--replace-head`）——**不要 Read 脚本**
2. 用 Edit/Write **只填 `<main>`**：Tailwind 布局 + `var(--*)` / 语义色类 + Lucide；落实质量优先级 P1–P7
3. 多页共享壳：先完成第 1 页，后续复制再改内容（不写 partials 文件）
4. 图片默认非必须；需要时 `assets/...` 并登记 image 节点；有意义的图写 `alt`；装饰图 `alt=""`。预览路径用项目根相对（画布会 rewrite）；导出友好可用 `../assets/`（pages 相对）

落地页首屏建议：**品牌/产品名 + 一句主标题 + 一句支持文案 + 一组 CTA + 一个主视觉锚点**——勿在首屏堆统计条、日程、地址卡、促销贴纸。

### 6 — UX 自检（内部）

按需 Read `references/ux-quality.md`，对已生成页做快速核对；明显问题当场改，不向用户宣读清单。

### 7 — 连线 + 校验

线性单链；nav/返回 `hideEdge: true`。

```bash
node <SKILL_BASE>/script/scan-minimal.mjs <design-project-path> [--expected-pages=<N>]
```

## 官方脚本

| 脚本 | 用途 | 调用方式 |
|---|---|---|
| `script/apply-theme-head.mjs` | 内联 theme head（必用） | Bash only，勿 Read |
| `script/scan-minimal.mjs` | 最小校验（必用） | Bash only，勿 Read |

禁止临时写其它辅助脚本；禁止 `node -e`；禁止把 `.mjs` 当文档读。

## 参考（按需）

| 文件 | 何时读 |
|---|---|
| `references/grill-protocol.md` | Step 1 grilling，或不确定是否该问 / 问什么 |
| `file-specs/design-minimal.md` | 建项目 / 写 `.design` / token 骨架 |
| `references/ux-quality.md` | Step 6 自检或用户抱怨「不专业 / 难用 / 看不清」 |
