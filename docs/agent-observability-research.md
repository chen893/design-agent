# Agent 日志与观测方案调研

> 状态：Phase 1 已完成三轮真实验证；Phase 2/3 核心链路已实现，连通验收状态见 [Phase 2/3 验证记录](./agent-observability-phase2-phase3-validation.md)  
> 日期：2026-08-09  
> 范围：Web、Server、Agent Core、Claude Agent SDK/CLI、Provider、SQLite、SSE、OpenTelemetry 与 Langfuse

## 1. 结论

当前问题不是“系统完全没有持久化”，而是四类不同数据被混在了一起：

1. 项目的 Message/Part/Canvas/SSE 业务投影会进入 SQLite，可以支持页面刷新和事件重放。
2. Claude CLI 会在 `.claude/projects` 保存 Provider transcript，但它由 Provider 管理，不是完整运行日志。
3. Agent SDK iterator 中的 `system/*` 和其他运行消息大多没有进入项目协议，当前被静默丢弃。
4. 进程日志主要是 `console.*`，没有结构化字段、持久化、轮转和跨进程关联；自定义 spawn 还直接丢弃了 Claude CLI stderr。

因此，不能只给现有 `events` 表增加一个 `run.status` 事件，也不能只接入 Langfuse。目标方案应使用三条相互关联、职责不同的链路：

```text
本地运行真相：SDK 消息 + CLI 生命周期 + watchdog
  -> internal run diagnostics (SQLite)
  -> run status snapshot
  -> 脱敏后的 run.status (bootstrap + SSE + Web)

跨服务调用链：Server turn root span
  -> W3C trace context
  -> Claude CLI native OTel spans
  -> OTel Collector
  -> Langfuse traces

运维信号：结构化应用日志 + Claude CLI OTel logs/metrics
  -> OTel Collector
  -> 日志/指标后端或本地 JSONL
```

推荐结论：

- 本地 SQLite diagnostics 是状态判断、刷新恢复和事故取证的 SSOT。
- Langfuse 用于一轮 Agent 任务的 trace、模型请求、工具调用、token、成本和质量分析。
- Langfuse 不是通用日志库，也不能替代本地恢复状态、CLI stderr 或系统事件审计。
- 优先使用 Anthropic CLI 原生 OTel，不同时启用 OpenInference 的 Claude Agent SDK 自动插桩，避免重复 generation/tool span 和重复计费。
- 默认不采集 prompt、assistant 正文、tool 输入输出或 raw API body。

## 2. 当前事实

### 2.1 已经持久化的内容

修复前的 `RuntimeStore` schema v6 包含 `turns`、`messages`、`message_part_chunks`、`tool_errors`、`events` 等表。Agent Event 经 Server 校验、脱敏和投影后写入数据库，再通过带 cursor 的 SSE 重放给 Web。

这条链路适合用户可见状态，但不适合作为内部诊断日志：

- `events` 是浏览器公开协议，payload 必须稳定且用户安全；
- 每个 session 仅保留最近 10,000 条事件；
- Agent ingress 默认受每 turn 8 MiB 预算限制；
- 公共错误会刻意去掉原始 detail、路径、token 和 Provider 输出；
- SSE retention 和诊断 retention 的生命周期不同。

事故数据库中共有 1,972 条公开事件，类型主要是 `part.delta`、`part.upsert` 和 Canvas 投影，没有 SDK `system` 或 retry 记录。这与当前公共协议设计一致。

### 2.2 Provider transcript 不是运行日志

项目把 `CLAUDE_CONFIG_DIR` 固定到仓库 `.claude`，Claude CLI 默认会保存 JSONL transcript。SDK 也提供：

- `getSessionMessages({ includeSystemMessages: true })` 读取已写入 transcript 的 system notice；
- `SessionStore` 把 Provider transcript 镜像到外部存储；
- `store.load()` 读取 compaction 前的原始 transcript entries。

这些能力解决的是会话恢复和 transcript 归档，不保证记录 iterator 上出现的每个运行消息。

本次异常的 Provider session `d783f880-fb1d-4b7b-86ab-eb90ef4249b8` 有本地 JSONL。只检查结构字段后可见：

- 本地时间 15:33:51 是最后一条模型/工具相关 transcript entry；
- 15:53:08 是用户停止后写入的下一条 user entry；
- 中间没有 `api_retry`、`status`、错误或终态 entry。

