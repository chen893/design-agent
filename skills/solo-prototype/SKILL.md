---
name: solo-prototype
description: Design web pages and UI prototypes on a local design canvas. Creates .design + colors_and_type.css + pages/*.html in one main-agent pass (no sub-agents). Use for 官网, 落地页, 产品页, App mockup, 原型, 多屏流程, 改版, 换配色, and any request to design or generate UI pages.
---

# solo-prototype

本仓库**唯一**设计 skill。主 Agent 直写文件；不做 Sub-Agent / generation-tree / orchestration-summary。

目标：快（接近直写 HTML）且好看（沿用 free-explore 设计资源契约：token + Tailwind + Lucide，head 内联）。

## 强制

1. 产出可打开的 `.design` + 真实 `pages/*.html`
2. 全项目一份 `colors_and_type.css`（配色唯一真相）；**禁止**页面硬编码颜色 / Tailwind 调色盘色（`bg-blue-500` 等）
3. HTML `<head>` 必须含内联 theme 基础设施（见「设计资源」）；**禁止**用 `<link rel="stylesheet">` 引入 brand CSS（srcdoc 预览不可靠）
4. 主 Agent 独占：写 CSS、`.design`、HTML、连线、校验
5. 用户可见文案用自然语言（禁用词短表）

## 禁止

- Sub-Agent / `Agent` tool 生成页面
- `orchestration-summary.json` / `generation-tree.json` / `partials/`
- 向用户暴露内部步骤、脚本名、dispatch
- 自创一整套自定义 CSS 组件框架替代 Tailwind（如大段 `.btn-primary` / `.card` 体系）——布局用 Tailwind，品牌用 CSS 变量

## 设计资源（free-explore SSOT）

没有 Design Library 时，在会话内即席定义资源，**不是**加载 Ant Design / Element 代码。

### 1. 配色 / Token → `colors_and_type.css`

手写语义化 CSS 变量，全项目唯一真相。默认：

| 类别 | 约定 |
|---|---|
| 主色 | **恰好一个** brand 主色（及 hover/浅底）；不要 secondary/accent brand hue |
| 中性 | 优先 `rgba(0,0,0,0.88/0.65/0.45/0.25/0.06)` 叠白，少用死灰 HEX |
| 状态 | `--color-success` / `warning` / `error` / `info` 仅表语义状态 |
| 圆角 | `--radius-sm/md/lg`，默认上限 12–16px |
| 字号 | 紧凑阶梯（xs→2xl）；控件高度约 32 / 36 |

示例骨架见 `file-specs/design-minimal.md`。页面只用 `var(--…)` 或经 `@theme inline` 桥接的语义类（`bg-primary`、`text-foreground`）。

### 2. 字体

**不引入 Web 字体。** 系统栈：

```css
--font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
  "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
--font-mono: "SF Mono", "Cascadia Code", Consolas, "Liberation Mono", monospace;
```

### 3. 图标

- 优先 **Lucide** CDN：`<i data-lucide="arrow-right"></i>`，页尾 `lucide.createIcons()`
- 或内联 SVG（stroke 1.5–2px 线性图标）
- 禁止依赖未声明的外部图标字体包

### 4. CSS 框架

- **Tailwind CSS v4** Browser CDN（`@tailwindcss/browser`）管布局 / 间距 / 响应式
- 把 token 桥到 `@theme inline`，使 `bg-primary`、`text-muted-foreground` 等语义类可用
- **禁止** Tailwind 调色盘色（`bg-blue-500`、`text-red-600`）

### 5. 组件观感

无组件库文件。用简短「组件语言」约束（主按钮：主色填充、白字、h-8/h-9、radius-md；卡片：border 或极浅阴影；表格：紧凑行高等），用 Tailwind + 变量实现。复刻观感 ≠ 加载真实 UI 库。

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
| Sub-Agent / apply-theme-head / Token | 「正在设计…」「设计风格」「配色」 |
| `.design` / wiring | 「设计项目」「配置页面导航」 |

Canvas-First：最多一次风格询问 → 直接生成。

## 风格克制

- 避免默认 neon / 紫光 / cyberpunk（除非用户点名）
- 静态表面优先 border；阴影 alpha ≤ 0.05（浮层可更深）
- 身份/分类用中性或主色浅阶，不要额外色相

## 五步工作流

### 1 — 定页面清单（内部）

`{slug, title}[]`、`deviceType`（默认 desktop）、tone。Discovery 仅不可执行时；风格问询最多 1 次。

### 2 — 写 `colors_and_type.css`

按「设计资源 §1–2」写完整 token 文件（含字体栈）。

### 3 — 初始化画布

读 `file-specs/design-minimal.md` → `mkdir assets pages` → 写 `{name}.design`（全部 page 骨架）→ `autoLayout` + `deviceType` + `projectName`。

### 4 — 生成页面

对每个 slug：

1. Bash 跑 `apply-theme-head.mjs` 生成骨架（或已有页则先写 main 再 `--replace-head`）——**不要 Read 脚本**
2. 用 Edit/Write **只填 `<main>`**：Tailwind 布局 + `var(--*)` / 语义色类 + Lucide
3. 多页共享壳：先完成第 1 页，后续复制再改内容（不写 partials 文件）
4. 图片默认非必须；需要时 `assets/...` 并登记 image 节点。预览路径用项目根相对（画布会 rewrite）；导出友好可用 `../assets/`（pages 相对）

### 5 — 连线 + 校验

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
