# Host 分支后续问题核验报告

> 核验分支：`feat/host-contract-harness`
>
> 核验基线：`76a81dd`（源码与 `1121b15` 相同，额外提交仅新增初版问题清单）
>
> 核验日期：2026-07-29
>
> 范围：逐项核验原 `refactor/chat-message-display` 未提交工作区留下的 24 个候选问题。本文只记录事实与修复建议，不包含源码修复。

## 总结

旧工作区不需要恢复或合并。host 分支已经包含旧分支的已提交历史，并增加了 Design Skill、Host Contract、Host tools 与 `designSkillId`；旧文件不能整文件覆盖回来。

本轮核验结果：

| 结论 | 数量 | Issue |
|---|---:|---|
| 已确认 | 17 | CHAT-001、AGENT-001、RUN-001、RUN-002、RUN-003、SESSION-001、ASK-001、SSE-001、ROUTE-002、CANVAS-001、CANVAS-002、ERROR-001、ERROR-002、ERROR-003、PATH-001、PATH-002、PATH-003 |
| 部分确认 | 4 | RUN-004、ROUTE-001、UI-001、PREVIEW-001 |
| 不构成当前 bug | 2 | CONFIG-001、HYGIENE-001 |
| 需要浏览器集成验证 | 1 | DEMO-001 |

优先处理顺序建议：

1. RUN-001 至 RUN-003、SESSION-001：先解决运行身份和持久化竞态。
2. AGENT-001、ASK-001：统一终态与 AskUserQuestion 错误语义。
3. PATH-001 至 PATH-003：统一路径包含关系与 symlink 策略。
4. ROUTE-001、ROUTE-002、CANVAS-001、CANVAS-002、SSE-001：修复前端异步状态归属。
5. CHAT-001、ERROR-001 至 ERROR-003、UI-001：修复展示与错误可见性。
6. PREVIEW-001、CONFIG-001、HYGIENE-001 先明确产品契约，再决定是否实现。

## 核验方法与限制

- 静态检查当前分支控制流、状态所有权、错误契约和路径解析。
- 对纯函数与竞态运行最小探针，不修改产品源码。
- SessionStore 探针使用临时 `DESIGN_AGENT_DATA_ROOT`，40 轮并发写入三个互不冲突字段。
- Agent stop 探针用两个假的 run handle 重现超时与新旧 handle 交错。
- 未调用真实 Claude provider，也未进行浏览器断网、back/forward 和 `?demo` 交互测试；这些集成验证在对应条目中明确标记。

## 逐项核验

### CHAT-001 连续正文块无分隔粘连

**结论：已确认。**

`packages/web/src/features/chat/message/scrub.ts:19` 使用 `merged.join('')`。最小探针结果：

```text
["Hello", "world"]                 -> "Helloworld"
["First paragraph", "Second paragraph"] -> "First paragraphSecond paragraph"
["Host", " Contract", "清楚", "了"]   -> "Host Contract清楚了"
["Hello", "Hello world"]          -> "Hello world"
```

前导空格 token 与累积快照可以正确合并，真正独立的正文/Markdown block 会丢失边界。修复时必须同时保留 token、快照、段落和 reasoning/think 清理行为。

### AGENT-001 Provider 中断被标记为成功

**结论：已确认（静态控制流）；仍需 SDK 回放测试。**

`packages/agent-core/src/sdk-message-handler.ts:704` 对 `aborted_streaming` / `aborted_tools` 只记录日志后返回；`packages/agent-core/src/agent.ts:674` 在没有 user/watchdog interrupt reason 时仍调用 `onDone()`。服务端 `onDone` 没收到 terminal error 就计算为 `outcome=ok`。

修复后应以真实或伪造 SDK terminal message 验证：provider abort 为 `error`，用户 stop/shutdown 为 `aborted`，且每轮只发一次终态。

### RUN-001 启动窗口没有原子占位

**结论：已确认。**

`POST /messages` 在 `packages/server/src/routes/sessions.ts:140` 仅当持久状态为 running 且 `runningAgents` 已有 handle 时返回 busy；但 handle 要等 `runDesignAgent()` resolve 后才在 `:362` 写入。此窗口内：

