# Design Agent 当前架构合同

本文只描述当前实现必须保持的所有权、依赖方向和端到端数据流。具体 schema 以 `packages/shared/src` 和 `packages/server/src/runtime-schema.ts` 为实现事实；状态转换见 [`session-lifecycle.md`](./session-lifecycle.md)，生成与落盘边界见 [`host-contract.md`](./host-contract.md)。

## 1. 系统边界

Design Agent 是一个本地、单 Server 进程的设计生成应用：

```text
React Web
  -> typed HTTP commands
  -> bootstrap + cursor SSE
Express Server
  -> RuntimeStore / RunCoordinator / CanvasGenerationService
  -> CanvasArtifactStore / EventHub
Agent Core
  -> Claude Agent SDK
  -> Host tools / permission policy / workspace scanner
Filesystem
  -> session workspace / immutable Canvas artifacts / Design Skills
```

四个包的依赖方向固定为：

```text
web        -> shared
server     -> agent-core + shared
agent-core -> shared + Claude Agent SDK
shared     -> Zod and pure TypeScript only
```

- `shared` 拥有浏览器安全的公开 schema、DTO 和纯协议函数。
- `agent-core` 拥有 SDK 执行、工具暴露、逐调用权限检查、Host 能力、Skill 隔离和 workspace 扫描；它不依赖 Express 或 RuntimeStore。
- `server` 拥有 HTTP/SSE、SQLite 事实、准入、调度、Canvas 物化和公开投影。
- `web` 只消费公开协议；它不导入 Agent Core、SQLite 或 Node 文件系统 API。

## 2. 权威与所有权

| 权威 | 拥有 | 不拥有 |
| --- | --- | --- |
| SQLite `RuntimeStore` | session、turn、message projection、question、Canvas metadata、generation、Canvas operation、event cursor、diagnostic | HTML/CSS/图片 bytes、Provider transcript |
| Session workspace | 当前生成 target 的可编辑页面与 assets | 浏览器状态、历史版本选择、运行调度 |
| `CanvasArtifactStore` | 内容寻址 blob、不可变 project/page snapshot、publication marker | turn 状态、用户命令 |
| Claude Agent SDK | 推理、工具循环、Provider conversation | 平台授权、target 分配、持久化终态 |
| Web projection | 当前 session 的 bootstrap + SSE 投影、临时选择和布局状态 | 猜测后端事实、直接修改 workspace |

`RuntimeStore` 负责持久化事实和事务不变量；`RunCoordinator` 只负责编排 SDK run、问题 resolver、终止和后继调度。不可序列化的 SDK handle、question resolver 和 SSE listener 只存在内存。

## 3. 持久化合同

Server 使用 Node `node:sqlite` 打开 `$DATA_ROOT/runtime.sqlite`，启用 WAL、外键、busy timeout 和短事务。当前 schema 版本由 `packages/server/src/runtime-schema.ts` 的 `RUNTIME_SCHEMA_VERSION` 定义；本文重写时为 v8。

主要表及所有权：

| 表 | 职责 |
| --- | --- |
| `sessions` | 会话设置、单调 admission/event 序号、公开投影来源 |
| `turns` | typed intent、FIFO、Provider identity、run status、终态和恢复模式 |
| `messages` / `message_part_chunks` / `tool_errors` | 浏览器消息、流式分片和脱敏工具错误 |
| `questions` | durable AskUserQuestion 生命周期 |
| `canvas_frames` / `canvas_sections` | 当前 Canvas 投影 |
| `generation_batches` | design turn 的 intent、targets 与 generation 状态 |
| `canvas_operations` / `canvas_operation_requests` | Canvas mutation、undo/redo 和幂等结果 |
| `events` | session-local 单调 cursor 与有限保留的 SSE replay |
| `run_diagnostics` | 仅内部可见的运行和 telemetry 诊断 |

数据库只接受空库或当前 schema，不执行旧 schema 迁移，也不猜测兼容关系。一个 data root 由 `runtime-owner.lock` 独占；本地 SQLite 不是多 Server 协调方案。

文件系统与 SQLite 不能组成一个原子事务，因此跨存储流程使用 staging、原子 rename、publication marker 和启动 reconciliation。失败必须保留可诊断现场或执行明确补偿，不能依赖“最终应该一致”。

## 4. Design Turn 主链路

```text
Web submits { requestId, typed intent }
  -> RuntimeStore transaction validates and persists turn/message/events
  -> design task creates one planning GenerationBatch
  -> RunCoordinator claims the earliest queued turn
  -> current Skill, design library and frozen Canvas context join this user turn
  -> Agent declares CanvasGenerationIntent
  -> Server validates scope and allocates isolated targets
  -> CanvasGenerationService materializes blank or basedOn drafts
  -> accepted targets become the only write roots
  -> Agent edits target HTML/assets and validates Host Contract
  -> scanner emits bounded internal completion evidence
  -> CanvasArtifactStore captures immutable bytes
  -> RuntimeStore atomically finalizes turn/message/generation/events
  -> publication markers commit, run ownership releases, successor pumps
```