所以不能依赖 transcript 解释这类断流。即使将来启用 `SessionStore`，实时 SDK system message 仍必须由宿主单独捕获。

### 2.3 SDK 消息在项目边界被丢弃（修复前基线）

调研时的 `handleSDKMessage()` 只实际处理：

- `assistant`
- `user`
- `result`
- `stream_event`

`case 'system'` 直接 `break`，其他顶层类型进入 `default` 后也直接结束。调研基线使用的 SDK 0.3.202 至少定义了以下重要信号：

| 信号 | 可解释的问题 | 当前结果 |
| --- | --- | --- |
| `system/init` | CLI 版本、模型、MCP 状态、permission mode | 丢弃 |
| `system/api_retry` | attempt、max retries、delay、HTTP status、稳定错误分类 | 丢弃 |
| `system/status` | requesting、compacting、compact 结果 | 丢弃 |
| `system/session_state_changed` | running、requires_action、idle | 丢弃 |
| `system/compact_boundary` | 自动/手动压缩、前后 token、耗时、错误 | 丢弃 |
| `system/permission_denied` | 被拒工具及原因 | 丢弃 |
| `system/mirror_error` | SessionStore 镜像失败 | 丢弃 |
| `system/worker_shutting_down` | CLI worker 主动退出原因 | 丢弃 |
| `rate_limit_event` | 额度或订阅限流状态 | 丢弃 |
| `auth_status` | 认证状态和失败 | 丢弃 |
| hook/task/tool progress | 长任务和 hook 是否仍活动 | 大部分丢弃 |

不是所有消息都应原样保存。`memory_recall.content`、hook stdout/stderr、local command output、文件名和 informational text 都可能含有用户内容、路径或凭据。但每个消息至少应保存安全 envelope 和发生事实，不能静默消失。

### 2.4 进程日志缺口

当前 Agent Core 和 Server 约有 95 处 `console.log/warn/error`：

- 字段格式不统一；
- 多数日志缺少 `turnId`、Provider session ID、trace ID 和 SDK message UUID；
- dev server 退出后日志不可检索；
- 没有轮转、保留策略和 dropped-event 计数；
- 同一句文字需要依靠人工 grep 关联。

更严重的是，`buildSdkOptions()` 虽然设置了 `stderr` callback，自定义 `ClaudeProcessTracker` 却使用：

```ts
stdio: ['pipe', 'pipe', 'ignore']
```

因此 Claude CLI stderr 根本到不了 SDK callback。CLI spawn error、exit code、signal 和最近 stderr 也没有形成耐久诊断。Anthropic 推荐的 `CLAUDE_CODE_OTEL_DIAG_STDERR=1` 在此实现下同样看不到。

## 3. Anthropic 官方观测能力

官方 Agent SDK observability 文档说明，真正产生 OTel 的是 SDK 启动的 Claude Code CLI 子进程，不是外层 SDK：

| Signal | 内容 | 开关 |
| --- | --- | --- |
| Traces | interaction、LLM request、tool、hook span | `OTEL_TRACES_EXPORTER` + `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1` |
| Logs | prompt、API request/error、tool result、权限和 MCP 审计事件 | `OTEL_LOGS_EXPORTER` |
| Metrics | token、cost、session、tool decision 等计数 | `OTEL_METRICS_EXPORTER` |

关键事实：

- `claude_code.llm_request` 包含 latency、token、最终 attempt 和错误。
- 每次内部重试还会形成 `gen_ai.request.attempt` span event，包含 attempt 和 client request ID。
- log signal 的 `claude_code.api_error` 只在请求最终失败时发出，中间 retry 不会逐条形成 api_error log。
- SDK 会把当前 W3C `TRACEPARENT/TRACESTATE` 传给 CLI，使 CLI interaction 成为应用 root span 的 child。
- Exporter 默认批处理；短进程或强杀可能丢最后一批 telemetry。
- Exporter 连接失败默认不影响 Agent，也可能静默丢数据。官方要求使用 `CLAUDE_CODE_OTEL_DIAG_STDERR=1` 检查 exporter 自身错误。
- 原始 prompt、assistant 正文、tool detail、tool content 和 raw API body 默认关闭。

调研基线的 SDK 0.3.202 捆绑 Claude Code 2.1.202。它满足 OTel stderr diagnostics 所需的最低版本 2.1.179，但低于多个后续修复版本：

