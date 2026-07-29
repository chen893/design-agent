# Host 分支后续 Bug 清单

> 目标基线：`1121b15`（`main` / `feat/host-contract-harness`）  
> 来源：`refactor/chat-message-display` 在 `b39267b` 上的未提交工作区  
> 用途：旧工作区将被丢弃；本文只保留问题、验收标准和原始影响范围，不应直接搬运旧文件。

## 结论

`feat/host-contract-harness` 是 `refactor/chat-message-display` 已提交历史的后继提交，因此不需要合并旧分支。旧工作区共有 31 个 tracked 修改和 1 个 untracked 文件，其中一部分消息显示修复已经进入 host；其余内容需要在 host 架构上选择性重做。

禁止把旧版 `agent.ts`、`mcp-tools.ts`、`routes/sessions.ts`、`routes/skills.ts`、`App.tsx`、`Workspace.tsx` 或 `useSessionWorkspace.ts` 整文件覆盖到 host。host 已加入 Design Skill、Host Contract、Host tools 和 `designSkillId`，整文件覆盖会造成能力回退。

## 优先级清单

### P0：修复 host 已有的文本拼接回归

#### CHAT-001 连续正文块被无分隔粘连

- 现象：`mergeAssistantTextChunks(["Hello", "world"])` 返回 `Helloworld`；两个独立 Markdown 段落也会失去段落边界。
- 原因：当前实现用 `join('')` 兼容流式 token 碎片，但无法区分 token 碎片、累积快照和真正独立的 content block。
- host 状态：问题已随 `mergeAssistantTextChunks` 一起进入 host，不能通过再次迁移旧代码解决。
- 修复要求：保留前导空白 token 的直接拼接；对累积快照保留最长版本；对无空白边界的独立 block 使用合理分隔符，通常为 `\n\n`。
- 验收：覆盖英文 token、中文 token、累积快照、两个段落、reasoning block、think 标签清理。
- 相关文件：
  - `packages/web/src/features/chat/message/scrub.ts`
  - `packages/web/src/features/chat/message/buildBlocks.ts`

### P1：Agent 结果与会话生命周期

#### AGENT-001 Provider 中断被错误标记为成功

- 现象：SDK 返回 `terminal_reason=aborted_streaming` 或 `aborted_tools`，且并非用户 stop/shutdown 时，消息流可能走 `onDone`，会话最终显示成功。
- 修复要求：记录 provider abort；只有用户 stop/shutdown 才是 `aborted`，provider 自发中断必须进入 `onError` 并落为 `agent_error` 或更具体错误。
- 验收：provider abort -> `turn.finish.outcome=error`；用户 stop -> `aborted`；二者都只发一次终态。
- host 适配：保留 Host Contract 和动态 Design Skill 参数，不要恢复旧的单一 `designServer` 结构。
- 相关文件：
  - `packages/agent-core/src/agent.ts`
  - `packages/agent-core/src/sdk-message-handler.ts`
  - `packages/agent-core/test/sdk-stream-dedupe.test.ts`
  - `packages/agent-core/test/sdk-tool-input.test.ts`

#### RUN-001 启动窗口允许重复运行或被 hygiene 误判

- 现象：`runDesignAgent()` Promise 尚未返回 handle 时，`runningAgents` 中可能没有可靠占位；并发发送、stop 或 hygiene 可能把会话当成空闲/僵尸。
- 修复要求：启动前同步 claim slot；slot 必须保存 `starting/running/stopping/done` 实时状态；attach handle 时校验 run 身份。
- 验收：同一会话两个并发 POST 只能启动一个 Agent，另一个稳定返回 `SESSION_BUSY`；启动窗口 stop 不丢失中断请求。
- 相关文件：
  - `packages/server/src/agent-state.ts`
  - `packages/server/src/routes/sessions.ts`
  - `packages/server/src/session-hygiene.ts`

#### RUN-002 旧 run finalizer 覆盖新 run