Design intent 未接受前不创建 target Frame，也不开放页面写权限。每个内容修改都生成新 Frame；源 Frame snapshot 不被覆盖。

## 5. Canvas 模型

### Frame

`CanvasFrame` 是一张具体设计稿。它包含业务身份 `logicalPageId`、可选 lineage、generation、Section、坐标和设备信息。

状态：

```text
generating -> done
           -> incomplete
           -> error
done/incomplete/error -> archived
```

只有 `done` Frame 具有固定的 `snapshotRevision + contentUrl`。`generating` 可以携带只读的 `baseContentUrl`；`incomplete` 可以携带 checkpoint。公开 URL 必须绑定 `sessionId + frameId + revision`，不能变成任意 artifact 浏览器。

### Section 与 GenerationBatch

`CanvasSection` 只拥有标题和空间边界，成员关系由 Frame 的 `sectionId` 表达。Section attachment 冻结全部未归档 done members 及其 revision。

每个 design turn 最多一个 `CanvasGenerationBatch`。它记录 admission 时的 Canvas revision 和 attachments、Agent 声明的 intent、intent digest、平台分配的 targets 与生命周期状态。Recover 可以复用来源 turn 的 generation，不创建视觉重复的第二批 target。

### CanvasOperation

移动、复制、归档、编组、取消编组和 Section 重命名不创建 turn，也不改变 Provider conversation。Web 提交 `requestId` 和包含 `updatedAt` 的对象引用；Server 在事务内验证 session ownership、新鲜度和命令语义，保存 before/after patch 并发出 Frame/Section event。

Undo/Redo 只在当前投影仍匹配操作预期时执行。新 mutation 丢弃 redo 分支；冲突返回 409，不强行覆盖 Agent 或另一个浏览器操作产生的新状态。

## 6. 公开协议

所有 HTTP body、HTTP response、SSE payload 和运行时配置都在生产边界解析。公开 schema 无法表示 workspace 绝对路径、Provider session ID、原始工具输出、凭据和内部 diagnostic。

Web 初始化固定为：

```text
GET /api/sessions/:id/bootstrap
GET /api/sessions/:id/events?after={cursor}
```

Bootstrap 返回 session、turns、messages、pending question、active run status、Canvas Frames/Sections/Generations 和 cursor。SSE 只承载 `shared` 中的封闭事件联合；`stream.reset` 表示 cursor 已过期、超前或非法，Web 必须重新 bootstrap，不能合并猜测状态。

Workspace HTML 和 artifact bytes 通过受控 HTTP route 提供，不进入 message JSON 或 SSE。运行诊断只写内部存储和日志。

## 7. Agent 与权限边界

- Design task 暴露 `Read`、`Grep`、`Glob`、`Write`、`Edit`、`AskUserQuestion`、生图工具，以及 design Host tools。
- Skill authoring 只暴露读取用户资料、提问和 `mcp__host__install_design_skill` 所需能力。
- Bash、SDK Skill discovery、脚本和任意进程执行不暴露。
- `allowedTools` 只决定自动批准候选；`PreToolUse` 和 `canUseTool` 复用同一访问策略逐次校验工具、路径、realpath、symlink 和当前 write roots。
- `.design`、源 Frame 和 Host-owned project assets 不可由 Agent 修改。
- 当前 Skill 以不可变只读 snapshot 注入最新用户轮次，不成为 SDK plugin 或全局发现源。

未知工具、越权路径、失效 target 或无法证明 containment 的访问都必须失败关闭。

## 8. 运行与恢复边界

- 每个 session 最多一个 active turn；queued turn 使用持久化 admission sequence 保证 FIFO。
- `requestId` 在 session 内幂等；相同 ID 配不同 intent 必须冲突。
- 用户停止是 `cancelled/user_stop`，不是 failure。
- 迟到 Agent event、SDK result、question callback 和 finalizer 必须携带原 turn/run ownership，不能修改后继。
- Server 启动在获得 owner lock 后将遗留 active turn 对账为 interrupted，关闭 pending question，恢复 publication，再 pump 保留的 queued work。
- Collector/Langfuse 不可用只形成内部 diagnostic，不得阻止 turn 完成。

## 9. 合同导航

- [`session-lifecycle.md`](./session-lifecycle.md)：turn、question、generation、stop、recover、SSE 的顺序语义。
- [`host-contract.md`](./host-contract.md)：intent、target 物化、`.design`、scanner 和 artifact 合同。
- [`design-skill-authoring.md`](./design-skill-authoring.md)：Skill manifest、bundle、安装和运行时隔离。
- [`agent-runtime-technical-design.md`](./agent-runtime-technical-design.md)：当前技术决策、取舍和代码/测试证据入口。