- 2.1.212 改进 trace/event context 关联和 OTLP HTTP 兼容性；
- 2.1.214 改进第三方 gateway usage 计数、client request ID 和 content limit。

正式启用前应先固定升级目标版本并跑完整 SDK 回归，不能把当前 beta trace schema 当成永久公共契约。

实施阶段已固定升级到 Agent SDK 0.3.226，并完成 Agent Core、Server 的聚焦回归和类型检查。CLI enhanced telemetry 仍属于 beta，因此 Collector 和测试只依赖稳定的关联字段，不把完整 span schema 暴露为应用公共协议。

## 4. Langfuse 适配判断

### 4.1 数据模型映射

Langfuse 官方建议：

- 一个 trace 表示一个自包含工作单元；
- 多轮对话用 session 关联多个 trace；
- LLM 调用是 generation；
- 工具调用是 tool observation；
- 名称保持低基数和稳定，动态 ID 放 metadata；
- user ID、session ID、metadata、release、tags 等 trace 属性要传播到所有 span。

本项目推荐映射：

| 项目对象 | Langfuse 对象 |
| --- | --- |
| Design session | Langfuse session |
| 一个 runtime turn | 一个 trace |
| `RunCoordinator` 执行 | root agent/span `execute-design-turn` |
| 每次模型请求 | generation / `claude_code.llm_request` |
| Host/MCP/SDK tool | tool observation |
| retry | generation 下的 span event + 本地 diagnostic event |
| Canvas generation batch | trace metadata，不创建动态 span name |

核心关联字段：

```text
design.session_id
design.turn_id
provider.session_id
generation.batch_id
assistant.message_id
sdk.message_uuid
tool.use_id
trace_id
span_id
process.pid
```

Trace name 应使用 `execute-design-turn` 这类稳定值，不能把 turn ID、模型名或 retry 次数拼进 name。

### 4.2 选择原生 OTel，不做双重自动插桩

Langfuse 的 Claude Agent SDK JS/TS 指南目前展示的是第三方 OpenInference `ClaudeAgentSDKInstrumentation`。Anthropic 最新文档同时提供 CLI 原生 OTel，且原生路径能看到 CLI 内部的 model request、retry attempt、tool permission 和 MCP 事件。

建议选择：

1. Server 创建 runtime turn root span。
2. Anthropic SDK 自动传播 W3C trace context 到 Claude CLI。
3. Claude CLI 原生 OTel 记录内部 spans/logs/metrics。
4. OTel Collector 分流不同 signal。
5. Langfuse 只接收 traces。

不要同时启用 OpenInference query 自动插桩和 Claude CLI enhanced tracing，否则同一模型请求可能出现两套 generation/tool observations，造成 UI 噪声、错误层级和 billable unit 增长。

### 4.3 Langfuse 不是完整日志后端

Langfuse 官方 OTLP endpoint 当前明确面向 traces：

- endpoint：`/api/public/otel` 或 `/api/public/otel/v1/traces`；
- 支持 OTLP HTTP/JSON 和 HTTP/protobuf；
- 不支持 OTLP gRPC；
- v4 实时 ingestion 需要 `x-langfuse-ingestion-version=4`。

因此推荐通过 Collector 分流：

```text
traces  -> Langfuse
logs    -> Loki/ClickHouse/其他日志后端，或本地轮转 JSONL
metrics -> Prometheus/Grafana，或现有指标后端
```

如果暂时不引入完整运维栈，第一阶段仍可只使用 SQLite diagnostics + 轮转 JSONL，并把 traces 发送到 Langfuse。不能为了“只用一个平台”而丢掉 runtime logs 和 metrics。

### 4.4 MiniMax Provider 的限制

当前 Claude CLI 通过 Anthropic-compatible MiniMax endpoint 工作，不是 Anthropic 原生 API：

- Provider request ID/client request ID 可能缺失，不能把它们作为唯一关联键；
- Langfuse 可能没有 `MiniMax-M3` 的内置价格，自动成本不一定正确；
- Anthropic 的 cost metric 本身也是估算值，官方账单应以实际 Provider 为准；
- token usage 和 model name 应与 SDK result/Provider response 做对账，并在 Langfuse 配置自定义模型价格。

所以本项目自己的 `turnId`、SDK message UUID 和 Provider session ID 必须始终存在，不能把可观测性绑死在 Anthropic request ID 上。