- 第二个 POST 可以通过 busy 检查并再次启动。
- `setBusy()` 已落盘，但 hygiene 看不到 handle，会把会话愈合为 zombie。
- stop 看不到 handle，只能按“无运行实例”处理。

需要同步 claim `starting` slot，并把 run 身份与 handle attach 绑定。

### RUN-002 旧 run finalizer 可以覆盖新 run

**结论：已确认。**

`onDone` / `onError` 在 `packages/server/src/routes/sessions.ts:259` 和 `:317` 按 sessionId 无条件删 handle、落盘和发 finish，没有 runId 校验。`awaitInterruptRunningAgent()` 也按 sessionId 在 finally 删除。

最小探针把 A 放入 map、开始等待 A interrupt、再用 B 替换；A 超时后 B 也被删掉：

```json
{"handleAfterTimeout": null}
```

修复必须把“创建 runId、claim slot、设为 active”作为同一原子步骤；所有 finalizer、状态写入和 `turn.finish` 都校验 active run。

### RUN-003 stop 超时被当作已释放

**结论：已确认。**

`packages/server/src/agent-state.ts:127` 捕获 interrupt 失败/超时，`:139` 仍删除 handle 并正常 resolve。于是 `/stop` 的外层 catch 实际接不到该失败，会继续 `markUserStop` 并返回 200。原进程可能仍运行，且之后无法再通过 map 中断。

修复后，stop 成功必须代表对应 SDK run 已 settled；超时需保留 stopping slot 并返回稳定错误，不能宣告空闲。

### RUN-004 PromptQueue 关闭后的 steer

**结论：部分确认，原问题范围过宽。**

正常 HTTP `/steer` 路径已检查 `enqueue()` 返回值，失败时会写入 pending FIFO；`packages/agent-core/test/prompt-queue.test.ts:22` 也覆盖了 close 后返回 false。因此主路径不会静默丢 steer。

剩余问题仅在 `packages/agent-core/src/agent.ts:447` 的兼容 `streamInput()`：它忽略 `promptQueue.enqueue(msg)` 的 boolean，调用方可能误认为成功。应降低优先级，先确认是否仍有生产调用方。

### SESSION-001 并发更新 `meta.json` 丢字段

**结论：已确认，已运行重现。**

`packages/agent-core/src/session-store/index.ts:56` 的 `updateSession()` 是无锁 read-modify-write，`replaceSession()` 同样无锁；tmp 名只含 PID 与毫秒时间戳。

40 轮并发写 `claudeSessionId`、`designLibrary`、`designSkillId` 的结果：

```json
{"iterations":40,"lost":40,"errors":78}
```

即 40/40 最终缺字段，并且同毫秒 tmp 文件名碰撞产生 78 个 rejected write。需要按 session 串行化 create/update/replace/delete，并给每次原子写唯一 tmp 名；写失败必须由调用方观察，不能产生未处理 rejection。

### ASK-001 AskUserQuestion 缺少稳定错误和替换语义

**结论：已确认。**

- `packages/server/src/routes/sessions.ts:215` timeout reject 普通 `Error`，没有 `ASK_USER_TIMEOUT`。
- `packages/server/src/agent-state.ts:149` stop/shutdown reject 普通 `Error`，没有 `ASK_USER_CANCELLED`。
- 新问题直接 `pendingQuestions.set(sessionId, ...)` 覆盖旧 resolver；旧 timer 因 identity 不匹配直接返回，旧 Promise 永不 settle。
- 旧消息级 answer 路由读取从未在当前流程登记的 `answerQueues`，即使没有 resolver 也返回 200。

需要为每个问题建立 identity，并定义 answer、timeout、stop、新问题替换四者的单次 settle 规则。旧路由应正确转发，或明确返回 404/410。

### SSE-001 断线后不会可靠重连

**结论：已确认。**

`packages/web/src/shared/api/client.ts:185` 的订阅是一次性 fetch stream，没有 retry。`packages/web/src/app/useSessionWorkspace.ts:310` 断线后只拉一次 session 快照；若状态仍是 running，effect 依赖的 id/status 不变，不会重新订阅。断线时还会立即清空 pending question。

已有的“订阅后 transcript 对账”只能覆盖首次连接前错过的 message/part，不能恢复后续连接、AskUserQuestion 或纯 canvas 事件。需要带退避重连，并在每次连接前后对账 session + transcript；浏览器断网恢复仍需集成测试。