- 现象：stop 后立即续跑时，旧 run 的异步 `onDone/onError` 可能覆盖新 run 的持久状态、释放新 handle 或发送错误的 `turn.finish`。
- 修复要求：每轮使用权威 `runId`，所有 finalizer、状态落盘和 `turn.finish` 都校验 active run。
- 重要：旧工作区的实现先 `beginRun()` 再 `claimRunSlot()`，两个并发请求会先覆盖旧 active run，即使 claim 失败也会使旧 run 失效。必须把“创建 runId + claim slot + 设为 active”设计成原子操作。
- 验收：构造 A/B 并发启动、A stop 后 B 立即启动、A finalizer 延迟到达三种时序；B 不得被 A 修改。
- host 适配：`StartAgentArgs`、pending steer 和 successor run 必须继续携带 `designSkillId`。

#### RUN-003 stop 响应早于资源真正释放

- 现象：用户点击停止后立即发送，可能遇到 `SESSION_BUSY`；若 interrupt 超时并直接删除 handle，可能留下无法再次中断的孤儿进程。
- 修复要求：interrupt 成功后等待 SDK settled 和对应 finalizer 释放 slot；超时不能假装空闲；必要时补发且只补发一次 `turn.finish(aborted)`。
- 验收：stop API 成功返回后可以立刻发送；停止不出现错误 toast；没有重复 finish。

#### RUN-004 PromptQueue 关闭时 steer 静默丢失

- 现象：队列已关闭时 `enqueue()` 返回 false，兼容 `streamInput` 路径可能仍表现为成功。
- 修复要求：调用方能识别 closed queue；steer 要么注入当前 run，要么进入 pending FIFO，不得静默丢弃。
- 验收：在 result 与流关闭之间追加多条 steer，所有消息最终按 FIFO 接纳或得到明确错误。

#### SESSION-001 并发更新 `meta.json` 丢字段

- 现象：生命周期状态、`claudeSessionId`、`designLibrary`、`designSkillId` 和标题并发更新时，多个 read-modify-write 可能互相覆盖。
- 修复要求：按 session 串行化更新；仍使用 tmp + rename 原子写；delete 与写队列的竞态也要定义清楚。
- 注意：旧实现对 `next.finally(...)` 派生 Promise 未处理 rejection，磁盘写失败时可能触发 `unhandledRejection`，不得照搬。
- 验收：并发 patch 后所有互不冲突字段都保留；写失败由调用方捕获且没有未处理 rejection；`designSkillId` 不丢失。
- 相关文件：
  - `packages/agent-core/src/session-store/index.ts`
  - `packages/server/src/session-lifecycle.ts`

#### ASK-001 AskUserQuestion 超时与取消缺少稳定错误语义

- 现象：超时、用户停止、shutdown 和新问题替换旧问题都可能只产生普通 Error，UI 难以按稳定 code 分支。
- 修复要求：分别映射 `ASK_USER_TIMEOUT` 与 `ASK_USER_CANCELLED`；stop 时清理 resolver；旧消息级 answer 路由若保留，需正确转发或返回 404。
- 验收：每个 pending question 只 resolve/reject 一次；timeout、stop、answer race 不悬挂。

### P1：前端异步状态与 SSE

#### SSE-001 运行中 SSE 断线后不可靠重连

- 现象：连接断开但 session 仍为 running 时，effect 的依赖没有变化，不一定重新订阅；SSE 又没有 replay，期间事件可能丢失。
- 修复要求：带退避重连；每次连接前后用 `GET /sessions/:id` 和 transcript 对账；断线期间保留 AskUserQuestion；避免重复 toast 和重复订阅。
- 验收：模拟网络断开再恢复，消息最终与 transcript 一致；session 已结束时停止重连并恢复画布。
- 相关文件：
  - `packages/web/src/app/useSessionWorkspace.ts`
  - `packages/web/src/features/chat/useAgentEvents.ts`
  - `packages/web/src/shared/api/client.ts`

#### ROUTE-001 快速切换会话时旧响应回灌

