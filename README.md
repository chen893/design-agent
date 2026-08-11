# Design Agent

基于 Claude Agent SDK 的本地设计生成应用。用户选择一个 Design Skill 后提交任务，Agent 在隔离的 session workspace 中生成 HTML/CSS/资源；Host 负责创建和校验 `.design` 项目，Web 通过可恢复的运行时事件流展示对话与 Canvas。

当前运行时是单 Server 进程、本地数据根独占的 schema v8 实现。总体设计见 [docs/architecture.md](./docs/architecture.md)，当前技术决策与证据入口见 [docs/agent-runtime-technical-design.md](./docs/agent-runtime-technical-design.md)。

## 环境要求

- Node.js >= 22.13（使用内置 `node:sqlite`）
- pnpm 9.x（仓库声明 `pnpm@9.15.0`）

## 快速开始

```bash
pnpm install

# Agent SDK 模型与网关配置
cp .claude/settings.json.example .claude/settings.json

# 应用侧配置：数据目录、运行限制和图像 Provider
cp .env.example .env

pnpm dev
```

- Web: http://localhost:5180
- API: http://localhost:5181

开发环境由 Vite 把 `/api` 和 `/design-libraries` 代理到 Server，浏览器使用同源入口访问运行时与 workspace 内容。

## 配置边界

仓库只提交模板，真实密钥文件均被 gitignore：

| 用途 | 模板 | 本地文件 | 内容 |
| --- | --- | --- | --- |
| Agent SDK | [`.claude/settings.json.example`](./.claude/settings.json.example) | `.claude/settings.json` | `ANTHROPIC_*`、模型、effort、Provider 超时 |
| 应用运行时 | [`.env.example`](./.env.example) | `.env` | 数据目录、背压/生命周期限制、图像 Provider、可选观测配置 |

模型密钥和图像 Provider 密钥属于两个独立配置面，不要混写。`agent-core` 优先读取项目 `.claude/settings.json`，不存在时才使用用户级 SDK 配置。

## 可选观测

本地 Collector 会把 traces、logs 和 metrics 写入有界轮转文件；启用 Langfuse 时只额外发送 traces。先等待 Docker engine 进入 Running，再执行：

```bash
# 仅本地轮转文件
pnpm observability:up

# 本地轮转文件 + Langfuse traces
pnpm observability:up:langfuse

# 幂等配置 MiniMax 价格与 Design Agent Operations dashboard
pnpm observability:configure:langfuse

# 检查 24 小时 Turn 数量、p95 时延、token 和成本阈值
pnpm observability:check:langfuse
```

随后在 `.env` 设置 `DESIGN_AGENT_OBSERVABILITY_ENABLED=true` 并启动应用。Langfuse 模式还需要在 `.env` 设置 `LANGFUSE_BASE_URL`、`LANGFUSE_PUBLIC_KEY` 和 `LANGFUSE_SECRET_KEY`；启动脚本只校验是否存在，不输出值。

Collector 不可用不会中止 Agent Turn。Server 会把 exporter failure 保存为内部 diagnostic，Web 仍按 Provider 状态展示“生成中、重试中或已断开”，不会把浏览器 SSE、Provider 和 telemetry 三条连接混成同一个状态。默认禁止采集 prompt、assistant 正文、tool 输入输出和 raw API body。完整说明见 [observability/README.md](./observability/README.md)，设计和验收记录见 [docs/agent-observability-research.md](./docs/agent-observability-research.md)、[docs/agent-observability-phase2-phase3-validation.md](./docs/agent-observability-phase2-phase3-validation.md) 与 [docs/agent-observability-phase3-operations.md](./docs/agent-observability-phase3-operations.md)。

图像生成支持：

| `IMAGE_PROVIDER` | 行为 |
| --- | --- |
| 未设置 / `auto` | 有 `MINIMAX_API_KEY` 时使用 MiniMax，否则写入合规 placeholder |
| `placeholder` | 不调用外部服务，写入扩展名与内容格式一致的占位图 |
| `minimax` | 调用 MiniMax `image-01`；需要 `MINIMAX_API_KEY` |

## 运行时概览

```text
Web
  -> HTTP: session / typed turn / question / stop
  -> bootstrap + cursor EventSource
Server
  -> RuntimeStore (SQLite durable facts)
  -> RunCoordinator (one active turn per session, durable FIFO)
Agent Core
  -> Claude Agent SDK
  -> mandatory PreToolUse permission checks
  -> Host tools and workspace scanner
Filesystem
  -> session workspaces, Design Skills, design libraries
```