## 5. 目标本地数据模型

### 5.1 独立 internal diagnostics

Phase 1 以 schema v7 新增内部表，而不是把原始系统消息塞进公开 `events`：

```text
run_diagnostics
  id                  integer primary key
  turn_id             text not null
  session_id          text not null
  diagnostic_seq      integer not null
  source              sdk | cli | host | server | watchdog | telemetry
  name                stable low-cardinality name
  severity            debug | info | warn | error
  observed_at         epoch milliseconds
  elapsed_ms          monotonic elapsed time since turn start
  sdk_message_uuid    optional
  trace_id             optional
  span_id              optional
  payload_json         redacted, versioned payload
  payload_bytes        original serialized size
  payload_sha256       optional digest of original payload
  schema_version       integer

unique(turn_id, diagnostic_seq)
index(turn_id, observed_at)
index(name, observed_at)
```

另建或维护一份每个 active turn 的状态快照：

```text
run_status_snapshots
  turn_id
  phase
  health
  last_transport_at
  last_progress_at
  retry_attempt
  retry_max
  retry_at
  retry_reason
  provider_status
  cli_state
  updated_at
  last_diagnostic_id
```

公开 `run.status` 只由 snapshot 脱敏产生，进入现有 bootstrap/SSE。Web 不读取 `run_diagnostics.payload_json`。

Phase 2 随后直接升级到 schema v8，在 `turns` 增加 `trace_id/root_span_id`，在 `run_diagnostics` 增加 `trace_id/span_id`。不兼容 v6/v7，也不删除旧库。Server 遇到非当前 schema 会明确拒绝启动；验证和后续使用应切换到新的 `DESIGN_AGENT_DATA_ROOT`。

### 5.2 每个 SDK message 都留 occurrence，内容按风险分级

原则不是“所有 JSON 原样保存”，而是“每个消息的发生事实都不能丢”：

| 类别 | 保存策略 |
| --- | --- |
| `api_retry`、status、session state、compact、rate limit、permission denied | 保存完整安全字段 |
| assistant `error`、result error、CLI exit/spawn error、watchdog | 保存分类、状态码、exit code、signal、bounded detail |
| init | 每 turn 一条，保存版本、模型、MCP status、permission mode；路径归一化 |
| hook/task/tool progress、thinking token | 合并或节流，保存最新值和 dropped count |
| hook stdout/stderr、informational、local output | 默认只保存级别、字节数、hash 和安全摘要 |
| memory recall、prompt suggestion | 不保存正文，只保存 count/scope/size/hash |
| unknown SDK type/subtype | 保存 envelope、key 列表、size、hash，发 warn；通用 redactor 后最多保留 16 KiB |

每个 diagnostic payload 都应经过共享 allowlist/redactor，并记录：

- 被删除字段列表；
- 是否截断；
- 原始字节数；
- 原始 payload digest；
- SDK 和 CLI 版本。

这样既能发现 SDK 升级新增了未知字段，又不需要把用户项目内容完整写入日志。

### 5.3 stderr 和进程生命周期

`ClaudeProcessTracker` 应负责：

- `stderr` 改为 pipe；
- 按行发送结构化 CLI diagnostic；
- 保留 bounded ring buffer，例如最近 64 KiB；
- 对 token、Authorization、API key、URL query、绝对 workspace 路径做脱敏；
- 记录 spawn timestamp、pid、exit code、signal、spawn error；
- 记录 `stderr_truncated` 和 dropped bytes；
- 将 `CLAUDE_CODE_OTEL_DIAG_STDERR=1` 的 exporter 错误单独分类为 `telemetry.export_error`。

stderr 不能直接无界写进 SQLite，也不能原样转给浏览器。

## 6. 状态判断与用户显示

必须分离三个状态轴：

1. Turn lifecycle：queued、running、waiting_for_user、stopping、terminal。
2. Provider run phase：connecting、requesting、thinking、generating、tool_running、retrying、stalled。
3. Browser transport：connecting、connected、reconnecting、offline。

关键时间：

- `lastTransportAt`：任何 SDK/CLI 信号，包括 `api_retry` 和 status。
- `lastProgressAt`：用户可见内容、有效 thinking delta、工具状态变化或 Canvas 产出。
- `lastProviderResponseAt`：Provider stream 的 message/delta。
- `lastToolProgressAt`：工具执行进展。

