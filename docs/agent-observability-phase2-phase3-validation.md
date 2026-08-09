# Agent 可观测性 Phase 2/3 验证记录

> 日期：2026-08-10  
> 范围：Server root span、Claude CLI 原生 OTel、SQLite trace 关联、Collector、本地轮转文件、Langfuse exporter  
> 隐私：验证记录不保存 prompt、assistant 正文、tool 输入输出或凭据

## 1. 当前结论

Phase 2/3 的代码、部署配置和在线传输验收均已完成。真实 Agent Turn 同时验证了两种边界：Collector 不可用不会导致任务失败；Collector 可用时，Server root span、Claude CLI 原生 telemetry、本地轮转文件、SQLite 和 Langfuse 能使用同一个 trace ID 关联。

Collector 两份配置已通过 `otelcol-contrib 0.158.0 validate`，Compose 配置已通过解析。Docker 恢复后，在线文件落盘、CLI child span parent-child、Langfuse 入站和内容字段清洗均已用新的真实 Turn 复验。Phase 3 已继续完成 MiniMax usage/cost 映射、两档价格模型、dashboard-as-code、Metrics API 门禁、trace link、显式采样和本地保留策略；Langfuse Monitor、表格 saved view 和 Cloud retention 仍受平台 UI/管理 API 权限约束。

## 2. 已实现链路

```text
RunCoordinator 取得 Turn ownership
  -> execute-design-turn root span
  -> trace_id/root_span_id 写入 SQLite
  -> active OTel context 内启动 Claude Agent SDK
  -> SDK 注入 TRACEPARENT/TRACESTATE
  -> Claude CLI native traces/logs/metrics -> Collector

Collector
  -> traces.json（轮转）
  -> logs.json（轮转）
  -> metrics.json（轮转）
  -> Langfuse traces（可选、持久队列、重试）
```

安全边界：

- Agent 子进程删除 prompt、assistant、tool detail、tool content 和 raw API body 的内容采集环境变量，避免字符串 `0` 被 CLI 当作已启用。
- Langfuse public/secret key 只传给 Collector，不传给 Claude CLI。
- Collector 在存储或外发前再次删除已知内容属性。
- exporter 失败只形成内部 `telemetry/export_error`，不改变 Turn 结果。

## 3. 自动验证

已完成：

- Agent telemetry 环境测试：凭据剥离、内容采集关闭、resource correlation attributes。
- TurnTelemetry 测试：root span、active context、retry attribute/event、终态、export failure 隔离。
- RunCoordinator 集成测试：trace context 持久化、Agent telemetry 参数、run status、Provider session、终态 span。
- RuntimeStore 测试：v8 trace 字段读写。
- `otelcol-contrib 0.158.0 validate`：本地与 Langfuse 两份配置均通过。
- `docker compose config`：通过。

本轮聚焦结果：

| 范围 | 结果 |
| --- | --- |
| Server telemetry + coordinator | 32 tests passed |
| Agent telemetry + policy | 15 tests passed |
| Agent Core typecheck | passed |
| Server typecheck | passed |

最终全仓验证：`pnpm typecheck` 通过；`pnpm test` 为 403 passed、1 个需要外部 Provider 的 MiniMax E2E skipped；`pnpm build` 通过。Web 构建仍提示主 chunk 大于 500 kB，这是既有性能告警，不影响本次观测链路验收。

## 4. 真实无 Collector 验证

使用全新的 schema v8 数据根启动 Server，开启 observability，但保持 `127.0.0.1:4318` 不可达。提交一个短的 Skill authoring Turn。

结果：

| 项目 | 证据 |
| --- | --- |
| Turn | `4babbfc2-2d84-4e40-9af7-b7a9419d300c`，`succeeded` |
| Provider session | 已在 Turn 完成前持久化 |
| Root trace | `trace_id` 32 hex、`root_span_id` 16 hex |
| CLI exporter | stderr 明确分类为 Collector connection refused |
| CLI lifecycle | `cli/exit` diagnostic，关联同一 trace/root span |
| Server exporter | `telemetry/export_error` diagnostic，关联同一 trace/root span |
| 业务结果 | Collector 拒绝连接期间仍成功完成 |

这证明“遥测出口断开”不会被误判为“模型断流”，也不会触发 Turn 恢复或失败。

## 5. 本轮发现并修复的问题

### OBS-P23-001：Collector 启动长期停在 Starting

原启动命令没有预创建落盘目录，也没有区分 Docker Desktop 窗口已打开和 engine 真正可用。已改为专用启动脚本：加载根 `.env`、创建 `.data/telemetry`、15 秒 engine preflight、Langfuse 必填变量校验，且不输出变量值。

### OBS-P23-002：CLI stderr 有界但未脱敏

原实现把最多 64 KiB stderr 直接写入 console 和内部 diagnostic。已在捕获入口统一清洗 Authorization/Bearer、API key/token/password、Langfuse/Anthropic key 形态、URL query、workspace 与 Claude 配置路径；console、首条 stderr diagnostic 和 exit summary 复用同一份清洗结果。

### OBS-P23-003：研究文档误入真实 Langfuse key

已替换为占位符，并对工作区与 `HEAD` 做 key pattern 扫描。真实 key 曾进入本地文档并被诊断工具读取，删除内容不能消除历史暴露风险。项目所有者在 2026-08-10 明确决定继续使用现有 public/secret key；本次 Phase 3 按该决定执行，密钥轮换不再作为验收阻塞项。

