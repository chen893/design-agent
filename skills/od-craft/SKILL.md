---
name: od-craft
description: Anti-slop frontend craft from Open Design taste + frontend-design. Infer a Design Read, set variance/motion/density dials, ship distinctive landing pages and product UI that avoid AI templates. Use for premium landing, portfolio, redesign, production-feel HTML prototypes. Not for dense multi-step dashboards unless asked.
---

# od-craft（OD 品位）

合成自 Open Design 的 `taste-skill` 与 `frontend-design`，加上 craft 自审。目标：做出有观点、可交付的前端界面，而不是「通用 AI 落地页」。

## Host Contract（平台，不可改）

遵守 **Host Contract**（`docs/host-contract.md`）：

1. **新建项目**必须 `mcp__host__create_design_project`
2. 布局：`{name}/{name}.design` + `pages/{slug}.html`（见 `file-specs/design-minimal.md`）
3. 交付前 `mcp__host__validate_host_contract`
4. 主 Agent 直写 HTML/CSS/JS；禁止旁路骨架与 Sub-Agent page-generator

本宿主产出 standalone HTML（非 Next.js 生产仓）。OD 原文里的 React/RSC/官方 DS 包安装指引：**有则借鉴视觉语言，实现仍落在 pages HTML**。

## 0. Brief Inference（先读懂再动手）

开工前推断：

1. **Page kind** — landing / portfolio / redesign / editorial / product UI
2. **Vibe words** — minimalist、Linear-style、brutalist、premium、editorial…
3. **Reference signals** — URL、截图、竞品
4. **Audience** — B2B / 消费者 / 招聘官 / 政务信任优先
5. **Brand assets** — logo、色、字、摄影（有则服从）
6. **Quiet constraints** — a11y、受监管行业 → **覆盖**审美偏好

输出一行 **Design Read**，例如：

> Reading this as: B2B SaaS landing for technical buyers, Linear-style minimal, restrained motion.

若真的分叉不清，**只问一个**澄清问题；能推断则不问。

**Anti-default**：禁止默认紫蓝渐变、暗色 mesh 居中 hero、三等分 feature 卡、满屏玻璃拟态、Inter + slate-900 无理由组合。

## 1. Three Dials

声明后遵守：

| Dial | 含义 | 默认 |
|------|------|------|
| `DESIGN_VARIANCE` | 1 对称 … 10 艺术混乱 | 8 |
| `MOTION_INTENSITY` | 1 静态 … 10 电影感 | 6 |
| `VISUAL_DENSITY` | 1 画廊留白 … 10 座舱致密 | 4 |

简短推断：极简/冷静 → 降 variance/motion；Awwwards/agency → 升；trust-first/政务 → 低 variance + 中等 density。

## 2. Commit & Build

1. 选定**一个**明确美学方向（typography / color / spacing / motion / component shape 具体化）
2. `create_design_project` 建项
3. 设计真实界面：导航、空态/加载/错误、响应式——不是海报占位
4. 诚实内容；未知数据标 sample / pending，不编造「10× faster」
5. CSS 变量管理重复色与字阶；语义 HTML；可见焦点；对比度合格

## 3. Craft self-review

交付前 Read 并过：

- `references/anti-slop.md` — 七宗罪与软 tell
- `references/craft-checklist.md` — 字距/色阶/动效/无障碍

至少保留**一个**用户关页后仍记得的记忆点（字重选择、非常规比例、一句微文案、一处有意图动效）。

## 完成条件

1. Design Read + dials 已声明（对用户可见一句即可）
2. Host Contract 校验通过
3. 无明显 AI-slop；移动端与桌面可用
4. 完成摘要（用户语言）
