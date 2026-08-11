# Design Agent 运行时技术决策

本文是当前运行时的决策记录和证据索引，不是阶段复盘、面试材料或某次验收快照。当前合同见 [`architecture.md`](./architecture.md)、[`session-lifecycle.md`](./session-lifecycle.md) 和 [`host-contract.md`](./host-contract.md)。代码、schema 和实际验证结果描述实现事实；本文记录为什么选择这些边界以及修改时必须重新证明什么。

## 1. 目标与约束

运行时需要同时满足：

- 本地单机应用可以在刷新、Provider 失败和 Server 重启后恢复用户可见状态；
- 每个 session 的命令按持久化顺序执行，且不会并发拥有两个 active run；
- 模型只能在平台分配的 scope 内读取或写入；
- Canvas 内容变更产生不可变新 Frame，不覆盖源稿；
- 浏览器只消费脱敏公开协议，不接触 workspace path、Provider identity 和内部诊断；
- Collector、Langfuse 和 telemetry exporter 不可用时，turn 仍能完成；
- 当前没有多 Server、历史数据库迁移或已废弃协议兼容要求。

这些目标优先于减少一次 transaction、复用旧 DTO 或让模型自行协调平台状态。

## 2. 决策总览

| ID | 决策 | 主要代价 |
| --- | --- | --- |
| D1 | SQLite 是本地运行时事实源，data root 由单进程 owner lock 独占 | 不支持多 Server；同步 SQLite 只适合当前本地负载 |
| D2 | RuntimeStore 管事务不变量，RunCoordinator 管编排 | 接口数量增加，但所有权更清楚 |
| D3 | typed intent + session-local requestId + durable FIFO | 所有命令都要先持久化，不能走临时 stream 捷径 |
| D4 | bootstrap + cursor SSE 是 Web 唯一对账路径 | Server 必须保留有限 replay 并处理 reset |
| D5 | terminal decision、cleanup 和 finalization 使用 ownership fence | 结束路径更复杂，但迟到回调不能破坏后继 |
| D6 | 工具暴露与逐调用授权分离，PreToolUse 强制执行 | 每个 path-bearing 调用都有校验成本 |
| D7 | Agent 声明 Canvas intent，平台分配并物化不可变 child targets | 新稿会增加 Frame 和 artifact 存储 |
| D8 | 文件 bytes 进入内容寻址 Artifact Store，SQLite 只存 metadata | 跨 SQLite/文件系统需要 publication 补偿 |
| D9 | 每轮只注入一个不可变 Skill context snapshot | snapshot 会占本地空间，bundle 变化产生新 view |
| D10 | 公开错误和 diagnostic 分离，telemetry 是非关键旁路 | 内部排障需要 Server/Collector 入口，不能只看 Web |

## 3. D1：单所有者 SQLite

### 决策

Server 使用 Node `node:sqlite`、WAL、外键、busy timeout 和短事务保存 session、turn、message、question、Canvas projection、operation、event 和 diagnostic。`runtime-owner.lock` 在打开 store 前独占 data root。

schema 只接受空库或 `runtime-schema.ts` 定义的当前版本；新旧版本都失败关闭，不做猜测迁移。

### 原因

这些事实需要跨刷新和重启保持一致，并且需要 unique index、transaction 和有序查询保护 active turn、幂等和 cursor。内存对象不能承担 durable truth，JSON 文件也无法可靠表达并发 compare-and-set。

### 代价与边界

- 当前只支持单 Server 进程；不能把 WAL 当作分布式队列。
- `DatabaseSync` 会占用 event loop，因此 transaction 必须短，禁止在 transaction 中执行 SDK、网络或大文件 I/O。
- schema 升级采用显式新 data root 或未来单独设计的迁移，不保留隐式兼容分支。

### 证据