- 现象：A 的 `getSession/getMessages/restoreCanvas` 在切到 B 后返回，可能覆盖 B 的消息、画布或 loading 状态。
- 修复要求：每次会话切换递增 generation 或使用 AbortController；每个异步写状态前校验当前 session。
- 注意：旧实现同时在 `handleSelectSession` 和 session-id effect 中递增 generation，使主动发起的 `getSession` 通常被自己判定过期。只保留一个 generation 所有者。
- 验收：连续快速点击 A/B/A，最终 UI 只展示最后一次选择；无旧 toast、旧画布或旧 loading 回灌。
- 相关文件：
  - `packages/web/src/app/useSessionWorkspace.ts`
  - `packages/web/src/shared/hooks/useSessionRoute.ts`
  - `packages/web/src/features/chat/useAgentEvents.ts`

#### ROUTE-002 无 hash、无 session 时工作区残留

- 现象：浏览器返回空路由或 hash 指向不存在的会话时，`currentSession` 清空但 messages、canvas 或 pending question 可能仍显示上一会话内容。
- 修复要求：路由清空必须同步清理整个 workspace view；非 404 加载失败需要用户可见错误。
- 验收：back/forward、手改 hash、删除当前会话后均无残留。

#### UI-001 加载历史消息时闪欢迎页或锁住整个工作区

- 现象：切换到有历史的会话时，空 messages 会短暂展示欢迎页；原有整页 loading 又会让输入区不可用。
- 修复要求：时间线内显示轻量“加载消息”，保留 composer；loading 时不显示欢迎态；草稿和 `?empty` 仍可用。
- host 适配：`Workspace` 已有 Design Skill picker 和创建草稿能力，必须在当前 host 组件上小范围修改。
- 相关文件：
  - `packages/web/src/app/App.tsx`
  - `packages/web/src/app/useSessionWorkspace.ts`
  - `packages/web/src/features/chat/Workspace.tsx`

#### CANVAS-001 旧会话画布恢复覆盖新会话

- 现象：恢复文件列表、设备类型或 HTML 内容的请求跨越会话切换后仍写入状态。
- 修复要求：每个 await 后校验 session id；错误必须可见；finally 只能结束对应会话的 restoring 状态。
- 验收：慢速恢复 A 时切到 B，A 的任何页面都不能出现在 B。

#### CANVAS-002 用户停止被显示成页面生成失败

- 现象：`turn.finish.outcome=aborted` 会把所有 generating page 标红为 error。
- 修复要求：只有 `outcome=error` 标失败；aborted 从 workspace 实况恢复，保持“停止不等于失败”。
- 验收：生成中 stop 后 banner 为“已停止”，不发错误 toast，已有 HTML 仍可预览。

#### ERROR-001 前端通过英文错误文本猜测停止原因

- 现象：UI 用 `AbortError|aborted without reason|已停止` 等正则判断停止，provider/network 错误可能被误吞。
- 修复要求：Agent 终态按稳定 `AppErrorBody.code` 分支；fetch 自身的 AbortError 可在网络边界映射 `NETWORK`。
- 相关文件：
  - `packages/web/src/features/chat/useAgentEvents.ts`
  - `packages/web/src/shared/lib/errors.ts`

### P1：预览与路径安全

#### PREVIEW-001 `/assets/...` 与 `../assets/...` 必须同时正确解析

- 现象：srcdoc 中根绝对 `/assets/x` 没有可用应用 origin；另一方面，skill 明确允许 pages 下使用 `../assets/x`。
- 修复要求：两种写法都解析到当前项目根，保留 query/hash；不能逃逸到其他 session 或 workspace 根。
- 重要：旧工作区的新 normalize 实现把前导 `..` 判为非法并保留原值。在 `<base>` 已指向项目根时，浏览器会把它解析到 workspace 根，导致现有 `../assets` 图片和 CSS 404。不得照搬。
- 验收：覆盖 `assets/a.png`、`./assets/a.png`、`../assets/a.png`、`/assets/a.png`、query/hash、外链、data URL、hash anchor。
- 相关文件：
  - `packages/web/src/features/canvas/preview-base.ts`
  - `skills/solo-prototype@0.6/file-specs/design-minimal.md`

#### PATH-001 Write/Edit 和 generate_image 可写到 workspace 外

