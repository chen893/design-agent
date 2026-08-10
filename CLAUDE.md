# CLAUDE.md

本文件为编码 Agent 提供仓库专用指南。产品运行时指令由 `agent-core` 直接构建；这些指令不得依赖正在执行的 Design Agent 读取本文件。

## 仓库概述

Design Agent 是一个本地 Claude Agent SDK 应用。用户提交带类型的任务，由选中的 Design Skill 提供设计判断，Host 工具负责创建和验证项目，Web 负责渲染持久化的消息和 Canvas 投影。

修改边界前，请先阅读以下契约：

- `docs/architecture.md`：所有权和端到端流程
- `docs/session-lifecycle.md`：轮次、提问、停止、恢复和重启
- `docs/host-contract.md`：项目和 Canvas 契约
- `docs/design-skill-authoring.md`：用户 Skill bundle 契约
- `docs/agent-runtime-technical-design.md`：权威决策和已验证结果

## 命令

```bash
# Web 5180 + Server 5181
pnpm dev

pnpm dev:web
pnpm dev:server

pnpm lint
pnpm typecheck
pnpm test
pnpm build

pnpm --filter @design-agent/agent-core test
pnpm --filter @design-agent/server test
pnpm --filter @design-agent/web test
```

工具链：Node >= 22.13、pnpm 9.15、TypeScript 5.6。根目录的 `test` 命令覆盖 Agent Core、Server 和 Web。不要在持久化文档中写死测试数量；应报告当前运行实际产生的结果。

## 依赖方向

```text
web ---------> shared
  \ HTTP/SSE
   v
server ------> shared
  |
  v
agent-core --> shared
  |
  v
Claude Agent SDK
```

- `packages/shared` 负责可安全用于浏览器的 Zod schema 和纯协议辅助函数。
- `packages/server` 负责 Express、SQLite 运行时事实、准入、执行协调和状态对账。
- `packages/agent-core` 负责 SDK 执行、工具、权限检查、Host 能力、Skill 隔离和工作区扫描。它不得导入 Express 或 RuntimeStore。
- `packages/web` 负责 UI 状态和渲染。它不得导入 Agent Core 或 Node 文件系统 API。

跨边界 payload 必须在生产边界通过 `shared` 中的 Zod schema 解析。TypeScript 类型断言不等于运行时验证。

## 运行时权威源

Server 使用 Node 内置的 `node:sqlite` 打开 `$DATA_ROOT/runtime.sqlite`。RuntimeStore 是以下数据的权威源：

- session 记录；
- 带类型的 turn 和持久化 FIFO 准入队列；
- 浏览器消息投影；
- 待处理/已关闭的问题；
- Canvas 页面投影；
- 可重放的运行时事件和 cursor。

工作区中的 HTML/CSS/JS/图片和 `.design` 文件仍保存在磁盘上。Provider transcript 归 SDK 所有，仅用于 `resume`。内存状态仅限 SDK handle、问题 resolver 和事件 listener。

一个 Server 进程通过 `runtime-owner.lock` 独占一个数据根目录。若无法证明所有权可用，或 SQLite schema 不是当前版本，启动必须以失败关闭。不要把 SQLite 变成隐式的多进程队列。

## 公开 DTO 与内部 DTO

绝不要从 HTTP 路由直接返回 RuntimeStore 记录。

- 公开 `ChatSession` 包含标识/设置，以及 `activity`、`latestTurnId`、`activeTurnId`、`lastResult` 和可选的 `recovery`。
- 公开 `Turn` 包含生命周期状态和可安全展示于浏览器的失败信息。
- 内部 session 记录还包含 `workspacePath`。
- 内部 turn 还包含请求/意图关联、准入顺序、Provider session ID 和诊断失败详情。

公开 schema 无法表示绝对路径、Provider ID 和内部诊断信息。`GET /sessions/:id/bootstrap` 必须返回 `SessionBootstrapSchema`；列表、详情和提交路由必须返回各自对应的公开 schema。

## 命令与事件流

通过 `POST /sessions/:id/turns` 和 `{requestId, intent}` 提交 turn：

```ts
type TurnIntent =
  | { type: 'prompt'; task: TaskSpec }
  | { type: 'steer'; text: string }
  | { type: 'recover'; sourceTurnId: string }
```

`requestId` 在一个 session 内具有幂等性。一个 session 最多只能有一个活跃 turn；后续 turn 是持久化的 FIFO 队列。只有后继 turn 完成准入后，steer 才会取代活跃 turn。recover 引用某个明确且可恢复的来源 turn。

Web 初始化和续接共用一个边界：

1. `GET /sessions/:id/bootstrap`
2. `GET /sessions/:id/events?after={cursor}`

公开领域事件是封闭联合：`message.upsert`、`part.upsert`、`part.delta`、`turn.finish`、`ask_user_question`、`ask_user_question.closed`、`canvas.page.upsert`、`canvas.page.remove`，以及结构化的 run/tool error。SSE heartbeat 是注释。由于原生 EventSource 保留了 `error`，Server 会使用一个非保留的 wire event 名称发送领域错误，同时保留带类型的 payload。

客户端只接受 session 匹配且序号连续的事件。`stream.reset` 会触发全新的 bootstrap；不要添加文本去重、伪造消息或第二条初始化路径。

## 问题与终止结果

`questionId` 是为单次问题事件创建的 UUID，其本身就是过期提交令牌。回答/取消路由必须定位这个确切 ID；不要另加独立的问题版本号。解析 SDK callback 前，应验证 item ID、item 覆盖完整且精确、值非空且唯一，以及单选项的基数。