- `packages/server/src/runtime-schema.ts`
- `packages/server/src/runtime-owner-lock.ts`
- `packages/server/src/runtime-store.ts`
- `packages/server/test/runtime-schema.test.ts`
- `packages/server/test/runtime-owner-lock.test.ts`
- `packages/server/test/runtime-store.test.ts`

## 4. D2：持久化与编排分离

### 决策

RuntimeStore 及其子 store 拥有 transaction、状态转换、公开投影和约束检查。RunCoordinator 拥有 pump、SDK handle、question resolver、interrupt、completion 和后继调度。

### 原因

将内存 runner 状态当成业务事实会导致刷新与重启后无法判断 turn；将 SDK 编排放进 store 又会扩大 transaction 和副作用边界。两者通过 typed methods 协作，但不能互相替代。

### 必须保持

- store 写入成功后才通知 EventHub 或启动外部副作用；
- coordinator 不直接拼 SQL 或构造浏览器 DTO；
- runtime state 只保存不可序列化对象，不复制 durable turn/question 状态。

### 证据

- `packages/server/src/runtime-store.ts`
- `packages/server/src/run-coordinator.ts`
- `packages/server/src/agent-state.ts`
- `packages/server/test/run-coordinator.test.ts`

## 5. D3：Typed Admission 与 Durable FIFO

### 决策

所有用户命令统一为 `prompt | steer | recover`，先经过 `TurnIntentSchema` 和 admission transaction。`requestId` 在 session 内幂等；`admissionSeq` 决定 FIFO；单 intent、队列数量和 bytes 都有配置上限。

Steer 通常先接纳再 supersede active run；若依赖 active producer 的 generating Frame，则等待 producer，不自我阻断。Recover 只引用同 session 最新的可恢复 turn。

### 原因

直接向 SDK stream 注入 steer 无法在 stream 已关闭、进程重启或 callback 竞态下给出确定语义。持久化 successor 可以审计、重放和保护用户意图。

### 语义

这不是全系统 exactly-once。系统提供的是：

- admission transaction 内的幂等；
- at-most-one active ownership；
- finalization 的 compare-and-set；
- 对重复或迟到 event/result 的幂等/no-op 处理。

### 证据

- `packages/shared/src/runtime.ts`
- `packages/server/src/runtime-turn-admission-store.ts`
- `packages/server/src/turn-scheduling-policy.ts`
- `packages/server/test/runtime-store.test.ts`
- `packages/server/test/turn-scheduling-policy.test.ts`

## 6. D4：Bootstrap + Cursor SSE

### 决策

Web 先读取完整 `SessionBootstrap`，再从该 cursor 打开 SSE。公开 event 是 `shared` 中的封闭联合，每个 event 带 session-local 单调 seq。cursor 过期、超前或非法时发送 `stream.reset`，客户端重新 bootstrap。

### 原因

仅靠 live SSE 会在刷新、断线和切换 session 时丢失事实；仅靠轮询无法高效呈现流式 part。bootstrap 提供一致基线，cursor replay 负责增量。

### 必须保持

- Web 不用文本去重、时间戳或文件列表猜测状态；
- 旧 session 的 bootstrap、SSE callback 和 command finally 不能写入新 session；
- heartbeat 是 transport comment，不是领域事件；
- runtime `error` 使用非保留 wire event 名称。

### 证据

- `packages/shared/src/runtime.ts`
- `packages/shared/src/sse.ts`
- `packages/server/src/runtime-event-store.ts`
- `packages/server/src/routes/sessions.ts`
- `packages/web/src/app/use-runtime-event-stream.ts`
- `packages/web/test/runtime-event-stream.test.ts`

## 7. D5：Terminal 与 Ownership Fence

### 决策

Agent Core 只接受一个 terminal decision，并等待 SDK iterator、MCP mutation、CLI cleanup 和 forced termination 收敛。Server finalizer 使用 session/turn/run ownership，原子提交 turn、message、question、generation 和 events，然后才释放 run slot。