- 现象：绝对 output path、`..` 或 symlink 可能逃逸；不同 session 之间也不应互写。
- 修复要求：所有输出都绑定本轮 workspace；支持明确的 `/workspace/...` 别名；对现存路径和待创建路径都检查最近存在祖先的 realpath。
- host 适配：host 同时有 `hostToolsServer`、`imageToolsServer` 和动态 Design Skill script dir，不能恢复旧 `designServer` 导出。
- 安全边界说明：当前 Bash 策略仍放行所有非 Node 命令，因此仅限制 Write/Edit/MCP 不能宣称形成完整沙箱。若产品需要真正隔离，Bash 也必须纳入同一策略。
- 相关文件：
  - `packages/agent-core/src/agent.ts`
  - `packages/agent-core/src/mcp-tools.ts`
  - `packages/agent-core/src/path-safety.ts`（旧 untracked，仅作思路参考）
  - `packages/agent-core/src/index.ts`

#### PATH-002 Node preload flags 可绕过脚本白名单

- 现象：`node --require/-r/--import/--loader` 可以在运行允许脚本前加载任意代码。
- 修复要求：拒绝 inline/eval/preload/loader；允许当前动态 Design Skill 的官方脚本目录；不能退回 `process.cwd()`。
- host 适配：保留 `extraScriptDirs` 和 host 的 Design Skill allowlist。
- 验收：覆盖长短参数、`--flag=value`、无脚本 node 调用、相对/绝对允许脚本、目录前缀碰撞。
- 相关文件：
  - `packages/agent-core/src/bash-script-policy.ts`
  - `packages/agent-core/test/core.test.ts`

#### PATH-003 workspace 文件 API 的 traversal/symlink 风险

- 现象：简单 `startsWith(basePath)` 存在前缀碰撞；realpath 只检查入口时，递归 walk 仍可能跟随目录 symlink 到 workspace 外。
- 修复要求：统一 contained-path helper；文件读取检查 realpath；walk 使用 `lstat` 或明确跳过 symlink；不得读取 session 同级 `meta.json`。
- 验收：`../`、相似前缀目录、文件 symlink、目录 symlink、循环 symlink 均安全失败。
- 相关文件：`packages/server/src/routes/files.ts`

### P2：错误可见性与独立整理

#### ERROR-002 文件列表、文件读取和画布恢复静默失败

- 修复要求：用户操作失败应显示中文错误；陈旧会话请求可以静默丢弃，但真实当前请求不能空 catch。
- 相关文件：
  - `packages/web/src/features/canvas/PreviewCanvas.tsx`
  - `packages/web/src/features/chat/useAgentEvents.ts`

#### ERROR-003 settings/skills 路由未统一 `AppErrorBody`

- 修复要求：服务端统一返回 `{ error: AppErrorBody }`。
- host 适配：host 的 `routes/skills.ts` 已重写为 Design Skill API，旧 marketplace 路由补丁完全不可用，只能在新路由上审计。
- 相关文件：
  - `packages/server/src/routes/settings.ts`
  - `packages/server/src/routes/skills.ts`

#### CONFIG-001 server/web 端口不可配置

- 旧改动：server 支持 `PORT`，web 支持 `WEB_PORT` 和 `API_PROXY_TARGET`。
- 判断：独立开发体验改进，不是上述 bug 修复的依赖。只有多 worktree/并行开发确有需求时单独提交。
- 相关文件：
  - `packages/server/src/index.ts`
  - `packages/web/vite.config.ts`

#### HYGIENE-001 空草稿 GC 从 1 分钟改为 24 小时

- 判断：缺少明确产品需求和测试，不应随 bug 修复带入。先确认“空 session 何时创建”和期望保留时长。
- 相关文件：`packages/server/src/session-hygiene.ts`

#### DEMO-001 `?demo` / `?empty` 回归保护

- 修复要求：所有 App/Workspace 改动后验证 demo fixture、强制空态以及点击“新建”进入草稿仍可用。
- 相关文件：`packages/web/src/app/App.tsx`

