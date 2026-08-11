# Session、Turn 与 Canvas 生命周期合同

本文定义当前运行时的顺序、状态和恢复语义。公开类型以 `packages/shared/src/runtime.ts`、`session.ts`、`canvas.ts` 和 `sse.ts` 为准；持久化约束以 Server 的 RuntimeStore 模块和测试为准。

## 1. 身份与职责

| 身份 | 含义 | 生命周期所有者 |
| --- | --- | --- |
| `sessionId` | 用户持续对话、设置和 Provider continuation 容器 | RuntimeStore |
| `turnId` | 一次被接纳、排队、执行和终止的命令 | RuntimeStore + RunCoordinator |
| `requestId` | session 内的 turn 幂等键 | RuntimeStore |
| `generationId` | 一个 design turn 的 Canvas 输出计划和 targets | RuntimeStore + CanvasGenerationService |
| `frameId` | 一张独立 Canvas 设计稿 | RuntimeStore |
| `snapshotRevision` | Frame 对应的不可变内容版本 | CanvasArtifactStore |
| `questionId` / `itemId` | 一次问题及其精确回答项 | RuntimeStore + 当前 resolver |

这些身份不能互换。用户消息不是运行锁，generation 不是 session 版本，Frame 也不是 workspace path。

## 2. Turn 状态机

```text
queued -> starting -> running <-> waiting_for_user -> stopping
                         |                |              |
                         +----------------+--------------+
                                          v
                    succeeded | cancelled | failed | interrupted
```

`starting | running | waiting_for_user | stopping` 是 active states。SQLite partial unique index、claim transaction 和 RunCoordinator 的内存 slot 共同保证一个 session 最多一个 active turn。

终态语义：

| 状态 | 典型原因 | 恢复 |
| --- | --- | --- |
| `succeeded` | 正常完成并通过 completion fence | `none` |
| `cancelled` | 用户停止或取消问题 | `none` |
| `failed` | typed runtime failure，包括 question timeout | `resume`、`restart_with_context`、`requires_user_input` 或 `none` |
| `interrupted` | shutdown、supersede、Provider 中断或启动对账 | `resume` 或 `restart_with_context` |

失败类型和用户可见文案是结构化映射。不得解析英文错误文本推导生命周期。

## 3. Turn 接纳

`POST /api/sessions/:id/turns` 接收：

```ts
type TurnIntent =
  | { type: 'prompt'; task: TaskSpec }
  | { type: 'steer'; text: string; canvasAttachments?: CanvasAttachment[] }
  | { type: 'recover'; sourceTurnId: string }
```

一次接纳 transaction 完成：

1. 解析 strict schema 并验证 session。
2. 对 `(sessionId, requestId)` 做幂等检查；同 ID 不同 intent 返回冲突。
3. 验证 steer 前置 prompt、recover 来源和 Canvas attachments。
4. 检查单 intent bytes、queued count 和 queued bytes 上限。
5. 分配单调 `admissionSeq`，创建 queued turn。
6. 为 prompt/steer 创建 user message；recover 不伪造用户消息。
7. 固定 user message 中的 Canvas attachment。
8. 非 recover 的 design task 创建一个 `planning` GenerationBatch。
9. 写公开事件并推进 session cursor。

HTTP 只有 transaction 成功后才返回。幂等重试返回既有 turn，并标记 `admitted: false`。

## 4. Prompt、Steer 与 Recover

### Prompt

`design` prompt 固定 prompt、Skill ID、可选设计库和 Canvas attachments；`skill_authoring` prompt 不继承 design 选择。首次 prompt 可以更新自动生成的 session 标题。

### Steer

Steer 是 durable successor，不向可能关闭的 SDK stream 临时写入。通常在接纳成功后 supersede 当前 active turn，随后按 FIFO claim。

若 steer attachment 指向当前仍在 generating 的 Frame，它依赖 producer 先发布不可变 snapshot，因此不会 supersede producer。该 steer 保持 queued，等 producer 终止后再解析依赖。

### Recover

Recover 只允许引用同 session 的最新 turn，且来源必须是可恢复的 failed/interrupted turn。恢复模式由来源终态决定：

- `resume`：继续已持久化的 Provider conversation。
- `restart_with_context`：启动新 Provider conversation，并从有界 durable task chain 构建上下文。
- `requires_user_input` 和 `none`：不能直接提交 recover。

若来源 design turn 已有 GenerationBatch，recover 复用该 batch、intent digest、Frame IDs 和 target paths。技术恢复不是新的设计版本。

## 5. Provider Continuation

Provider session ID 在 runner 报告后立即持久化，不等待 turn 结束。claim 后只从直接 predecessor 和兼容的 task selection 继承 continuation：

- design 到 design 可以继续 conversation，包括切换 Skill 或设计库；最新动态 context 会替代旧选择。
- design 与 skill authoring 之间切换必须新建 conversation。
- 用户停止形成 continuation barrier，后续 prompt 不继承被取消 run。
- `restart_with_context` 明确新建 conversation。

当前 Skill 的内容 digest 只用于避免在同一 Provider conversation 中重复注入完全相同的动态 context；Server 重启后的首次 resume 会保守补发。

## 6. Canvas Attachment 与依赖

Attachment 在接纳时冻结：

- done Frame：`frameId + snapshotRevision`，revision 必须精确匹配。
- generating Frame：`frameId + producingGenerationId`，只能作为后继依赖。
- Section：`sectionId +` 当前全部未归档 done members 的 `frameId + snapshotRevision`。