finalization 写失败时保留原 terminal result 和 ownership 并重试。迟到 finalizer、question callback 或 Agent event 不能修改已终止 turn 或后继。

### 原因

停止、Provider result、stream end、startup failure 和 cleanup 可能以不同顺序到达。若先释放 slot 再持久化，会让后继与旧 callback 并发写同一 session。

### 证据

- `packages/agent-core/src/agent-terminal.ts`
- `packages/agent-core/src/run-completion-fence.ts`
- `packages/server/src/runtime-terminal-projection.ts`
- `packages/server/src/run-coordinator.ts`
- `packages/agent-core/test/run-completion-fence.test.ts`
- `packages/server/test/run-coordinator.test.ts`

## 8. D6：能力矩阵与逐调用权限

### 决策

task kind 决定暴露哪些工具；`allowedTools` 只影响 SDK 自动批准候选。`PreToolUse` 和 `canUseTool` 使用同一 `evaluateToolAccess` 对每个调用检查 tool name、input shape、lexical containment、realpath、symlink、Host-owned assets 和动态 write roots。

### 当前能力边界

- design：读取 workspace/selected Skill view/selected design library；intent accepted 后只写 target HTML 和 assets；可用 design Host tools 和生图。
- skill authoring：读取用户资料、提问并安装声明式 Skill；不能写 workspace、生成页面或访问其它 Skill。
- Bash、脚本、SDK Skill plugin 和任意进程执行都不暴露。

### 原因

工具“可见”不代表该次参数安全。路径权限依赖当前 session、selected resources 和 accepted manifest，必须逐次判定并默认拒绝未知情况。

### 证据

- `packages/agent-core/src/tool-access-policy.ts`
- `packages/agent-core/src/tool-permission.ts`
- `packages/agent-core/src/sdk-options.ts`
- `packages/agent-core/test/agent-policy.test.ts`

## 9. D7：Intent 驱动的不可变 Canvas

### 决策

Design turn admission 只创建 planning GenerationBatch。Agent 必须先声明 references、outputs 和 groups；Server 验证 source/scope 后才分配 Frame/Section/target 并物化 project。

修改、优化、变体和新版本使用 `basedOn` 生成 child Frame；源 Frame 保持不变。Selection 是中性上下文，不自动授予编辑范围。scope 不明确时由 Host 提问确认。

### 原因

让模型直接复制路径或原地修改会把用户语义、权限和版本身份混在一起。平台分配 identity 和 write root 后，Agent 只负责内容判断，能建立可验证 lineage。

### 代价

Frame 和 artifact 数量会增长，需要明确 archive、GC 和容量策略。当前选择可追溯和不破坏源稿，优先于复用原目录。

### 证据

- `packages/shared/src/canvas.ts`
- `packages/server/src/canvas-generation-policy.ts`
- `packages/server/src/runtime-canvas-generation-store.ts`
- `packages/server/src/canvas-generation-service.ts`
- `packages/server/test/canvas-generation-runtime.test.ts`
- `packages/server/test/canvas-generation-service.test.ts`

## 10. D8：不可变 Artifact 与 Publication 补偿

### 决策

workspace 保存当前 target bytes，Artifact Store 按内容 digest 保存不可变 blob 和 project/page metadata。SQLite Frame 只保存 metadata 与受控 `contentUrl`，不保存 HTML bytes。

成功 turn 在 SQLite finalization 前准备 publication manifest，finalization 后写 published marker。启动时根据 durable turn state 提交或丢弃遗留 publication。

### 原因

HTML、CSS、图片和字体不适合进入事件或 message JSON；同时 workspace 可继续被后续 run 修改，预览必须绑定不可变 revision。Publication marker 显式处理 SQLite 与文件系统不能原子提交的问题。

### 证据

