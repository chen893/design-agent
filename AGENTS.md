# 仓库指南

## 项目结构

这个 pnpm 工作区是一个面向本地 Claude Agent SDK 设计应用的 TypeScript monorepo。

- `packages/shared`：可安全用于浏览器的 Zod schema、公开 DTO 和纯协议辅助函数。
- `packages/agent-core`：SDK 执行、权限检查、Host 工具、Skill 隔离和工作区扫描。
- `packages/server`：Express API/SSE 路由、SQLite 运行时事实、轮次协调和状态对账。
- `packages/web`：React/Vite UI、聊天、Canvas、预览和设置功能。
- `skills/` 和 `skills-cn/`：内置 Design Skill；`assets/design-libraries/` 包含只读设计资产。
- `packages/*/test/`：Vitest 测试。`docs/` 记录架构、契约和验证决策。

保持依赖方向不变：`web` 和 `server` 可以使用 `shared`；`agent-core` 不得依赖 Express 或 Web 代码。

## 开发命令

使用 Node.js `>=22.13.0` 和 pnpm `9.15.0`。

```bash
pnpm install                 # 安装工作区依赖
pnpm dev                     # 启动 Web（5180）和 Server（5181）
pnpm dev:web                 # 仅启动 Vite
pnpm dev:server              # 仅启动 Express
pnpm lint                    # 检查 TypeScript、React 和工程脚本
pnpm typecheck               # 对所有包执行类型检查
pnpm test                    # 运行 Agent Core、Server 和 Web 的 Vitest 测试套件
pnpm build                   # 构建所有包
pnpm observability:configure:langfuse # 配置模型价格与 dashboard
pnpm observability:check:langfuse # 检查 Langfuse 运营阈值
pnpm observability:up        # 启动使用轮转文件的本地 Collector
pnpm observability:up:langfuse # 同时将 trace 导出到 Langfuse
pnpm observability:down      # 停止本地 Collector
```

## 编码风格

使用严格模式 TypeScript、两个空格缩进、单引号、不写分号，本地模块的 ESM import 须包含 `.js`。React 组件使用 `PascalCase`，函数和变量使用 `camelCase`，文件名使用 kebab-case。提交前必须通过 `pnpm lint`，并保持格式与相邻文件一致。公开 payload 应使用 `shared` 中的 Zod schema 验证，不要使用类型断言代替验证。

Web 通用控件优先复用 `packages/web/src/shared/ui` 中的 shadcn/ui 原语；不要重复实现 Button、Dialog、Input、Select 等基础交互。不得运行 `shadcn init` 覆盖现有 token、暗色主题或 `index.css`。Canvas、流式聊天和运行状态属于领域组件，不做机械替换；低频模态界面应按需加载，并关注首屏 bundle 变化。

## 重构指南

开始重构、死代码清理、重复代码合并或架构调整前，必须阅读 `docs/agents/refactoring-guidelines.md`。仓库无需兼容已经废弃且没有消费者的旧代码，但删除必须有入口、依赖、契约和验证证据；不得破坏当前运行时不变量、安全边界或公开协议。

## 测试指南

在行为所属包的 `test/` 目录中添加测试，使用描述清晰的 `*.test.ts` 文件名和 Vitest。先运行受影响范围最小的包测试；若修改共享协议、运行时或权限，再运行 `pnpm typecheck && pnpm test && pnpm build`。仓库未配置固定覆盖率门槛；应覆盖成功路径、失败路径和边界条件。

可观测性改动应同时覆盖 exporter 成功和失败的情况。确认轮次完成永远不依赖 Collector/Langfuse 是否可用，并使用全新的 schema v8 数据根目录执行真实运行时验证。Collector 配置改动必须通过 `otelcol-contrib validate` 和 `docker compose config`。Langfuse Phase 3 改动必须保持 `observability:configure:langfuse` 幂等，并用不含正文的 canary trace 验证 usage/cost 非零。

## Commit 与 Pull Request

标题优先使用简洁的祈使句，通常采用 Conventional Commit 前缀，例如 `feat:`、`fix:`、`refactor:` 或 `docs:`（如 `fix: reject symlink escape`）。每个 commit 应聚焦单一事项。Pull Request 应说明行为变化和受影响的包边界，关联相关 issue 或设计文档，列出验证命令；涉及 Web/Canvas 改动时，还应附上截图或简短的浏览器操作说明。

## 安全与配置

复制 `.env.example` 和 `.claude/settings.json.example`；绝不要提交真实凭据。运行时数据应保存在配置的数据根目录中。修改执行或文件系统代码时，须保留 Host 路径检查、Skill 隔离、强制 `PreToolUse` 权限检查、原子写入以及 SQLite 运行时单一所有者契约。

Langfuse 凭据只能保留在 Collector 进程中。Claude CLI 遥测必须始终禁用 prompt、assistant response、工具详情/内容以及原始 API body 的采集。不得通过可安全用于浏览器的 DTO 和 SSE 事件暴露内部诊断信息、工作区绝对路径、CLI/SDK 实现术语或凭据。须保持 `turns`、`run_diagnostics`、Server 根 span 和 Claude CLI W3C context 之间的 trace 关联。
