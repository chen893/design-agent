# Session、Turn 与 Canvas Generation 生命周期

> 状态：当前运行时合同，2026-08-05

## 1. 三个不同生命周期

系统不再用“用户消息时间点”同时代表执行、页面版本和 Canvas 状态。三类身份分别负责：

| 身份 | 含义 | 典型字段 |
| --- | --- | --- |
| Session | 用户持续对话与 Provider continuation 容器 | `sessionId` |
| Turn | 一次被接纳、排队、执行和终止的命令 | `turnId`, `requestId`, `predecessorTurnId` |
| GenerationBatch | design turn 对 Canvas 产生结果的计划与 targets | `generationId`, `intent`, `targets` |

Frame 是独立 Canvas 对象，拥有自己的 `frameId + snapshotRevision`。A、B、C 页面可以各自派生，不存在“一个用户消息时间点决定全项目当前版本”的隐式状态。

## 2. Turn 状态机

```text
queued -> starting -> running <-> waiting_for_user -> stopping
                         |                 |
                         +-----------------+
                                  v
              succeeded | cancelled | failed | interrupted
```

active states 为 `starting | running | waiting_for_user | stopping`。SQLite partial unique index 与 RunCoordinator 的 per-session slot 共同保证每个 session 最多一个 active turn。

公开 Session 只投影：

- `activity`：是否有 active turn；
- `activeTurnId` / `latestTurnId`；
- `lastResult`：最近终态；
- `recovery`：可恢复 source turn 与模式。

SDK handle、Question resolver 和 SSE listener 只在内存，不能成为刷新或重启后的业务事实。

## 3. 接纳事务

`POST /sessions/:id/turns` 接收 `{ requestId, intent }`。RuntimeStore 在一个 transaction 中：

1. 校验 session、strict schema 与资源选择；
2. 验证 `(sessionId, requestId)` 幂等；
3. 验证 steer/recover 上下文与 Canvas attachments；
4. 检查 intent bytes、queue count 和 queued bytes；
5. 分配 admission sequence，创建 queued turn；
6. 为 prompt/steer 创建 user message；
7. 将 Canvas attachments 同时写进 user message；
8. design task 创建 `planning` GenerationBatch；
9. 写 replayable events 并推进 cursor。

HTTP 只有在事务成功后返回。同 requestId + 同 intent 幂等返回；同 requestId + 不同 intent 返回冲突。recover 是控制命令，不伪造 user message。

## 4. Canvas Attachment

选择只在发送瞬间成为本轮输入。Web 的临时选择状态不影响已接纳 turn。

### Done Frame

```ts
{
  kind: 'canvas_frame'
  frameId: string
  snapshotRevision: string
  sectionId?: string
}
```

### Generating Frame

```ts
{
  kind: 'canvas_frame'
  frameId: string
  producingGenerationId: string
  sectionId?: string
}
```

### Section

```ts
{
  kind: 'canvas_section'
  sectionId: string
  members: Array<{ frameId: string; snapshotRevision: string }>
}
```

Admission 验证 attachment 属于当前 session。Section 必须精确包含该 Section 当前所有未归档 done members；重复、缺失、旧 revision 或跨 Section member 均拒绝。

Web 在输入框上方显示待发送选择，并允许单项移除。发送后 user message 回显持久化 attachment。旧的“把路径写进 contenteditable chip、实际 attachment 读取另一套 Canvas selection”机制已删除。

## 5. GenerationBatch 状态机

```text
planning
  -> awaiting_confirmation
  -> accepted
  -> generating
  -> publishing
  -> succeeded

terminal alternatives: failed | interrupted | blocked
```

### planning

Turn admission 只创建 batch，不创建 Frame，不用关键词或魔法页数预判输出。

### awaiting_confirmation

Agent intent 引用了未选择且无法从用户原文唯一定位的 source，或扩大了 Section 范围。RunCoordinator 生成明确的“参考/基于/新增数量”问题。回答属于同一 turn 的 durable Question control response，不创建第二条设计指令。

### accepted / generating

平台原子保存 intent digest、targets、generating Frames 与 Sections。文件物化完成后进入 generating，Agent 写权限才绑定到 manifest target。

### succeeded / failed / interrupted

只有所有 target Frame 都 done 且 turn succeeded 时 batch succeeded。未完成 target 在失败时变为 error，在取消/中断时变为 incomplete。已经 done 的 Frame 保留。

## 6. Claim 与依赖解析

Coordinator claim 最早 admission sequence 的 queued turn 前，会解析 generating Frame attachments：

- producer Frame 已 done 且 generationId 匹配：attachment 转为固定 snapshotRevision；
- producer 仍未成功：dependent GenerationBatch 标记 blocked；
- blocked turn 不启动模型，直接以明确失败终止；
- 不回退到 source 的其它 revision，也不读取半成品 sandbox。

这保证“基于正在生成的 B 再修改”不会与 B 并发写，也不会在 B 失败后悄悄改成基于 A。

## 7. Provider Continuation 与 Skill

Provider continuation 只从直接 predecessor 继承，并受 task kind 边界约束：

| 变化 | Provider conversation |
| --- | --- |
| design 内切换 Skill | resume 同一 conversation，注入新 user-turn Skill context |
| design 内切换设计库 | resume，同上 |
| design 与 skill_authoring 切换 | 新 conversation |
| `restart_with_context` | 新 conversation + durable context |

Skill 不进入 system prompt。RunCoordinator 以 `sessionId + providerSessionId` 关联最近成功应用的动态 context digest；内容没变时不重复注入，Server 重启后的首次 resume 保守补发。

新建 Provider session 的决策来源是职责/权限边界或明确恢复模式，不是“切换了设计方法”。

## 8. Prompt、Steer 与 Recover