- `packages/server/src/canvas-revisions.ts`
- `packages/server/src/routes/files.ts`
- `packages/server/test/canvas-revisions.test.ts`
- `packages/server/test/files-route-policy.test.ts`

## 11. D9：单 Skill 不可变 Context

### 决策

每个 design run 只解析当前选中的一个 Skill。平台构建内容寻址、只读 context snapshot，排除 scripts、project assets、hidden metadata 和 symlink；Host 从同一 snapshot 读取 `SKILL.md` 并附加到当前 user turn。

Snapshot 是额外 read root，不是 SDK plugin、全局发现链接或 workspace 指针。Project assets 由 Host 安装，模型只使用 manifest href。

### 原因

直接暴露安装目录会让运行过程中修改 Skill 产生不一致；全局 discovery 会让模型读取未选 Skill 或绕过产品选择。Snapshot 把选择、内容版本和权限根绑定在一起。

### 证据

- `packages/agent-core/src/design-skills.ts`
- `packages/agent-core/src/agent-definitions.ts`
- `packages/agent-core/test/design-skills.test.ts`
- `packages/agent-core/test/design-library-consumption.test.ts`

## 12. D10：公开错误、内部诊断与 Telemetry

### 决策

公开 failure、tool error 和 run status 使用稳定 code 与有界脱敏字段。Provider detail、stack、workspace path、trace 运维链接和 exporter failure 只进入内部 diagnostic。

Telemetry 使用 Server root span 与 Claude CLI W3C context 关联，但必须禁用 prompt、assistant response、tool 内容和 raw API body。Exporter 失败写 diagnostic，不改变 turn result。

### 原因

浏览器需要可操作、稳定的状态，而排障需要更丰富的内部上下文。把两者共用一个 DTO 会泄露敏感实现并诱导客户端解析错误字符串。

### 证据

- `packages/shared/src/errors.ts`
- `packages/shared/src/sse.ts`
- `packages/server/src/runtime-diagnostic-store.ts`
- `packages/server/src/turn-telemetry.ts`
- `packages/agent-core/src/claude-telemetry.ts`
- `packages/server/test/turn-telemetry.test.ts`
- [`agent-observability-phase2-phase3-validation.md`](./agent-observability-phase2-phase3-validation.md)

## 13. 修改决策时的验证门禁

| 变更 | 最小证据 |
| --- | --- |
| public schema / HTTP / SSE | shared schema tests、Server route/store tests、Web parsing/replay tests、typecheck |
| admission / scheduling / terminal | RuntimeStore 与 RunCoordinator 的成功、竞态、迟到、重启路径 |
| path / permission / Host | traversal、realpath、symlink、未知工具、动态 write root 和失败清理 tests |
| Canvas generation / artifact | blank、basedOn、scope confirmation、retry、publication、preview authorization |
| Skill bundle / context | manifest、limits、atomic install、project asset、snapshot isolation、uninstall references |
| Web/Canvas workflow | 真实 Web + Server，经 HTTP/SSE 验证交互、刷新、console 和 network |
| observability | exporter 成功/失败、fresh schema v8 data root、无正文 canary、Collector/Langfuse 不阻塞 turn |

跨共享协议、运行时、持久化或权限的最终验证至少执行：

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

不要在本文记录固定测试数量、一次性 trace ID、机器路径或“当前全部通过”声明。实际结果应出现在对应变更说明或带日期的验证记录中。

## 14. 文档维护规则

- 当前所有权和数据流变化：更新 `architecture.md`。
- 状态、顺序、恢复或并发语义变化：更新 `session-lifecycle.md`。
- intent、target、`.design`、scanner 或 artifact 变化：更新 `host-contract.md`。
- Skill manifest、bundle、安装或隔离变化：更新 `design-skill-authoring.md`。
- 技术取舍发生变化：更新本文对应决策，并同步代码/测试证据。
- 阶段复盘、浏览器观察和一次性验收放独立带日期文档，不再把它们描述为当前合同。
