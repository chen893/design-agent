# Agent 断流观测与三轮迭代验证记录

> 日期：2026-08-09  
> 数据根：`.data/observability-validation-20260809`  
> Web/API：`http://localhost:5380` / `http://localhost:5381`

## 1. 验证范围

使用一个全新 Design session 运行 PlantPulse 城市植物护理移动 App：

1. 首轮生成首页健康总览、AI 拍照诊断、养护日程 3 个页面。
2. 第二轮引用首轮 3 个 snapshot，生成新的完整优化组，不覆盖首轮。
3. 第三轮引用第二轮 3 个 snapshot，生成新的最终稿组，不覆盖前两轮。

每轮检查 Turn 状态、公开 SSE、`run.status` snapshot、内部 diagnostics、Canvas Frame 和 Section。

## 2. 运行结果

| 轮次 | Turn | 结果 | 公开事件 | Canvas 结果 |
| --- | --- | --- | ---: | --- |
| 首轮 | `e6f4f0f4-1ac6-4305-a49d-7b377a51dfdf` | succeeded | 553 | 3 Frame + 1 首轮分组 |
| 第二轮 | `8a33bd21-1bdf-47ff-bcdf-c6f8ef44da4f` | succeeded | 492 | 新增 3 Frame + 1 第二轮分组 |
| 第三轮 | `787e916a-14cf-4759-8d91-6a201c0d8499` | succeeded | 558 | 新增 3 Frame + 1 第三轮分组 |

本次验证当时使用 SQLite schema v7，共 9 个完成 Frame、3 个独立 Section。三轮历史同时保留，没有在原分组中覆盖或混入新迭代。当前运行时已随 Phase 2 直接升级为 schema v8；这份 v7 数据根仅保留为历史证据，不用于新 Server。

## 3. 断流轨迹

第二轮真实发生 Provider 连接异常：

```text
api_retry 1/10 connection
api_retry 2/10 connection
api_retry 3/10 connection
api_retry 4/10 connection
api_retry 5/10 connection
soft_stall: No model progress for 120033ms
cli exit: code 0
```

观测结果：

- retry 只更新 `lastTransportAt`，没有伪造 `lastProgressAt`。
- Web 状态数据进入 `retrying/degraded`，可显示重试次数和原因。
- 120 秒无生成进展后记录 `soft_stall`，但不误杀仍在 SDK 重试的 Turn。
- Provider 恢复后状态回到 `tool_running/thinking`，同一 Turn 继续完成。
- 终态后 bootstrap 不再返回 `runStatus`。
- 每轮 CLI 正常退出都在内部表记录 `exit code 0`，没有进入浏览器 SSE。

## 4. 发现并修复的问题

### OBS-001：隐藏 retry 刷新 watchdog

根因：任意 SDK 消息都刷新单一 `lastActivityAt`。修复为 transport/progress 双时钟，`api_retry` 只算 transport。

### OBS-002：CLI stderr 与退出原因丢失

根因：自定义 spawn 使用 `stderr: ignore`。修复为 pipe、有界 64 KiB 捕获，并持久化首段 stderr、exit code、signal 和 spawn error。

### OBS-003：Web 无法区分两种断开

修复：Provider phase/health 走持久化 `run.status`；浏览器到本地服务的 SSE 使用独立 `connecting/connected/reconnecting/offline` 状态。

### OBS-004：Host 确认时仍显示生成中

真实第二、三轮在创建隔离草稿前进入范围确认。首次实现只在 watchdog 轮询时同步 waiting，导致 Turn 已是 `waiting_for_user`，状态仍短暂显示 `generating`。

修复：Server 在 `openQuestion()` 和 `answerQuestion()` 的事务内立即写入 status snapshot 并追加公开 `run.status`，覆盖 SDK 问答和 Host 范围确认两条入口。

### OBS-005：本地 SSE 已建立但状态仍短暂显示连接中

根因：SSE 路由写入 response headers 后没有立即 flush；空闲会话要等 5 秒 heartbeat 才触发浏览器 `EventSource.onopen`。

修复：建立订阅后立即 `flushHeaders()`，连接状态不再依赖下一条业务事件或 heartbeat。

## 5. 后续演进

- Phase 2/3 核心实现与当前验收状态见 [Phase 2/3 验证记录](./agent-observability-phase2-phase3-validation.md)。
- 继续扩展安全 SDK system envelope，记录 unknown subtype 的 occurrence/hash/dropped count。
- 为本地连接状态增加浏览器级集成测试；当前单元测试已覆盖状态文案与 SSE wire event。
