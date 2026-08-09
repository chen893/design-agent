# Agent 可观测性 Phase 3 运维记录

> 日期：2026-08-10  
> 范围：Langfuse 模型价格、usage/cost、dashboard、Metrics API 门禁、采样、保留和平台限制  
> 隐私：所有自动化只读取结构化 usage/cost/latency/count，不读取 prompt 或 response

## 1. 当前状态

Phase 3 数据面和自动化运营基线已落地：

- Claude CLI token/cache 属性在 Collector 中规范化为 GenAI usage。
- Langfuse 已创建 MiniMax-M3 两档价格模型。
- `Design Agent Operations` dashboard 和 6 个 widget 已实际创建。
- 配置脚本连续运行只执行核验，不重复创建或更新对象。
- Metrics API v2 门禁可用于 cron、CI 或外部告警执行器。
- trace ID 可以转换成 Langfuse 运维链接，不进入浏览器安全 DTO/SSE。

Langfuse Monitor、表格 saved view 和 Cloud retention 不在 project Public API 能力内。它们需要 Langfuse 控制台或组织管理 API；当前凭据只有 project API 权限。

## 2. 命令

```bash
pnpm observability:up:langfuse
pnpm observability:configure:langfuse
pnpm observability:check:langfuse
pnpm observability:configure:langfuse -- --trace <32-hex-trace-id>
```

`configure` 会核验或创建价格模型、widgets 和 dashboard。任何既有同名对象与仓库期望不一致时，脚本只更新该对象。`check` 只查询聚合指标，阈值触发时退出码为 1。

## 3. MiniMax-M3 价格

官方 Pay as You Go 价格：

| 上下文 | Input | Output | Prompt cache read |
| --- | ---: | ---: | ---: |
| `<= 512k` input tokens | `$0.30/M` | `$1.20/M` | `$0.06/M` |
| `> 512k` input tokens | `$0.60/M` | `$2.40/M` | `$0.12/M` |

来源：https://platform.minimax.io/docs/guides/pricing-paygo

Claude `input_tokens` 不包含 cache read/write。Collector 先构造包含 cache 的标准 `gen_ai.usage.input_tokens`，再写入 `gen_ai.usage.cache_read.input_tokens` 和 `gen_ai.usage.cache_creation.input_tokens`。Langfuse 会把它们规范化为互斥 usage bucket，避免 token 与成本重复计算。

MiniMax 当前价格页没有单列 cache creation 费率，模型定义按普通 input 价格计算 cache creation；本次 canary 的 cache creation 为 0。若 Provider 后续公布独立写入价格，应先更新模型定义并跑新 canary，再用于账单对账。

## 4. Dashboard

Dashboard：`Design Agent Operations`，ID `cmsm4leh64mmnad0i4455e23p`。

| Widget | 指标 |
| --- | --- |
| Turn volume | `execute-design-turn` count |
| Turn latency p95 | root Turn p95 latency |
| MiniMax cost | `sum(totalCost)` by model |
| MiniMax tokens | `sum(totalTokens)` by model |
| Model request trend | generation count over time |
| Model latency p95 | generation p95 latency by model |

Dashboard/widget API 位于 `/api/public/unstable`。脚本必须持续保持幂等，并在 Langfuse API 变更后先运行 canary，再升级 production 配置。

## 5. Metrics 门禁

默认窗口与阈值：

| 配置 | 默认值 |
| --- | ---: |
| Window | 1440 minutes |
| Require data | false |
| Turn p95 alert | 900000 ms |
| Window cost alert | `$10` |

对应环境变量：

```text
DESIGN_AGENT_LANGFUSE_MONITOR_WINDOW_MINUTES
DESIGN_AGENT_LANGFUSE_REQUIRE_DATA
DESIGN_AGENT_LANGFUSE_MAX_P95_TURN_LATENCY_MS
DESIGN_AGENT_LANGFUSE_MAX_COST_USD_PER_WINDOW
```

本地应用不是持续有流量的在线服务，因此默认 no-data 只显示 `NO_DATA`，不让命令失败。部署为持续服务后，应设置 `DESIGN_AGENT_LANGFUSE_REQUIRE_DATA=true` 并由 cron/CI/告警平台定期执行。

## 6. Sampling 与 Retention

- 当前本地/pilot `DESIGN_AGENT_OTEL_TRACE_SAMPLE_RATIO=1`，完整保留每个 root trace 及其 CLI child spans。
- 本地 file exporter 单文件最大 20 MiB、保留 14 天、最多 10 个备份。
- 降低 production sample ratio 前，必须先确认事故调查需要和流量；采样决定按 root trace 传播。
- Cloud retention 需要 Langfuse Project Settings 或组织管理 API。Hobby/Core 不支持自定义 retention；Cloud plan 自带的数据访问窗口不等同于项目自定义删除策略。

## 7. 平台 UI 配置规范

Public API 当前不能创建 Langfuse Monitor 或表格 saved view。控制台可用后按以下基线创建：

1. `Design Agent no data`：Observations count，过滤 `name = execute-design-turn`，窗口 1 hour，NO_DATA 持续 2 hours 后通知。
2. `Design Agent turn latency`：Observations p95 latency，过滤 `name = execute-design-turn`，窗口 1 day，warning 600000 ms，alert 900000 ms。
3. Observations saved view：过滤 `name = execute-design-turn`，显示 environment、session、latency、level、trace ID，禁止加入 input/output 列。

Hobby Cloud 每个 organization 最多 2 个 Monitor，以上两个规则正好满足该限制。通知渠道需要额外的 Slack/Webhook/GitHub 凭据，本仓库不会代填。

## 8. Canary 证据

| 对象 | 结果 |
| --- | --- |
| Turn | `6fab9384-cf76-4f24-9d1f-646b13466e95`，succeeded |
| Trace | `867502a4f92f20fdccaf03677504cc81` |
| Root span | `d5ef811201d7f0f1` |
| Generations | 4 |
| Total tokens | 22581 |
| Calculated cost | `$0.006298079999` |
| Prompt marker | 0 hits |
| Forbidden attributes | 0 hits |
| Collector errors | 0 |

本次按项目所有者决定继续使用现有 Langfuse public/secret key。历史暴露风险已记录，但不作为 Phase 3 验收阻塞项。
