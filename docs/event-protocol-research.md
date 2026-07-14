# Event 协议调研：当前项目 · opencode · Claude Agent SDK

> 调研范围：后端发送给前端的 event `type`/`content` 形态，对比 `../opencode` 与 Claude Agent SDK。
> **状态：已被 Event 协议重构（Resume + Message/Part）取代，请勿再按本文结论改代码。**
> 现行契约见 `packages/shared/src/sse.ts`、`packages/shared/src/message.ts` 与 `docs/architecture.md` §3。

---

## 一、当前项目（trae-design-clone）：SSE 协议事实

### 1.1 类型契约

`packages/shared/src/sse.ts:71-92` —— `SSEEvent` 是 discriminated union，末尾兜底 `{ type: string; data: unknown }`。

| `type` | `data` 形态 | 触发源 | 前端消费 |
|---|---|---|---|
| `metadata` | `{ messageId, turnId, model }`（model 硬编码 `"claude"`） | `sdk-message-handler.ts:74-82`（system/init） | **未消费** |
| `plan_item` | 完整 `PlanItem` 对象（13 字段） | `plan-builders.ts` 系列 | 是（`useAgentEvents.ts:102`） |
| `page_generating` | `{ pageId, title, description?, path?, deviceType?, needsResume?, resumeAgentId? }` | `.design` 解析（`sdk-message-handler.ts:381-391`）+ 周期扫描 | 是 |
| `page_generated` | `{ pageId, path, html, title, deviceType? }` —— **整段 HTML** | Write 工具触发（`workspace-scanner.ts:212-221`） | 是 |
| `sub_agent_status` | `{ status: 'success'\|'error'\|'pending', description?, toolUseId?, progress?, agentId? }` | task_progress / result 子分支 | 是 |
| `ask_user_question` | `{ questions: AskUserQuestionItem[] }` | `routes/sessions.ts:362` | 是 |
| `steer` | `{ text }` | `routes/sessions.ts:432-435` | 是 |
| `finish` | `{ summary, outcome: 'ok'\|'aborted'\|'error' }` | `routes/sessions.ts:310-316` | 是 |
| `error` | `{ message, error?: AppErrorBody, toolName?, detail?, errorType? }` | `handleToolResultError` / `handleMainAgentError` | 是 |
| `session_status` | `{ occupancy, session }` | SSE 初始快照（`sessions.ts:517-521`） | 是 |
| `heartbeat` | `{ ts }` | 5s 周期 + 连接初始 | 否（keep-alive） |
| `main_agent_result` | `{ summary }` —— **内部事件** | `sdk-message-handler.ts:681-686` `as any` 强转 | 否（`sessions.ts:228-233` 吞掉） |

**协议非封闭**：`union` 末尾的 `{ type: string; data: unknown }` + `as any` 强转 + 实际 emit 但前端不消费的 `metadata`/`token_usage`/`context_usage` —— 三处不一致。

`SSEEvent` union 中曾声明 `token_usage` / `context_usage`（`sse.ts:75-78`），但**生产路径无任何代码 emit** —— 属于"预留但未实现"。

### 1.2 SDK 消息 → SSE 事件 转换路径

```
SDK query() iterator
  ↓ for-await
agent.ts:578-589 handleSDKMessage(msg, ctx)
  ├─ system/init         → metadata
  ├─ assistant (顶层)
  │     ├─ thinking block → plan_item (thinking)
  │     ├─ text block     → plan_item (text, 跳过 ``` 开头)
  │     └─ tool_use block → plan_item (tool_calling)
  ├─ assistant (parent_tool_use_id 非空)
  │     ├─ thinking       → plan_item (sub_agent_message, hide=true)
  │     ├─ tool_use       → plan_item (sub_agent_message) + sub_agent_status
  │     └─ text           → plan_item (sub_agent_message)
  ├─ user (tool_result)  → plan_item (tool_result)  [前端按 toolUseId 合并回 tool_use]
  ├─ result (子)         → sub_agent_status (完成 / 失败)
  ├─ result (主)         → main_agent_result（内部吞掉）+ promptQueue.done()
  └─ task_progress / task_notification → sub_agent_status