### ROUTE-001 快速切换会话时旧响应回灌

**结论：部分确认。**

消息加载已有 `sessionLoadGenRef` 检查，原文关于 `getMessages` 普遍回灌的描述不成立。但以下路径仍未绑定 generation/session identity：

- `packages/web/src/app/useSessionWorkspace.ts:660` 的 `handleSelectSession -> getSession` 可用 A 的晚响应覆盖 B。
- `packages/web/src/shared/hooks/useSessionRoute.ts:25` 的 hash load 没有 abort/generation，A/B hash 请求会乱序落地。
- 画布恢复没有 session 校验，见 CANVAS-001。

修复时只保留一个 session selection generation 所有者，所有异步结果在写状态前核对；不要再次在 click handler 和 effect 各自递增。

### ROUTE-002 空路由或无效 hash 保留旧工作区

**结论：已确认。**

`useSessionRoute` 在无 hash 或加载失败时只 `setCurrentSession(null)`。`useAgentEvents` 的切换 effect 在 `!currentSessionId` 时提前 return，不清 pending question、canvas 或 preview；`useSessionWorkspace` 也没有因 route 清空而清 messages。

此外 hash 加载的 catch 把 404 与真实网络/服务错误都静默处理。路由清空应调用统一 `clearWorkspaceView`，非 404 应显示稳定错误。

### UI-001 历史消息 loading 体验

**结论：部分确认。**

当前 `packages/web/src/app/App.tsx:412` 在 `messagesLoading && messages.length===0` 时显示整栏“加载中”，因此不会闪欢迎页；原文的欢迎页闪烁已不存在。但该分支确实卸载整个 `Workspace`，composer 和状态 banner 一并不可用。

如需改善，应在时间线内显示轻量 loading 并保留 composer，同时继续保证 loading 不进入 welcome state。此项属于 UX 缺陷，不影响数据正确性。

### CANVAS-001 旧会话画布恢复覆盖新会话

**结论：已确认。**

`packages/web/src/features/chat/useAgentEvents.ts:430` 的 `restoreCanvasFromWorkspace(sessionId)` 在多个 await 后直接写共享 `canvasPages`、`previewHtml`、`restoringCanvas`，没有核对 `sessionIdRef.current`。A 恢复期间切到 B，A 的结果与 finally 都可以落到 B。

需要将 restore 绑定 session/generation；每个 await 后验证归属，finally 只能结束对应 restore。

### CANVAS-002 用户停止被显示成页面失败

**结论：已确认。**

`packages/web/src/features/chat/useAgentEvents.ts:541` 对所有非 ok outcome 调 `markGeneratingPagesAsError`，并用 `incompleteStatus=error` 恢复 workspace。`aborted` 因此显示“生成失败/已停止”，违反“停止不等于失败”。

只有 `outcome=error` 应标红；aborted 应从 workspace 实况恢复，保留已经写出的 HTML。

### ERROR-001 用英文消息正则猜停止原因

**结论：已确认。**

`packages/web/src/features/chat/useAgentEvents.ts:597` 虽先检查 `AGENT_STOPPED`，仍用 `signal is aborted|AbortError|aborted without reason|已停止` 正则吞掉错误。provider/network 错误可能误判为用户 stop。

Agent 终态必须只按稳定 `AppErrorBody.code` 分支；fetch 的 AbortError 应在 API 边界映射为 `NETWORK` 或明确的客户端取消原因。

### ERROR-002 文件与画布恢复静默失败

**结论：已确认。**

- `useAgentEvents.ts:425` 静默吞 device type 读取失败。
- `useAgentEvents.ts:446` 静默跳过单个 HTML 读取失败。
- `useAgentEvents.ts:460` 静默吞整个 workspace 恢复失败。
- `PreviewCanvas.tsx:571` 与 `:579` 静默吞文件列表/文件读取失败。

陈旧请求可在 identity 检查后静默丢弃；当前会话的真实失败需要中文可见错误。clipboard、pointer capture 等非关键 catch 不属于本项。

### ERROR-003 settings/skills 未统一错误契约

**结论：已确认。**