claim queued turn 前解析 generating Frame 依赖：

- producer 成功且身份匹配：替换为固定 snapshot revision。
- producer failed/interrupted/blocked：dependent GenerationBatch 标记 `blocked`，turn 不启动模型并以明确 failure 终止。
- producer 仍未终止：turn 保持等待，不读取半成品 workspace。

系统不从标题、时间戳或旧 revision 猜测替代来源。

## 7. GenerationBatch 状态机

```text
planning -> awaiting_confirmation -> accepted -> generating -> publishing -> succeeded
   |                |                    |             |
   +----------------+--------------------+-------------+
                         -> failed | interrupted | blocked
```

- `planning`：turn 已接纳，但尚未分配 target 或 Frame。
- `awaiting_confirmation`：intent 的 source/scope 需要 Host 生成的确认问题。
- `accepted`：intent digest、targets、generating Frames 和新 Section 已在 transaction 中固定。
- `generating`：target 已物化，写根开放。
- `publishing`：已有 target evidence，等待 turn 终态和 publication 提交。
- `succeeded`：turn succeeded，且全部 target Frame 都是 done。
- `failed`：生成或 turn 失败；未完成 target 进入 error。
- `interrupted`：用户取消、supersede 或 shutdown；未完成 target 进入 incomplete。
- `blocked`：依赖的 generating Frame 未产生可用 snapshot。

首个 accepted intent 不可替换。相同 digest 的重复声明返回相同 manifest；恢复流程可重建缺失 target，但不会分配新身份。

## 8. Question 生命周期

Agent 打开问题时，RuntimeStore 分配 question/item UUID、写 pending row、把 turn 置为 `waiting_for_user`，并发出 `ask_user_question`。

回答必须同时满足：

- question 仍 pending 且未过期；
- session、turn 和当前进程 resolver 一致；
- 每个 item ID 精确出现一次；
- 每项值非空、唯一，并满足单选/多选基数。

成功回答在 transaction 中关闭 question、恢复 turn 为 `running` 并发出 closed event，然后 resolver 才收到按 item 顺序排列的答案。

取消、timeout、supersede 和 shutdown 都关闭 durable question 并推动 turn 进入 stopping。迟到回答返回失败，不能唤醒后继 run。

Canvas scope confirmation 由 Host 生成固定选项；approval 是 Server 内部状态，不出现在 Agent tool schema，也不能由模型伪造。

## 9. Stop、Supersede 与 Shutdown

### 用户停止

Server 先以 compare-and-set 把指定 active turn 写为 `stopping/user`，关闭 pending question，再 interrupt SDK 并等待清理。确认终止后写 `cancelled/user_stop`。

### Supersede

新 steer 必须先 durable admission，才允许旧 run 进入 `stopping/superseded`。旧 finalizer 始终携带原 turn/run ownership，不能释放或覆盖 successor。

### Shutdown

1. 禁止新的 submit 和 pump。
2. 停止 HTTP 接纳并关闭 SSE listener。
3. interrupt 所有 active handles，等待每个 termination。
4. 对账遗留 active turn/question/publication。
5. 关闭 telemetry 和 SQLite，再释放 owner lock。

## 10. Terminal 与 Publication Fence

Agent Core 对一个 SDK query 只接受第一个 terminal decision，并等待 stream、MCP mutation 和 CLI cleanup 收敛。Server finalizer 再校验 session、turn 和 run ownership。

成功路径：

```text
capture immutable target bytes
  -> prepare publication markers
  -> atomically finish turn/message/generation/events
  -> commit publication markers
  -> release run slot
  -> pump successor
```

finalization 暂时失败时保留 run slot 和原 terminal result并重试。不能将同一结果改写成 `start_failed`，也不能提前启动后继。迟到 finalizer 只允许成为 no-op。

## 11. Bootstrap、SSE 与启动对账

Bootstrap 返回当前完整投影和 cursor。SSE event 具有 session-local 单调 `seq`，Web 只应用当前 session 且连续的事件。cursor 过期或超前时，Server 发送 `stream.reset`，Web 丢弃旧投影并重新 bootstrap。

Server 启动顺序：

1. 获取 data-root owner lock。
2. 打开且只接受当前 SQLite schema。
3. 将遗留 active turn 对账为 interrupted，关闭 pending question；queued turn 保留。
4. 根据 succeeded turn 恢复或丢弃 Canvas publication marker。
5. 启动 HTTP 后 pump 各 session 的 queued work。

Canvas 投影来自 SQLite，不在启动时通过扫描 workspace 猜测 Frame。Scanner 只为当前 owned generation targets 提供内部完成证据。

## 12. 必须保持的不变量

1. 每个 session 最多一个 active turn。
2. FIFO 由 admission sequence 决定，不依赖 wall-clock timestamp。
3. 每个非 recover design turn 最多一个 GenerationBatch。
4. intent accepted 前不分配 target、不开放写根。
5. source Frame、revision、target 和 generation identity 全链路一致。
6. 技术恢复复用原 generation；新用户修改创建新 generation。
7. dependent turn 不消费 producer 半成品。
8. question、Agent event、terminal result 和 finalizer 都受 turn ownership fence 保护。
9. 用户停止不是 failure，diagnostic 也不是公开生命周期事实。
10. Web 只通过 bootstrap + cursor SSE 对账，不维护第二事实源。
