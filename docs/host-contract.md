# Host Contract（平台宿主契约）

> 状态：平台 SSOT。Skill 文档（如 `skills/<id>/file-specs/design-minimal.md`）只应引用本文件，不再各自发明落盘形状。
> 参考：WorkBuddy Harness — **约束（Constrain）与反馈（Feedback）由产品执行，System Prompt / Skill 只能引导。**

## 分层

| 层 | 拥有者 | 可否用户改 |
| --- | --- | --- |
| Host Contract（本文件） | 平台 `shared` + `agent-core` | 否 |
| Design Skill | 默认 `claude-design`；可整包替换 | 是（须过本契约） |
| Agent 自由 | 模型 | HTML/CSS/JS/SVG、可选 tokens/assets、UI 暂不消费的 `.design` 字段 |

**原则**：能用确定性脚本校验的（目录、JSON 形状、HTML ready）不靠模型「记得住」。

## 目录

```text
workspace/                          # session cwd；写盘不得出界
└── {project-name}/                 # kebab-case
    ├── {project-name}.design
    ├── colors_and_type.css         # 可选
    ├── assets/                     # 可选
    └── pages/
        └── {slug}.html
```

禁止（宿主不识别 / 易污染契约）：

- `partials/`
- `orchestration-summary.json`（deviceType 勿再依赖此文件）
- `generation-tree.json`

## `.design` 最小子集

平台实际读取的字段（zod：`packages/shared/src/host-contract.ts`）：

| 字段 | 用途 |
| --- | --- |
| `config.deviceType` | `desktop \| tablet \| mobile \| freeSize` → 画框尺寸 |
| `config.projectName` | session 标题自愈 |
| `data[]` 中 `type === "page"` | 占位卡 |
| page.`id` | 须为 `page-{slug}` |
| page.`devMetadata.htmlSrc` | 须为 `pages/{slug}.html` |

其余（`interactions`、`canvasData`、`autoLayout`、image 节点等）属 Skill 自由；当前画布预览不依赖它们。

## HTML / 画布

1. 每个页面一个 `pages/{slug}.html`。
2. 内容须通过 `isHtmlContentReady`（空 `<main>` / 骨架 ≠ 完成）。
3. 相对资源（CSS / 图片）写在项目根相对路径；预览注入 `<base>`。
4. SSE：`canvas.page_generating` / `canvas.page_generated`（见 `packages/shared/src/sse.ts`）。

## Skill 边界

- **内置设计 Skill**（会话可选）：`claude-design`（默认）、`design-prompts`、`huashu-design`、`od-craft`、`vercel-design`（目录在 `skills/<id>/`）。旧 id `solo-prototype` / `solo-prototype@*` 归一到 `claude-design`。
- **归档 Skill**：历史 `solo-*` 与上游镜像位于 `skills/_archive/`，运行时不扫描、不加载。
- **自定义设计 Skill**：落在 `.data/design-skills/<id>/`，须含 `SKILL.md` 且声明 Host Contract；由 Agent 经 `mcp__host__install_design_skill` 安装（见 `docs/design-skill-authoring.md`），再 symlink 到 `.claude/skills/<id>`。
- Session 字段 `designSkillId` 选择当前设计 Skill；permission gate **只**放行该 id。
- 运行时在 session workspace 写入 `.da/active-skill.json` 指针（调试用）。

## 校验入口

- Host tools（Claude Agent SDK [`tool()`](https://code.claude.com/docs/en/agent-sdk/custom-tools) + 进程内 `createSdkMcpServer`；**不是**对外 MCP 服务）：
  - `mcp__host__create_design_project` — 新建合规骨架
  - `mcp__host__validate_host_contract` — 交付前自检（`isError` + `structuredContent`）
  - `mcp__host__install_design_skill` — 安装自定义设计 Skill（Agent skill-creator 落盘）
- TypeScript：`createDesignProject` / `validateHostContract`（`packages/agent-core`）
- Skill 脚本：`scan-minimal.mjs`（与本契约对齐；**不**强制旧版 Tailwind CDN / `theme-vars`）

## 完成标准（Agent 交付前）

1. 经 `create_design_project` 建项（或已有合规项目）；`validate_host_contract` 无 error。
2. `pages/*.html` 有实质内容（`isHtmlContentReady`）。
3. 设计质量（美不美）由 Skill / 审查 pass 负责，**不**进 Host Contract 硬门禁。