判定规则：

- 收到 `api_retry`：phase=`retrying`，health=`degraded`，展示 attempt 和下一次 retry 时间。
- 没有业务 progress 但仍有 retry/status/CLI signal：只能叫“仍在请求或重试”，不能叫“已断开”。
- 没有 progress 超过 soft threshold：phase=`stalled` 仅提示，不自动终止。
- CLI exit、spawn error、iterator 未预期异常或 result error：确认连接终止。
- waiting_for_user：暂停 stall 计时。
- 仅 Browser SSE 断开：显示“正在重新连接本地服务”，不能改写 Provider phase。
- overall turn deadline 或明确 hard transport timeout 才触发宿主停止；soft stall 不停止任务。

建议用户文案只显示产品语义：

```text
正在请求模型
模型服务暂时不可用，正在重试 2/3
长时间没有新内容，但连接仍在
模型连接已结束，可以从现有结果继续
正在重新连接本地服务
```

用户界面不展示 `<project>/`、CLI、SDK iterator、OTLP 等实现词。高级诊断面板可以显示 turn ID、时间线、错误分类和 Langfuse trace 链接，但默认折叠且不暴露真实路径/密钥。

## 7. 恢复语义

观测方案必须服务于恢复，不能只“看见失败”：

| 观测结果 | 行为 |
| --- | --- |
| retry signal 持续，CLI 存活 | 保持当前 turn，不调用 `reinitialize()`，允许用户停止 |
| Browser SSE 断开 | EventSource 重连 + cursor replay，不触碰 SDK query |
| CLI 退出且没有 terminal result | turn 标记为 recoverable failure，保存最后 snapshot 和 diagnostics |
| Server 重启发现 running turn 无 owner | reconciliation 读取最后 diagnostic/CLI 状态，终结为 interrupted/recoverable |
| 用户点击恢复 | 创建新的 recover turn，使用 Provider session resume 或持久上下文重启 |

`reinitialize()` 只恢复 SDK 控制通道和能力协商，不能续接已经断掉的 token stream。恢复后的任务必须是新的 runtime turn，并明确关联 `sourceTurnId`，不能把它伪装成原 turn 继续输出。

## 8. OTel 与 Langfuse 接入细节

### 8.1 Root span

在 `RunCoordinator` 真正取得 turn ownership 后创建 root span，而不是复用很早就返回的 HTTP admission span：

```text
name: execute-design-turn
trace id: 由 OTel 生成，并与 root span id 一起持久化到 turn
session id: Design session UUID
attributes:
  design.turn_id
  design.task_kind
  design.recovery_mode
  design.skill_id
  design.provider
  design.model
  deployment.environment
  service.version
```

不要记录 prompt 或 workspace absolute path。Canvas logical page 数量、tool count、retry count 可以在终态写成数值 attribute。

### 8.2 Collector

推荐 Collector，而不是让每个 CLI 直接连多个外部后端：

- 一个统一 endpoint 和凭据边界；
- traces/logs/metrics 分流；
- resource attribute、redaction、filter、batch、retry 和 memory limiter 集中配置；
- Langfuse 不可用时不影响 Agent 主流程；
- 可以检测 queue/drop/export failure。

Langfuse traces exporter 使用 HTTP/protobuf，并带 Basic Auth 和 `x-langfuse-ingestion-version=4`。Logs/metrics 使用各自后端，不发往 Langfuse trace endpoint。

### 8.3 隐私默认值

生产默认必须保持：

```text
OTEL_LOG_USER_PROMPTS=0
OTEL_LOG_ASSISTANT_RESPONSES=0
OTEL_LOG_TOOL_DETAILS=0
OTEL_LOG_TOOL_CONTENT=0
OTEL_LOG_RAW_API_BODIES unset
```

特别禁止默认启用 `OTEL_LOG_RAW_API_BODIES`。它会包含完整 system prompt、历史 user/assistant turn 和 tool result，只适合经过批准、短期、隔离环境的事故取证。

Langfuse JS mask 主要处理通过 Langfuse span processor 的 input/output/metadata。Claude CLI 直接发往 Collector 的 spans/logs 不经过这个 mask，所以真正的统一脱敏必须在数据产生侧和 Collector 两层完成。

## 9. Dashboard、告警与 SLO

首批 dashboard：