每次 SDK run，Agent Core 只发出一个结构化的终止决策。RuntimeStore finalization 受 session 和 turn 所有权的防护约束；它以原子方式写入 turn/message/result/event，关闭所有待处理问题，然后才允许 RunCoordinator 释放当前 turn 并调度后继 turn。迟到的 callback 不得 finalize 或释放更新的 run。

用户停止属于取消，不是失败。浏览器恢复状态必须根据结构化 turn 状态和恢复模式推导，绝不能根据错误消息文本推导。

## SDK 与权限边界

每次 run 都必须保留以下全部控制项：

- `settingSources: []`
- `strictMcpConfig: true`
- sandbox `failIfUnavailable: true`
- 设计任务使用稳定的平台 `systemPrompt`，并设置 `excludeDynamicSections: true`
- 为选中的 Design Skill 提供一份不可变、经过过滤的只读 context snapshot
- 按任务类型提供工具
- 禁止 Skill 工具、SDK Skill plugin、Bash 或任意进程执行

`allowedTools` 是自动批准列表，而不是安全边界。强制的 `PreToolUse` 会根据已暴露的工具集和路径策略评估每一次调用。`Read`、`Grep` 和 `Glob` 只有在工作区、选中的 Skill view 和明确的只读设计库根目录内才无需确认。每次包含路径的调用仍须执行词法和 realpath 包含性检查。

设计任务可以写入工作区的 HTML/CSS/JS/assets，但不得写入 `.design` 或 Host 所有的项目资产。Skill authoring 任务不能写工作区，并且只能使用安装用的 Host 工具。未知工具必须以失败关闭。

## Host 与 Skill 的所有权

Host 负责低变化的平台生命周期：

- `mcp__host__create_design_project`：以原子方式创建项目骨架和声明的项目资产
- `mcp__host__validate_host_contract`：验证结构和就绪状态
- `mcp__host__install_design_skill`：为 `skill_authoring` 以原子、声明式方式安装 Skill

项目创建不属于 Skill。Design Skill 负责设计领域判断、工作流、参考资料、审查标准和 manifest 中可选声明的 `project-assets`。它不得负责目录、权限、运行时事件、恢复或 Host 工具调用顺序。

内置 Skill 位于 `skills/<id>`。用户 Skill 位于 `$DATA_ROOT/design-skills/<id>`。`$DATA_ROOT/runtime-skill-contexts` 下的运行时 context snapshot 只暴露一个选中 Skill 的可读文件，并排除脚本和 Host 所有的项目资产。它们是附加的读取根目录，不是 SDK plugin 或发现源。不要发布全局发现链接或工作区指针。

系统要求的项目、权限和交付规则属于稳定的运行时 system prompt。选中的 Skill、设计库及其资源根目录属于最新用户 turn 中的 `<platform_task_context>`，并取代更早的选择。不要指示模型去仓库文档中搜索平台已经知道的规则。

## 画布

工作区是页面字节的来源；SQLite 只存储浏览器投影。scanner 只读取 `workspace/{project}/{project}.design` 中登记的页面，应用路径/symlink/大小限制，并发出完整的页面投影。公开 Canvas 变更使用：

- `canvas.page.upsert`，包含完整的 `CanvasPage`（`generating | done | incomplete | error`）
- `canvas.page.remove`，包含已删除页面的 ID

Server 生成受控的工作区 `contentUrl`；SSE 绝不携带 HTML 字节。启动对账和实时事件必须产生相同的 bootstrap 投影。

## 错误

API、run 和工具失败使用结构化的共享 schema 和稳定 code。内部修正上下文属于 Agent，不是面向用户的文案。Web 工具行可以显示简洁、可操作的用户错误信息，而原始工具输出、stack、绝对路径和 Provider 诊断信息必须留在内部。

不要解析英文错误字符串来推断生命周期。当平台无法提供具体用户操作时，不要显示“调整输入或使用其他工具”这类笼统指示。

## 编码规则

- 保持包依赖方向不变。
- 仓库路径应锚定模块位置或显式配置，不要依赖调用方的 `process.cwd()` 或机器专用的绝对路径。
- 结构化数据和公开边界使用共享 schema。
- 在 RuntimeStore 中以事务方式维护准入/finalization 不变量；编排逻辑保留在 RunCoordinator 中。
- SDK/provider 概念应封装在 Agent Core 或 Server 内部记录中。
- Host 项目创建和 Skill 安装使用 staging 加原子 rename。
- 将 symlink 视为逃逸边界，而不是普通文件。
- 操作限制应放入经过验证的配置，不要在路由/组件中引入局部常量。
- Web 通用控件复用 `packages/web/src/shared/ui` 中的 shadcn/ui 原语；不要重复实现 Button、Dialog、Input、Select 等基础交互，也不要运行 `shadcn init` 覆盖现有设计 token。
- Canvas、流式聊天和运行状态保留领域组件边界。低频模态界面按需加载，并在构建输出中核对首屏 bundle 变化。
- 在行为所属的包中添加测试；共享契约变化时运行更广泛的检查。
- 在脏工作区中保留用户已有改动；不要 reset 无关工作。

## Agent 技能

### 重构指南

进行重构、死代码清理、重复代码合并或架构调整前，必须阅读 `docs/agents/refactoring-guidelines.md`。该文档定义代码质量标准、删除证据、执行顺序、验证门禁和 Skill 选择规则。

### Issue 跟踪器

Issue 和 PRD 在本仓库的 GitHub Issues 中跟踪。参见 `docs/agents/issue-tracker.md`。

### Triage 标签

使用五个规范 triage 标签，不要创建仓库专用别名。参见 `docs/agents/triage-labels.md`。

### 领域文档

这是单上下文仓库；以 `CLAUDE.md` 及其中链接的架构契约作为当前领域入口。参见 `docs/agents/domain.md`。