### OBS-P23-004：Collector 未删除 CLI 实际内容字段

首个在线 Turn 发现 Claude CLI 使用 `user_prompt`、`prompt`、`response`、`llm_request.context` 和 `user.id` 等实际属性名，而初版 Collector 只覆盖了 `claude_code.user_prompt` 等预期名称。内容采集环境变量当时还被设置成字符串 `0`；对部分 CLI 配置读取方式而言，这不等价于未设置。

修复包括：

- Agent 子进程直接删除全部内容采集环境变量。
- 两份 Collector 配置同时删除实际字段名和保守扩展的 tool/raw 字段。
- 删除受影响的 Langfuse trace `fcd9694c08a0b6257ade7b1d0acea4f1`。
- 删除受影响的本地 telemetry 文件和 exporter 持久队列，再以空目录启动 Collector。
- 使用新 Turn 完成在线复验，并对 trace、logs 和 Langfuse API 返回做字段级检查。

该问题说明不能只根据环境变量名或 SDK 文档推断隐私边界；每次升级 Claude Agent SDK/CLI 或 Collector 时，都必须运行真实 canary Turn 并检查实际 OTLP payload。

## 6. Docker 故障与恢复

首次验证时 Docker 事件只有 container `create`，没有 `start`。`docker start`、`inspect` 和 `rm` 曾在 daemon 内挂起。重启 Docker Desktop 后，虚拟机日志给出：

```text
Invalid virtual machine configuration. The storage device attachment is invalid.
```

随后 Docker engine socket 一度不存在。没有重置 Docker 数据盘，因为该操作可能删除现有镜像、容器和卷。Docker 后续恢复，专用启动脚本已验证会创建落盘目录、在 15 秒内完成 engine preflight、校验 Langfuse 必填变量且不输出值；Collector 当前健康端点为 `http://127.0.0.1:13133/`。

## 7. 在线 Collector 与 Langfuse 复验

使用全新的 schema v8 数据根运行真实 Skill authoring Turn。验证对象：

| 对象 | 标识或结果 |
| --- | --- |
| Turn | `2e32721b-d123-4996-929b-fc9069ff1c8a`，`succeeded` |
| Trace | `5cdb946f1a58292f65bbba468b2097e9` |
| Server root span | `ba3efaffd12cb3a8` |
| CLI interaction span | `813ac4895548c400` |
| CLI interaction parent | `ba3efaffd12cb3a8`，与 Server root span 一致 |
| 本地输出 | `traces.json`、`logs.json`、`metrics.json` 均有数据 |
| Langfuse | Public API 返回 `200`，trace 含 7 个 observation |
| Collector 日志 | 无 authentication/export error |
| trace 敏感属性 | 0 个命中 |
| logs 敏感属性 | 0 个命中，10 条结构化记录 |
| prompt marker | trace/logs 均无匹配 |

Langfuse Public API 的 observation schema 固定包含 `input`/`output` 字段；本次这些正文槽位为空。返回中非空的 `usage.input`/`usage.output` 是 token 数字计数，不是 prompt/response 内容。metadata/attributes 中内容字段命中为 0。

在线 Collector + Langfuse 传输验收已完成。现有 Langfuse public/secret key 按项目所有者决定继续使用；其历史暴露风险保留在本记录中。

## 8. Phase 3 运营验收

Phase 3 新增 Claude usage/cache 到标准 GenAI 属性的 Collector 规范化、MiniMax-M3 两档价格模型、dashboard-as-code 和 Metrics API v2 门禁。实际平台对象：

| 对象 | 标识或结果 |
| --- | --- |
| MiniMax-M3 model | `cmsm3vanw0c65ad0d6ubowv7c` |
| Operations dashboard | `cmsm4leh64mmnad0i4455e23p` |
| Dashboard widgets | 6 个，覆盖 Turn 数量/时延、模型成本/token/请求趋势/时延 |
| 配置幂等性 | 连续两次运行均只返回 `Verified`，无重复写入 |
| Phase 3 Turn | `6fab9384-cf76-4f24-9d1f-646b13466e95`，`succeeded` |
| Phase 3 trace | `867502a4f92f20fdccaf03677504cc81` |
| Generations | 4 个，usage 与 calculated cost 全部非零 |
| Trace calculated cost | `$0.006298079999`，与 MiniMax 官方费率逐项计算一致 |
| Metrics API monitor | `OK`；24h Turn 2、p95 188254.75 ms、22581 tokens |
| 隐私复验 | marker 0、forbidden attribute 0 |

本地采样显式保持 `1`，适用于当前本地/pilot 工作负载；本地 traces/logs/metrics 采用单文件 20 MiB、14 天、最多 10 个备份的轮转策略。Langfuse dashboard 使用 2026-07 引入的 `/api/public/unstable` API，因此脚本会持续做 schema 级幂等核验。

Langfuse Monitor 和表格 saved view 当前没有 Public API，Cloud retention 需要项目 UI 或组织管理 API，现有 project key 不能修改。仓库已经用 `pnpm observability:check:langfuse` 提供可自动化的阈值检查；平台 UI 配置规范见 [Phase 3 运维记录](./agent-observability-phase3-operations.md)。