- turn success/cancel/failure/recover rate；
- Provider retry rate、attempt distribution、retry duration；
- time to first stream event、time to first user-visible progress；
- p50/p95 turn duration、LLM duration、tool duration；
- no-progress duration；
- CLI unexpected exit、watchdog stop、orphan reconciliation；
- token usage 和 Provider 对账后的 cost；
- tool error rate，按稳定 tool name/error code 聚合；
- telemetry export success/drop/queue length。

首批告警：

- `api_retry` 连续增长或 retry exhausted；
- active turn 超过 soft stall 且没有 waiting-for-user；
- CLI 非预期 exit 或 iterator 无 terminal；
- Server 启动发现 orphan active turn；
- OTel exporter 连续失败；
- Langfuse/日志后端持续 NO_DATA；
- diagnostics 被截断或 dropped 数量异常增长。

Langfuse Monitor 可以覆盖 generation latency、cost、count 和 NO_DATA，但本地 stuck turn、CLI stderr 和 Collector export failure 仍需应用/指标侧告警。

## 10. 分阶段实施

### Phase 0：锁定失败测试（已完成核心项）

- 用 fake clock 驱动 `api_retry -> soft stall -> progress -> terminal`。
- 验证 retry 只更新 transport，不伪装成业务 progress。
- 验证 waiting-for-user 暂停 stall。
- fake child process 覆盖 stderr、spawn error、exit code/signal、buffer 截断。
- 验证 unknown SDK type 至少形成 envelope diagnostic。

### Phase 1：本地诊断和真实状态（核心链路已完成）

- 直接启用 schema v7、`run_diagnostics` 和 turn status snapshot；不兼容旧数据。
- 处理 SDK system、assistant error 和目前忽略的顶层消息。
- 修复 CLI stderr/exit 捕获。
- 把 scattered console 逐步替换为带 context 的结构化 logger。
- 增加公开 `run.status`、bootstrap snapshot 和 Web 三轴状态展示。
- 完成断流、retry、hard failure 和恢复状态机。

已完成 retry、双时钟 watchdog、assistant error、CLI stderr/exit、状态 snapshot、bootstrap/SSE 和 Web 展示。尚待把其余低优先级 SDK system envelope 与 scattered console 统一为结构化 logger。

### Phase 2：OTel pilot（实现与在线连通验收完成）

- 评估并固定较新的 Agent SDK/Claude CLI 版本。
- 部署本地 OTel Collector。
- Server 创建 turn root span并验证 W3C parent/child。
- 仅开启结构化 traces、logs、metrics，不开启内容字段。
- 用 fake Provider retry 验证 `gen_ai.request.attempt` 和本地 `api_retry` 能按 turn 对齐。
- 验证 Collector/Langfuse 不可用不会影响 Agent，且 export error 可见。

已完成 SDK 0.3.226 升级、Server root span、SDK W3C context 注入、CLI 原生 traces/logs/metrics 环境、本地 Collector 配置、内容采集强制关闭、trace 字段持久化和 exporter failure diagnostics。真实 Agent Turn 已验证 Collector 不可用时仍成功，并能用同一 trace ID 关联 Turn、CLI exit/stderr 与 Server export error。Docker 恢复后的在线 Turn 进一步确认 Server root span 与 CLI interaction 的 W3C parent-child、本地三类信号落盘和 Collector 健康状态。

### Phase 3：Langfuse 与运维后端（数据面与自动化运营基线完成）

- traces 接 Langfuse，配置 Design session/turn metadata。
- 为 MiniMax 模型配置 token/cost 映射并与 Provider 账单抽样对账。
- logs/metrics 接选定后端或稳定的本地轮转方案。
- 建 dashboard、saved views、monitor 和 trace link。
- 设置采样、保留和删除策略。

已完成 Langfuse OTLP HTTP/protobuf exporter、Basic Auth、ingestion v4、持久队列/retry、Collector 侧敏感属性删除，以及 traces/logs/metrics 的本地轮转文件。应用子进程不接触 Langfuse 凭据。Langfuse Public API 已确认干净 trace 入站，CLI interaction 的父节点与 Server root span 一致。

