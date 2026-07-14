# Session Lifecycle

Design Agent 将会话状态拆成两层（借鉴 OpenCode）：

| 层 | 存哪 | 枚举 | UI 用途 |
|----|------|------|---------|
| **Occupancy** | 进程内存 | `idle` / `{type:'busy'}` / `{type:'retry',...}` | 停按钮、执行中、retry 条 |
| **Durable outcome** | `meta.json` | `status` + `endedReason` / `endedAt` / `endedMessage` | 侧栏徽章、banner、刷新后可见 |

占用缺省即 idle（map 无 key）。进程重启后全部 idle；磁盘若仍 `running` 由 hygiene 写成 `zombie_healed`。

## endedReason

| reason | 粗 status | Banner |
|--------|-----------|--------|
| `success` | completed | 无 |
| `user_stop` | idle | 「已停止」（Interrupted，非失败） |
| `shutdown` | idle | 「运行被中断」 |
| `zombie_healed` | idle | 「上次异常中断」 |
| `watchdog` | error | 失败·可重试 |
| `api_error` | error | 失败·可重试 |
| `agent_error` | error | 失败·可重试 |
| `start_failed` | error | 失败·可重试 |

Assistant 消息可有 `outcome: ok | aborted | error`；`user_stop` → `aborted`。

## 写入口

所有占用 / 结束态变更走 [`packages/server/src/session-lifecycle.ts`](../packages/server/src/session-lifecycle.ts)：

- `setBusy` / `setRetry`
- `markSuccess` / `markUserStop` / `markShutdown` / `markZombieHealed`
- `markWatchdog` / `markApiError` / `markAgentError` / `markStartFailed`

每次变更推送 SSE `session_status`；SSE 建连时再发一帧快照。客户端重连后 `GET /sessions/:id`（含 `occupancy`）对账。

## 停止 ≠ 失败

用户停止：`endIntent=user_stop` → interrupt → `markUserStop`；不发 error toast；finish 带 `outcome: aborted`。

Abort 噪声（`signal is aborted without reason`）归类为安静停止，不上失败 UI。