`packages/server/src/routes/settings.ts:87` 和 `packages/server/src/routes/skills.ts:19`、`:21`、`:28`、`:32` 返回 `{ error: string }`，而约定是 `{ error: AppErrorBody }`。客户端虽会用 HTTP status fallback，但稳定 code/detail 已丢失。

应在当前 Design Skill API 上修复，不迁移旧 marketplace 路由补丁。

### PREVIEW-001 资源路径解析

**结论：部分确认，原文需收窄。**

`packages/web/src/features/canvas/preview-base.ts:30` 的最小探针：

```text
assets/a.png            -> /api/sessions/s1/workspace/project/assets/a.png
./assets/a.png          -> /api/sessions/s1/workspace/project/assets/a.png
../assets/a.png         -> /api/sessions/s1/workspace/project/assets/a.png
/assets/a.png           -> /assets/a.png
../assets/a.png?v=1#x   -> /api/sessions/s1/workspace/project/assets/a.png?v=1#x
https://cdn/x.png       -> unchanged
#hero                   -> unchanged
```

`../assets`、query/hash 已正确；当前 `solo-design` 也强制 pages 使用 `../assets/...`。只有根绝对 `/assets/...` 未重写，而它不属于当前 skill 的合法输出，因此这是兼容性/防御性增强，不是正常主路径 bug。不得采用会拒绝前导 `..` 的旧 normalize 实现，否则会破坏当前真实项目。

### PATH-001 写工具没有绑定本轮 workspace

**结论：已确认，但当前产品并非完整 OS 沙箱。**

- `packages/agent-core/src/agent.ts:496` 把 bare `Write` / `Edit` 放入 `allowedTools`，SDK 会绕过 `canUseTool`；permission gate 没有对应路径检查。
- `packages/agent-core/src/mcp-tools.ts:29` 把任意 `output_path` 直接交给 image provider。
- Host create tool 只检查 project 是否位于调用方传入的 `workspace_path`，但没有把该参数与本轮 session workspace 比对；传入另一个已存在目录仍可写。
- Host validate tool 同样信任调用方的 `workspace_path/project`，可读取其他目录。

应由运行时闭包绑定权威 workspace，而非信任模型参数；对已存在路径和待创建路径都处理 realpath/symlink。当前 Bash 策略仍放行非 Node 命令，所以仅修 Write/Edit/MCP 不能宣称形成完整沙箱。

### PATH-002 Node preload flag 绕过脚本白名单

**结论：已确认，已运行重现。**

`packages/agent-core/src/bash-script-policy.ts:21` 只识别紧跟 `node` 的非 flag token。以下命令全部被判定 `{allow:true}`：

```text
node --require /tmp/evil.js /tmp/scan-minimal.mjs
node -r /tmp/evil.js /tmp/scan-minimal.mjs
node --import=/tmp/evil.js /tmp/scan-minimal.mjs
node --loader /tmp/evil.mjs /tmp/scan-minimal.mjs
```

需要拒绝 eval/print/preload/import/loader 及其长短、空格、等号形式，并继续支持动态 Design Skill 的官方脚本目录与目录边界检查。

### PATH-003 workspace 文件 API 可经 symlink 逃逸

**结论：已确认。**

`packages/server/src/routes/files.ts:105` 用 lexical `startsWith(basePath)` 判断包含关系，存在相似前缀问题。文件读取使用 `statSync/readFileSync`，会跟随文件 symlink；递归 walk 使用 `statSync`，会跟随目录 symlink，既可逃逸也可形成循环。

需要统一 contained-path helper：以 path segment/`relative` 判断 lexical 边界，以 realpath 检查现存目标，walk 用 `lstat` 并明确跳过 symlink。

### CONFIG-001 server/web 端口不可配置

**结论：事实存在，但不构成当前 bug。**

`packages/server/src/index.ts:64` 固定 5181，`packages/web/vite.config.ts:7` 与 `:11` 固定 5180/5181。它会影响多 worktree 并行开发，但 README 的默认启动契约仍可用，也不是其他修复的依赖。

若团队确认需要并行启动，再独立加入 `PORT`、`WEB_PORT`、`API_PROXY_TARGET`，并同步启动日志与 README；不要混入生命周期修复。

### HYGIENE-001 空草稿 GC 从 1 分钟改为 24 小时

**结论：不构成当前 bug，缺少产品需求。**