Phase 3 后续已把 Claude CLI 的 `input_tokens/output_tokens/cache_*` 规范化为 Langfuse 能识别的 GenAI usage，并在 Langfuse 创建 MiniMax-M3 Standard/Large Context 两档价格模型。新的真实 trace 有 4 个 generation、22581 tokens 和 `$0.006298079999` calculated cost。`Design Agent Operations` dashboard 及 6 个 widget 通过 `/api/public/unstable` 以幂等脚本管理，Metrics API v2 门禁覆盖 Turn 数量、p95 时延、token 与窗口成本。采样在当前本地/pilot 环境保持 100%，本地信号按 14 天有界轮转。

Langfuse Monitor 和表格 saved view 尚无 Public API；Cloud retention 需要项目 UI 或组织管理 API，现有 project API key 不能修改。仓库用可执行 Metrics API 门禁覆盖自动监测，并记录 UI 配置规范，不能把尚未在平台 UI 创建的对象伪记为完成。

在线 canary 同时暴露并修复了一处隐私缺口：Claude CLI 的实际内容属性为 `user_prompt`、`prompt`、`response`、`llm_request.context` 和 `user.id` 等，而不是只有初版规则覆盖的 `claude_code.*` 名称。当前实现会从 Agent 子进程环境中删除内容采集变量，并在 Collector 对实际字段和保守 tool/raw 字段做第二层删除。受影响的远端 trace、本地 telemetry 文件和 exporter 队列已清理；新的 canary trace 未发现内容属性或正文 marker。Langfuse 凭据的历史暴露风险已记录；项目所有者决定继续使用现有密钥，因此轮换不作为本次验收阻塞项。

### Phase 4：质量闭环

- 把用户反馈、设计验收和是否需要恢复写成 score。
- 按 Skill/模型/版本比较 success、retry、时延和设计质量。
- 从真实失败 trace 生成回归用例，不直接把生产 prompt/raw body 复制到测试仓库。

## 11. 验收标准

一次与本事故相同的 Provider 异常发生时，系统必须能回答：

1. 当前 turn、Design session 和 Provider session 分别是什么。
2. CLI 进程是否仍存活，最后一次 transport/progress 分别是什么时间。
3. Provider 是否在 retry，第几次，原因、状态码和下次 retry 时间是什么。
4. Browser SSE 是否连接，这是否影响 Provider run。
5. CLI 是否退出，exit code/signal 和 bounded stderr 是什么。
6. 为什么 watchdog 没有或已经终止任务。
7. 刷新页面后为什么仍显示同一状态。
8. 哪个新 turn 恢复自哪个 source turn。
9. Langfuse 中哪条 trace 对应这个 turn，模型和工具时间花在哪里。
10. 哪些字段被脱敏、截断或丢弃，以及 telemetry exporter 本身是否健康。

只有这十项都可回答，才算解决“看起来卡住，但不知道在生成、重试还是断开”的问题。

## 12. 证据与官方文档

项目证据：

- `packages/agent-core/src/sdk-message-handler.ts`
- `packages/agent-core/src/agent.ts`
- `packages/agent-core/src/claude-process.ts`
- `packages/server/src/runtime-store.ts`
- `packages/shared/src/sse.ts`
- `packages/web/src/features/chat/useAgentEvents.ts`
- `docs/event-protocol-research.md`
- `claude-agent-sdk.md`

Anthropic：

- https://code.claude.com/docs/en/agent-sdk/observability.md
- https://code.claude.com/docs/en/monitoring-usage.md
- https://code.claude.com/docs/en/agent-sdk/typescript.md
- https://code.claude.com/docs/en/agent-sdk/session-storage.md
- https://code.claude.com/docs/en/agent-sdk/hosting.md
- https://code.claude.com/docs/en/agent-sdk/troubleshooting.md

Langfuse：

- https://langfuse.com/integrations/frameworks/claude-agent-sdk-js.md
- https://langfuse.com/integrations/native/opentelemetry.md
- https://langfuse.com/docs/observability/best-practices.md
- https://langfuse.com/docs/observability/data-model.md
- https://langfuse.com/docs/observability/features/masking.md
- https://langfuse.com/docs/observability/features/sampling.md
- https://langfuse.com/docs/observability/features/sessions.md
- https://langfuse.com/docs/observability/features/trace-ids-and-distributed-tracing.md
- https://langfuse.com/docs/observability/features/queuing-batching.md
- https://langfuse.com/docs/metrics/features/monitors.md



LANGFUSE_SECRET_KEY="sk-lf-..."
LANGFUSE_PUBLIC_KEY="pk-lf-..."
LANGFUSE_BASE_URL="https://us.cloud.langfuse.com"