运行时事实以 SQLite 为准，包括 session、turn、Web message projection、question、Canvas projection 和可重放事件。workspace 文件仍是设计产物的事实源；Provider transcript 只用于 SDK `resume`，不用于拼装 Web 消息。SDK handle、question resolver 和 SSE 唤醒器等不可序列化对象只存在内存。

Server 对一个 data root 使用独占 owner lock。多个 Server 进程不能同时拥有同一份本地运行时数据；这套 SQLite 设计不是多实例协调方案。

## 数据布局

默认数据根为 `<repo>/.data`，可通过 `DESIGN_AGENT_DATA_ROOT` 指向其他绝对路径：

```text
.data/
├── runtime.sqlite
├── runtime-owner.lock
├── sessions/
│   └── {session-id}/
│       ├── workspace/
│       └── canvas-revisions/
├── design-skills/
│   └── {skill-id}/
├── telemetry/
│   ├── traces.json
│   ├── logs.json
│   └── metrics.json
└── runtime-skill-contexts/
    └── {skill-id}-{content-sha256}/
```

`telemetry/` 仅在 Collector 启用时创建，文件按大小、天数和备份数轮转。

SQLite schema 不做旧版本迁移；schema 不匹配时 Server 会拒绝启动。开发环境需要重置时，应使用新的 `DESIGN_AGENT_DATA_ROOT` 或明确清理确认无价值的数据根。

## 包结构

| 路径 | 职责 |
| --- | --- |
| `packages/shared` | HTTP/SSE/public DTO 的 Zod schema、类型和纯函数 |
| `packages/server` | Express 路由、RuntimeStore、RunCoordinator、单 owner、reconciliation |
| `packages/agent-core` | SDK 执行、权限、Host tools、Skill 隔离、Canvas scanner；不依赖 Express |
| `packages/web` | React/Vite UI；只消费 `shared` 定义的公开协议 |
| `skills/<id>` | 内置声明式 Design Skills |
| `assets/design-libraries` | 可选的只读设计库 |

## 权限与 Skill

- `allowedTools` 只表示 SDK 自动批准集合；每次调用仍必须通过 `PreToolUse`。
- `Read`、`Grep`、`Glob` 在 workspace、当前隔离 Skill 和显式设计库根内自动批准，并逐次检查路径、穿越和 symlink escape。
- `Write`、`Edit` 在 intent accepted 后只允许 manifest target 中的 HTML 和 `assets/`；`.design`、源 Frame 和 Host 安装的 project assets 不可由 Agent 修改。
- Bash、Skill 脚本和任意进程执行不暴露。
- 项目创建是 Host capability，不是 Skill。每轮只加载 session 选中的一个隔离 Skill。
- 系统必需规则直接进入 runtime system prompt，Agent 不需要搜索产品仓库文档。

Host 与 Skill 的详细合同见 [docs/host-contract.md](./docs/host-contract.md) 和 [docs/design-skill-authoring.md](./docs/design-skill-authoring.md)。

## 常用命令

```bash
pnpm dev
pnpm dev:web
pnpm dev:server

pnpm typecheck
pnpm test
pnpm build

pnpm observability:up
pnpm observability:up:langfuse
pnpm observability:configure:langfuse
pnpm observability:check:langfuse
pnpm observability:logs
pnpm observability:down

pnpm --filter @design-agent/agent-core test:watch
```

`pnpm test` 会运行 Agent Core、Server 和 Web 的测试套件。协议或运行时改动至少应执行 `pnpm typecheck && pnpm test && pnpm build`，并按受影响链路完成浏览器验收。

## 当前合同

- [架构与权威边界](./docs/architecture.md)
- [Session 与 Turn 生命周期](./docs/session-lifecycle.md)
- [Host Contract](./docs/host-contract.md)
- [自定义 Design Skill](./docs/design-skill-authoring.md)
- [运行时技术决策与证据入口](./docs/agent-runtime-technical-design.md)
- [Agent 日志与观测方案](./docs/agent-observability-research.md)
- [Phase 2/3 观测验收记录](./docs/agent-observability-phase2-phase3-validation.md)
- [Phase 3 观测运维记录](./docs/agent-observability-phase3-operations.md)