### Prompt

携带完整 TaskSpec：design 包含 prompt、Skill ID、可选设计库和 attachments；skill_authoring 只包含 authoring prompt。

### Steer

Steer 是 durable FIFO successor，不向可能关闭的 SDK stream 临时注入。当前 run 完成 fenced finalization 后 successor 才启动。若有 Canvas selection，attachment 固定在 steer admission。

### Recover

Recover 只能引用同 session 最新可恢复 turn：

- `resume`：继续 Provider conversation；
- `restart_with_context`：从 durable messages/questions/failure summary 构建新 Provider context。

若 source turn 已接受 Canvas intent，recover 解析回原 GenerationBatch，复用原 Frame IDs 和 paths。它不会创建第二批视觉上一样的“重试版本”。

## 9. Canvas 技术重试

CanvasGenerationService 在 retry declaration 时：

1. 复用已保存 intent digest 和 manifest；
2. 检查每个 target project 的目录、`.design` 和 manifest HTML；
3. 完整 target 保留，包括失败前有价值的草稿；
4. 缺失 target 自动重建；
5. 符号链接、非目录、缺合同文件等冲突状态拒绝并保留现场；
6. 非 done/error Frame 重置为 generating；
7. 清除 batch `completedAt`，继续原 generation。

新用户修改指令与技术 retry 不同：前者创建新 GenerationBatch 和新 Frame。

## 10. CanvasOperation 生命周期

Canvas selection 在浏览器中是临时 UI 状态；移动、复制、归档、编组、取消编组和 Section 重命名是独立的 durable CanvasOperation，不创建 user message、turn 或 GenerationBatch，也不修改 Provider conversation。

```text
Web command + requestId + object updatedAt
  -> RuntimeStore transaction validates ownership/freshness
  -> computes before/after projection patch
  -> applies patch + appends Frame/Section events
  -> records applied operation and idempotent result
```

新 mutation 会把 redo 分支标记为 discarded。Undo 取最后一个 applied operation，Redo 取最早一个 undone operation；二者都先比较当前 projection 与 expected patch。比较失败说明对象已被后续操作更新，Server 返回冲突而不是强行覆盖。

## 11. Stop、Supersede 与 Shutdown

### 用户停止

Server 先把当前 turn 写为 stopping，再 interrupt SDK 并关闭 pending Question。终态是 `cancelled/aborted/user_stop`，不是 failure。planning batch 不创建 Frame；generating batch 保留 done target，其余变 incomplete。

### Supersede

新 steer 先 durable admission，再 interrupt 旧 turn。旧 finalizer 携带自己的 turn/run ID，不能释放或覆盖 successor。

### Shutdown

1. 禁止 submit/pump；
2. 停止 HTTP/SSE 接纳；
3. interrupt active handles；
4. reconcile active turns/questions；
5. 关闭 SQLite并释放 owner lock。

## 12. Question 生命周期

Question identity 为：

```text
sessionId + turnId + questionId + itemId
```

问题打开、回答、取消、timeout、supersede 和 shutdown 都写入 SQLite 与 cursor event。回答必须匹配 session、pending state、所有 item IDs 和当前进程 resolver。

Canvas scope confirmation 不是模型自造的自由问题：RunCoordinator 根据 intent 生成固定选项“按此范围生成/取消”，只有 Host 收到前者才以内部 `scopeExpansionApproved=true` 继续；该字段不出现在 Agent tool schema。

## 13. Terminal 与 Publication Fence

Agent Core 每个 SDK query 只接受第一个 terminal decision，并等待 iterator、MCP mutation 和 CLI cleanup 完成。Server finalizer 再校验 session/turn/run ownership。

成功路径：

```text
Artifact Store prepare publication
  -> SQLite transaction finishes turn/message/generation
  -> commit publication markers
  -> release run slot
  -> pump successor
```

若 SQLite finalization 暂时失败，run slot 保留并重试；不能把同一 SDK result改判成 startup failure，也不能提前启动 successor。

## 14. Bootstrap 与 SSE

Bootstrap 返回：

```text
session
turns
messages (including Canvas attachments)
pendingQuestion
canvasFrames
canvasSections
canvasGenerations
cursor
```

Web 只连续应用 cursor SSE：message/part/turn/Question/Frame/Section/Generation/error。`stream.reset` 触发完整 bootstrap。切换 session 后，旧 bootstrap、SSE reconnect、send/stop finally 都不能写入新 session 状态。

## 15. 启动 Reconciliation

Server 获取 owner lock 并打开 schema v6 后：

1. 将遗留 active turn 转为 interrupted；
2. 按 Provider ID 选择 resume 或 restart_with_context；
3. 关闭 durable pending Question；
4. 恢复/丢弃 publication manifests；
5. pump queued turns。

Canvas 当前投影来自 SQLite，不再启动时扫描 workspace 并凭文件猜测新增/删除 Canvas 对象。Scanner 只为当前 owned targets 提供生成证据。

## 16. 不变量

1. 每 session 最多一个 active turn。
2. 每 design turn 最多一个 GenerationBatch。
3. intent 未接受前不创建 target、不开放写权限。
4. Agent 内容变更只写新 target Frame。
5. source snapshotRevision 在 admission/intent/materialization/preview 四处保持一致。
6. user message attachment 与 Agent 实际 Canvas context 来自同一 durable GenerationBatch。
7. technical retry 不创建新 generation/Frame/path。
8. dependent turn 不消费 producer 半成品。
9. 迟到 event/result 不跨 turn/generation/frame ownership。
10. 浏览器不通过时间戳、文本或文件列表猜测版本。
11. Canvas metadata 操作不伪造 user message，也不改变 Provider continuation。
12. Undo/Redo 不覆盖与历史 expected projection 不一致的新状态。