## 已经在 host 中，不要重复迁移

以下旧工作区内容已由 `1121b15` 实现：

- SDK stream UUID 每个 delta 变化时仍复用同一 part。
- `content_block_start` 为下一条 assistant 替换 index -> part 映射。
- 两条 UUID thrash 回归测试。
- `mergeAssistantTextChunks` 与 `buildBlocks` 的流式碎片合并框架。
- `assistantContentScore` 和同分时优先较少 part 的 transcript/live 合并策略。

注意：其中 `mergeAssistantTextChunks` 自身包含 CHAT-001，应修正而不是删除整套机制。

## 原始变更文件清单

### Agent core

- `packages/agent-core/src/agent.ts`
- `packages/agent-core/src/bash-script-policy.ts`
- `packages/agent-core/src/index.ts`
- `packages/agent-core/src/mcp-tools.ts`
- `packages/agent-core/src/path-safety.ts`（untracked）
- `packages/agent-core/src/sdk-message-handler.ts`
- `packages/agent-core/src/session-store/index.ts`
- `packages/agent-core/test/core.test.ts`
- `packages/agent-core/test/sdk-stream-dedupe.test.ts`
- `packages/agent-core/test/sdk-tool-input.test.ts`

### Server

- `packages/server/src/agent-state.ts`
- `packages/server/src/index.ts`
- `packages/server/src/routes/files.ts`
- `packages/server/src/routes/sessions.ts`
- `packages/server/src/routes/settings.ts`
- `packages/server/src/routes/skills.ts`
- `packages/server/src/session-hygiene.ts`
- `packages/server/src/session-lifecycle.ts`

### Web

- `packages/web/src/app/App.tsx`
- `packages/web/src/app/useSessionWorkspace.ts`
- `packages/web/src/features/canvas/PreviewCanvas.tsx`
- `packages/web/src/features/canvas/preview-base.ts`
- `packages/web/src/features/chat/MarkdownBody.tsx`
- `packages/web/src/features/chat/Workspace.tsx`
- `packages/web/src/features/chat/chat-messages.css`
- `packages/web/src/features/chat/message/buildBlocks.ts`
- `packages/web/src/features/chat/message/scrub.ts`
- `packages/web/src/features/chat/useAgentEvents.ts`
- `packages/web/src/shared/hooks/useSessionRoute.ts`
- `packages/web/src/shared/lib/errors.ts`
- `packages/web/vite.config.ts`

### 文档

- `AGENTS.md`（旧内容包含错误的 SDK 名称、`.Codex` 路径、过期导出和 `messages.jsonl` 描述，不要迁移）

## 推荐实施顺序

1. 在 host 修复 CHAT-001，并保留现有 UUID thrash 测试。
2. 实现 AGENT-001，补 provider abort 与 user stop 对照测试。
3. 原子化 run slot，完成 RUN-001 至 RUN-004，再处理 stop/steer UI。
4. 实现 SESSION-001，确保 `designSkillId` 与 `claudeSessionId` 并发更新不丢失。
5. 实现 ROUTE-001、CANVAS-001、CANVAS-002，再实现 SSE-001。
6. 一次性设计 PATH-001 至 PATH-003，避免多个不一致的路径 helper。
7. 最后处理 UI loading、错误可见性和可选配置项。

每一步单独提交，禁止再次形成跨 agent-core/server/web 的千行混合提交。

## 验证要求

```bash
pnpm typecheck
pnpm test
pnpm build
```

此外需要手动或新增测试覆盖：

- 同一 session 并发发送、stop 后立即发送、多条 steer FIFO。
- provider abort、用户 stop、shutdown、watchdog 的不同终态。
- 快速切换会话、SSE 断线重连、AskUserQuestion 断线期间保留。
- `../assets`、`/assets`、query/hash 和 workspace symlink。
- `?demo`、`?empty`、新建草稿、Design Skill 选择/创建。

旧工作区曾在 `b39267b + 未提交变更` 上通过 typecheck、35 个单测和 build，但这不代表与 host 合并后成立；所有修复必须在 `1121b15` 基线上重新验证。