当前前端点击“新建”只进入内存 draft，首条消息发送时才创建 session，因此正常空草稿不会因用户停留而被 GC。服务端 1 分钟策略只影响“session 已创建但尚无 `claudeSessionId`、仍是默认标题”的异常/失败窗口。

改为 24 小时会显著延长孤立 session 保留时间；在没有保留时长需求与测试前不应迁移旧改动。若要调整，应先定义 create/update/send 部分失败后的清理语义。

### DEMO-001 `?demo` / `?empty` 回归保护

**结论：静态检查未发现回归；需要浏览器集成验证。**

`packages/web/src/app/App.tsx:61` 与 `:64` 仍解析两个参数；demo fixture 注入和 `isEmptyMode` 分支仍在，点击“新建”也仍进入不落盘的 draft。此项本质是回归验收项，不是已观察到的 bug。

任何 App/Workspace 修改后都应在浏览器验证：`?demo` fixture、`?demo&empty` 强制空态、无历史 session 空态、点击新建进入 composer、Design Skill picker。

## 不要重复迁移的内容

以下能力已经在 host 中，保留现实现并针对上述窄问题修正：

- SDK stream UUID 变化时复用同一 part，以及两条 UUID thrash 回归测试。
- `content_block_start` 时重置下一条 assistant 的 index -> part 映射。
- `mergeAssistantTextChunks` / `buildBlocks` 的 token 与累积快照合并框架。
- `assistantContentScore` 与 transcript/live 合并策略。
- `/steer` 在 PromptQueue 关闭后进入 pending FIFO。
- 消息请求的 `sessionLoadGenRef` 防回灌。
- preview 对 `../assets`、query/hash 的当前正确处理。

## 建议修改范围

按问题实际归属修改，不从旧工作区整文件覆盖：

| 范围 | 主要文件 |
|---|---|
| Agent 终态/队列 | `packages/agent-core/src/agent.ts`、`sdk-message-handler.ts`、`prompt-queue.ts` |
| SessionStore | `packages/agent-core/src/session-store/index.ts` |
| 运行协调/AskUser | `packages/server/src/agent-state.ts`、`routes/sessions.ts`、`session-lifecycle.ts`、`session-hygiene.ts` |
| 前端会话/SSE | `packages/web/src/app/useSessionWorkspace.ts`、`shared/hooks/useSessionRoute.ts`、`shared/api/client.ts` |
| 画布/展示 | `packages/web/src/features/chat/useAgentEvents.ts`、`Workspace.tsx`、`app/App.tsx`、`features/canvas/PreviewCanvas.tsx`、`preview-base.ts` |
| 路径安全 | `packages/agent-core/src/agent.ts`、`mcp-tools.ts`、`host-tools.ts`、`bash-script-policy.ts`、`packages/server/src/routes/files.ts` |
| 错误契约 | `packages/shared/src/errors.ts`、`packages/server/src/routes/settings.ts`、`routes/skills.ts`、前端错误边界 |

特别注意：host 已加入动态 Design Skill、Host Contract、Host tools 与 `designSkillId`。不得用旧版 `agent.ts`、`mcp-tools.ts`、`routes/sessions.ts`、`routes/skills.ts`、`App.tsx`、`Workspace.tsx` 或 `useSessionWorkspace.ts` 整文件覆盖。

## 修复后的验证矩阵

- 单元/集成：正文 block 合并、provider abort vs user stop、并发 start、A/B stale finalizer、stop timeout、steer FIFO、SessionStore 并发 patch、AskUser 四类 race。
- 路径：Write/Edit/image/host tools workspace escape，Node preload flags，文件/目录/循环 symlink，目录前缀碰撞。
- 浏览器：A/B/A 快速切换、back/forward、无效 hash、SSE 断网恢复、stop 中画布、文件读取错误可见性。
- 兼容：`../assets`、query/hash、外链/data URL/hash anchor；仅在决定支持时测试 `/assets`。
- 回归：`?demo`、`?demo&empty`、无历史 session 空态、新建草稿、Design Skill 选择/创建。

每批修复后运行：

```bash
pnpm typecheck
pnpm test
pnpm build
```

建议将生命周期、SessionStore、路径安全、前端异步状态分为独立提交，避免再次形成跨 agent-core/server/web 的大范围混合提交。