emitSSE(sessionId, event) → writeSSE(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`)
  ↓
前端 useAgentEvents.ts:99 handleSSEEvent switch (穷举 9 个 type，其余静默丢弃)
```

证据：
- `packages/agent-core/src/sdk-message-handler.ts:47-65` switch on `msg.type`
- `packages/server/src/agent-state.ts:52-54` `emitSSE` 扇出到所有订阅回调
- `packages/server/src/routes/sessions.ts:558-560` `writeSSE` 写 `event:`/`data:` 行
- `packages/web/src/shared/api/client.ts:227-241` SSE reader 解析

### 1.3 数据丢失 / 抽象不一致问题

| 位置 | 问题 |
|---|---|
| `plan-builders.ts:27, 86, 101` | `thought` 截断 200 字符、`reasoning` 全量；前端必须靠这两个字段差还原完整内容 |
| `plan-builders.ts:147-156` | `extractToolResultText` 只抽 `{type:'text', text}` 块 —— **tool_result 的 image/pdf/document 块无法保留** |
| `plan-builders.ts:234` | `summarizeToolParams` 把 >300 字符的字符串截断为 `…`，原值丢失 |
| `sdk-message-handler.ts:171` | 跳过 ```` 开头的 text block；中间出现的 ```` 仍泄漏进 plan_item |
| `sdk-message-handler.ts:682` | `type: 'main_agent_result' as any` —— `SSEEvent` union 未声明该 type |
| `sdk-message-handler.ts:62-63` | `default` 分支把 `SDKPartialAssistantMessage` 整条塞进 `handleTaskProgress` —— **SDK 推的 stream_event（content_block_delta / text_delta / thinking_delta）全被丢弃**，thinking 大文本只能"突现" |
| `agent.ts:467` | `includePartialMessages: true` 已开启，但消费侧未处理 stream_event |
| `sessions.ts:127-130, 133-136` | busy 判断依赖进程内 `runningAgents` Map；进程重启后只剩 `meta.json` 中的 `running`，前端无法区分 |
| `AgentTimeline.tsx:181-273` | `mergeToolResults` 按 `toolUseId` 合并 —— `Agent/Task/TaskOutput` 跳过合并，靠 `hide=true` 后由 `sub_agent_message` 重组；语义靠两层数据结构隐含 |

---

## 二、上级目录 opencode（`../opencode`）作为参照

### 2.1 顶层数据模型

`packages/schema/src/session-message.ts:200-213` —— `Message` 是 tagged union，**持久化形态**：

```
User | Synthetic | System | Shell | Assistant | AgentSwitched | ModelSwitched | Compaction
```

`Assistant.content: AssistantContent[]`：`TextPart` / `ReasoningPart` / `ToolPart`（`ToolState = pending|running|completed|error` 联合）。

### 2.2 传输协议

`packages/opencode/src/server/routes/instance/httpapi/handlers/event.ts:1-100` —— 单一 SSE 通道，事件类型（`packages/sdk/js/src/v2/gen/types.gen.ts:5141-5317`）：

- **全量**：`message.updated`（带 `info: Message`）/ `message.part.updated`（带 `part: Part`）
- **增量**：`session.next.text.delta` / `session.next.reasoning.delta` / `session.next.tool.input.delta` / `message.part.delta`
- **元数据**：`session.compacted` / `session.diff` / `session.error`（错误**绑定**到 message，不是独立 type）
- **心跳**：`server.heartbeat`（10s）

`Part` 联合（`types.gen.ts:627-639`）：
`TextPart | SubtaskPart | ReasoningPart | FilePart | ToolPart | StepStartPart | StepFinishPart | SnapshotPart | PatchPart | AgentPart | RetryPart | CompactionPart`

### 2.3 关键设计选择

1. **消息 / Part 双层**：每个 Part 有独立 `id` + `messageID` + `sessionID`；更新是 part 级别，便于并发同名工具。
2. **EventV2 pub-sub + durable 版本**（`packages/core/src/event.ts:14-150`）：`Event.define({type, durable:{version, aggregate}, schema})` → 事件 type 带 `.版本号` 后缀（如 `message.updated.1`）。
3. **错误绑定到 message**：`Assistant.error: UnknownError | MessageAbortedError | MessageOutputLengthError | ...`，不通过独立事件。
4. **`parent_tool_use_id` + `parent_agent_id`** 在 `SessionMessage` 上是显式字段。
5. **groupParts**（`packages/session-ui/src/components/message-part.tsx:658-700`）：连续 context 工具合并为 `context` group —— 与本项目 `AgentTimeline.tsx:341-358` 同款做法。
6. **不写内部幽灵事件**：opencode 没有 `main_agent_result` 这种"前端不知情"的 type。

---

## 三、Anthropic 官方 Claude Agent SDK 推荐

数据源：`code.claude.com/docs/en/agent-sdk/...`（`docs.claude.com` 已 301 至此）。引用均经 WebFetch 验证。

### 3.1 SDKMessage 类型

| 类型 | 关键字段 |
|---|---|
| `SDKSystemMessage` | `type:'system'`, `subtype`, `capabilities`（如 `interrupt_receipt_v1`）, `tools`, `model`, `cwd` |
| `SDKAssistantMessage` / `SDKUserMessage` | `type`, `uuid`, `session_id`, `message: { role, content: ContentBlock[] }`, `parent_tool_use_id: string \| null`, `parent_agent_id: string \| null`（v2.1.202+） |
| `SDKResultMessage` | `type:'result'`, `subtype`（`success` / `error_max_turns` / `error_during_execution` / `error_max_budget_usd` / `error_max_structured_output_retries`）, `result?`, `is_error?`, `errors?`, `duration_ms`, `num_turns`, `session_id`, `total_cost_usd`, `usage`, `permission_denials`, `structured_output?` |
| `SDKPartialAssistantMessage` | `type:'stream_event'`, `event: BetaRawMessageStreamEvent`, `parent_tool_use_id: null`, `uuid`, `session_id`, `ttft_ms?` |
| `SDKCompactBoundaryMessage` | `type:'compact_boundary'`, `uuid`, `session_id` |

注意：`SDKResultMessage.subtype` 枚举在本项目 `agent.ts:630-641` 的处理与官方完全对齐。

### 3.2 流式：增量是 `content_block_delta`，不是 `content_delta`（关键分歧）

官方 `streaming-output.md` 直接给出：

```ts
for await (const message of query({
  options: { includePartialMessages: true }
})) {
  if (message.type === "stream_event") {
    const event = message.event
    if (event.type === "content_block_delta") {
      if (event.delta.type === "text_delta")       process.stdout.write(event.delta.text)
      if (event.delta.type === "thinking_delta")    // 同上
      if (event.delta.type === "input_json_delta")  // 累积 partial_json
    }
  }
}
```

- `event` 字段类型 = `BetaRawMessageStreamEvent`（Messages API streaming）
- 事件序列：`message_start` → `content_block_start` → `content_block_delta`×N → `content_block_stop` → `message_delta` → `message_stop`
- **delta 嵌套层级是 `event.delta`，delta 自身 `type: 'text_delta'|'thinking_delta'|'input_json_delta'`**

> 与 opencode 不同范式：官方嵌套 envelope（start/delta/stop 三阶段），opencode 扁平 `message.part.delta` + 携带 `partID`。

### 3.3 sub-agent

`subagents.md`：

- "Claude invokes subagents through the Agent tool. To detect when a subagent is invoked, check for `tool_use` blocks where `name` is `"Agent"`. Messages from within a subagent's context include a `parent_tool_use_id` field."
- "The tool name was renamed from `"Task"` to `"Agent"` in Claude Code v2.1.63. Current SDK releases emit `"Agent"` in `tool_use` blocks but still use `"Task"` in the `system:init` tools list and in `result.permission_denials[].tool_name`. Checking both values in `block.name` ensures compatibility."
- `forwardSubagentText: false`（默认）只转发 `tool_use`/`tool_result` blocks，不转发 thinking/text；启用则带 `parent_tool_use_id`。

### 3.4 canUseTool / AskUserQuestion

`user-input.md`：

- `canUseTool(toolName, input, { signal, suggestions?, toolUseID, agentID?, requestId })` → `{ behavior: 'allow'|'deny', updatedInput?, updatedPermissions?, message? }`
- AskUserQuestion 触发条件 `toolName === "AskUserQuestion"`；input 形如 `{ questions: [{ question, header, options:[{label, description, preview?}], multiSelect }] }`
- "AskUserQuestion is not currently available in subagents"

### 3.5 官方推荐的"事件/消息双层投影"——其实没有

官方并未推荐"投影成 Message+Part"或"扁平 type 集合"——这是消费方的自由。官方原始形态就是 `message.content[]`（Anthropic Messages API 的 blocks）。前端消费时可二选一：

- **直用**：TypeScript 联合类型穷举 `message.type`，前端按 `block.type` 渲染（`streaming-output.md` 示例）。
- **投影**：类似 OpenCode，做成持久化 + 增量双通道。

---

## 四、补充：Anthropic 官方 Claude Agent SDK 关于"历史消息前端展示"的内容

问题：Claude Agent SDK 文档是否给"前端如何展示历史消息"的指南？

**直接答案**：**没有专门的前端渲染指南**。SDK 文档给你：
1. **如何取**历史消息（`getSessionMessages` / `listSessions` / `SessionStore.load`）
2. **消息结构**（`SessionMessage` 类型、`ContentBlock` 联合）
3. **如何对付 compaction**（`getSessionMessages` vs `store.load` 的差异）

但**如何把历史消息渲染到 UI 是消费方自由**，没有任何官方示例涉及"聊天界面渲染"、"消息气泡组件"、"折叠/分组"。

### 4.1 SDK 给你的 API 接口（确定）

来源：`code.claude.com/docs/en/agent-sdk/sessions`、`/en/agent-sdk/session-storage`、`/en/agent-sdk/agent-loop`。

**枚举与读取**：

| 函数 | 用途 | 备注 |
|---|---|---|
| `listSessions({ sessionStore? })` | 列出会话（含 `mtime`），用于"会话选择器" | sessions.md 明确："Use them to build custom session pickers, cleanup logic, or transcript viewers" |
| `getSessionMessages({ sessionId, sessionStore? })` | 获取**压缩后**的消息链 | "returns the linked message chain the agent would see on resume. After auto-compaction, earlier turns are replaced by a summary" |
| `getSessionInfo({ sessionId, sessionStore? })` | 单个会话元数据（title / cwd / createdAt 等）| sessions.md 提及 |
| `renameSession(...)` / `tagSession(...)` | 给历史会话加标题 / 标签 | 用于"会话选择器" |
| `store.load(key)` | 拿**原始**未压缩 transcript | 与 `getSessionMessages` 区别见 §4.3 |

### 4.2 历史消息的结构（确定）

来源：`SessionMessage` 表（typescript.md）+ `SessionStoreEntry` 接口（session-storage.md）。

**`SessionStoreEntry`** 是**不透明** `JSON-safe {type:string; ...}` 对象 —— SDK 不强制形状，把"如何解析"留给消费方（session-storage.md："Treat them as opaque JSON-safe values: persist them in order and return them from `load` in the same order. ... `load` must return entries that are deep-equal to what was appended; byte-equal serialization is not required"）。

**每条消息的真实形状**与 SDKMessage 类型一致：`type` 字段取自 `system` / `assistant` / `user` / `result` / `stream_event` / `compact_boundary` 等。

每个持久化的 `assistant` / `user` 消息形如（typescript.md `SessionMessage` 表）：

```ts
type SessionMessage = {
  type: "user" | "assistant";
  uuid: string;                  // 唯一消息 ID
  session_id: string;            // 所属 session
  message: unknown;              // Anthropic Messages API 形态（role + content[]）
  parent_tool_use_id: string | null;     // subagent 归属
  parent_agent_id: string | null;        // v2.1.202+ 嵌套 subagent
}
```

`message.content[]` 块是 `text` / `thinking` / `tool_use` / `tool_result` 等（推回 Messages API 形态）。

### 4.3 Compaction 行为 —— **取历史时的关键陷阱**（确定）

session-storage.md：

> "`getSessionMessages` returns the post-compaction chain ... After auto-compaction, earlier turns are replaced by a summary, so a session whose store holds 503 raw entries may return 18 messages from `getSessionMessages`. For the full raw history, including pre-compaction turns and metadata entries, call `store.load(key)` directly."

含义：
- `getSessionMessages()` 给你**压缩后**视图 —— 早期 turn 被 summary 替代
- `store.load(key)` 给你**全量原始 transcript** —— 包括 compaction 前的 turn 与 metadata 条目

### 4.4 官方最接近"展示消息"的代码片段（确定）

唯一可见的渲染指引来自 `streaming-output.md` 中 Python 的"消息打印"模式 —— **不是历史加载**，而是**流式实时打印**，但展示了"按 `block.type` 分别处理"的最小套路：

```python
def print_response(message):
    if isinstance(message, AssistantMessage):
        for block in message.content:
            if isinstance(block, TextBlock):
                print(block.text)
    elif isinstance(message, ResultMessage):
        print(f"[done: {message.subtype}]")
```

`agent-loop.md` 的"Building an interactive UI?" 段落只有一行引导：

> "Enable [streaming](/en/agent-sdk/streaming-output) to show live text and tool calls as the loop runs."

没有 chat 组件 / 折叠 / 滚动 / 工具卡片的示例。

### 4.5 结论

- **官方 SDK 不提供"前端 UI 组件库 / 历史消息渲染组件"**。Claude Code CLI 自己在 TUI 渲染，但 SDK 没有把这部分抽出来。
- **如果你需要在前端展示历史消息**，必须自己实现：拉取 SDK 消息 → 按 `message.type` 分支 → 按 `block.type`（`text` / `thinking` / `tool_use` / `tool_result`）渲染 → 决定是否要"压缩前全量"用 `store.load` / "压缩后链"用 `getSessionMessages`。
- **本项目当前的折中方案**：把 SDK 消息**投影成自己的扁平 `PlanItem`/`SSEEvent` 协议**（见 §1），让前端只管自己的 type —— 不必直接处理 SDK 消息的 `ContentBlock` 联合。该投影的代价已在 §4.2（与 opencode 和官方对比）里列出。
- **官方真正仅推荐**的"会话列表 / 历史加载"是 `listSessions` + `getSessionMessages` 或自己实现 `SessionStore`。**前端聊天气泡、折叠卡片、时间线分组**这类"产品级"渲染，官方没意见也不背书。

---

## 五、最佳实践判断

### 4.1 三方对比

| 维度 | 官方 SDK 直用 | opencode 私有 | 本项目现状 | 评估 |
|---|---|---|---|---|
| 事件总线 | 不需要，yield SDKMessage | EventV2 pub-sub + durable | SSE 队列 + Map | 仅当多订阅者/持久化/SSE 补偿需要时才上总线；纯 CLI 不必 |
| 消息/Part 双层 | 否（blocks 即一切） | 是（`Message.info + Part[]`） | 否（扁平 `PlanItem` + 字段判别） | 双层利于增量、并发同名工具；扁平简单但 type 爆炸 |
| 增量 vs 全量 | 二者都给 | 二者都给（`message.part.updated` + `*.next.*.delta`） | **只给全量** | 思考大文本会"突现"是最大 UX 损失 |
| 类型契约 | 强类型联合 | Effect Schema + 版本号 | 弱（`as any` + 兜底 `unknown`） | 本项目多处类型层与运行时层不一致 |
| sub-agent 归属 | `parent_tool_use_id` 在 SDKMessage 字段上 | `SessionMessage.parent_tool_use_id` 字段 | 用 `PlanItem.parentToolUseId` + `subAgentMessageKind` 二字段推断 | 官方/opencode 都靠字段直挂；本项目靠二字段推断最脆弱 |
| 错误处理 | `SDKResultMessage.subtype` + `message.error` 绑定消息 | 同上 | 独立 `error` type + `terminalFailure` 闭包变量 | 绑消息可追溯，独立事件便于 toast 但丢上下文 |
| 内部事件泄漏 | 无 | 无 | `main_agent_result` 通过 `as any` 强转并被 routes 吞 | **反模式** |

### 4.2 本项目具体可改进点（按影响排序）

1. **删除 `main_agent_result` 幽灵事件**（`sdk-message-handler.ts:682`）。要么在 `SSEEvent` union 中显式声明并加 `internal: true` 字段让前端明确过滤；要么删除、合并进 `finish.summary`。
2. **补 `SDKPartialAssistantMessage` 消费分支**。`includePartialMessages: true` 已开启但 `default` 分支把整条丢进 `handleTaskProgress`，建议至少补 `text_delta` / `thinking_delta` 流式事件，前端用 reconcile+accumulate 模式渲染 —— 与 `streaming-output.md` 示例一致。
3. **去掉兜底 `{ type: string; data: unknown }`**。SSEEvent union 末尾的兜底是隐患，新事件必须先扩 union。
4. **`PlanItem.thought` / `reasoning` 拆分**为 `summary` / `fullText`，与官方 `block.thinking` + `block.text`、OpenCode `ReasoningPart.text` 同构，避免三处"截断 vs 全量"歧义。
5. **tool_result 多模态保留**：`extractToolResultText` 改成保留 `block.content[]` 原值，前端按 block type 渲染。
6. **错误类型下沉到协议层**：定义 `ResultErrorType` 联合（`'api_error' | 'tool_error' | 'context_overflow' | 'refusal' | ...`），路由层用 switch 而非字符串匹配。
7. **统一 `steer` 协议**：当前 `{text}` 与 SDK 注入的 `SDKUserMessage` 脱钩，应暴露完整 `{ type:'user', message:{...}, parent_tool_use_id:null }` 让前端可见。

### 4.3 综合建议

**「和 Anthropic 生态对齐」最简路径**：直接消费 `SDKMessage` 联合；前端按官方类型 switch；增量走 `BetaRawMessageStreamEvent.content_block_delta`；错误靠 `SDKResultMessage.subtype` + `message.error`。**不发明中间事件总线、不发明新事件 type 名**。这是 Claude Code CLI 自己用的模式，零抽象成本。

**「enterprise-grade（可观测+持久化+多端）」路径**：OpenCode 模式 —— EventV2 持久化 pub-sub、消息/Part 双层模型、增量+全量双通道、错误绑消息、版本化事件 type。前端按 Part.id 单独渲染。

**本项目当前选择介于两者之间，倾向"为前端体验重塑协议"** —— 这是合法选择，但代价是：
- 协议层维护负担（sse.ts / plan-builders / session.ts）；
- `as any` + 兜底泄露了"未对齐"；
- 子代理归属 / 增量 / 多模态三处可见差距。

**「保持协议层、改动最小」的收敛动作**：
1. 删 `main_agent_result`（用 `finish.summary` 替代）；
2. SSEEvent union 收紧到穷举，去掉 `unknown` 兜底；
3. `PlanItem` 拆分 `thought`/`reasoning` 为 `summary`/`fullText`；
4. 在 `sdk-message-handler.ts` 补 `SDKPartialAssistantMessage` 分支（至少补 `text_delta`）。

---

## 证据索引

### 当前项目

- `packages/shared/src/sse.ts:71-92` 协议 union
- `packages/shared/src/session.ts:59-98` `PlanItem` / `Message` 形态
- `packages/agent-core/src/sdk-message-handler.ts:1-758` SDK→SSE 桥接（特别是 `:62-65` default 分支、`:171` 文本过滤、`:681-686` main_agent_result、`:534-555` ToolOutputToolResult）
- `packages/agent-core/src/agent.ts:278-748` query 调度（特别是 `:413-486` buildSdkOptions 含 `includePartialMessages:true`、`:552-559` 周期扫描、`:583-650` handleResultMessage）
- `packages/server/src/routes/sessions.ts:195-440` 启动与 SSE 路由
- `packages/web/src/features/chat/useAgentEvents.ts:99-329` 前端消费
- `packages/web/src/features/chat/AgentTimeline.tsx:181-1193` 时间线合并/分组/渲染
- `packages/web/src/shared/api/client.ts:177-241` SSE reader

### opencode（`../opencode`）

- `packages/schema/src/session-message.ts:200-213` Message union
- `packages/opencode/src/server/routes/instance/httpapi/handlers/event.ts:1-100` 事件 SSE 端点
- `packages/sdk/js/src/v2/gen/types.gen.ts:5141-5317` 事件协议 + `627-639` Part union
- `packages/core/src/event.ts:14-150` EventV2 durable bus
- `packages/session-ui/src/components/message-part.tsx:617-700` Part 投影与 groupParts

### Anthropic 官方 Claude Agent SDK

- `https://code.claude.com/docs/en/agent-sdk/typescript` —— `CanUseTool` 签名、`SessionMessage` 表（含 `parent_tool_use_id` / `parent_agent_id`）
- `https://code.claude.com/docs/en/agent-sdk/streaming-output` —— `SDKPartialAssistantMessage` + `BetaRawMessageStreamEvent` 完整流程
- `https://code.claude.com/docs/en/agent-sdk/subagents` —— `Agent`/`Task` 双匹配、`forwardSubagentText` 语义
- `https://code.claude.com/docs/en/agent-sdk/user-input` —— `canUseTool`/`AskUserQuestion` 协议 + `PermissionResult` 形状