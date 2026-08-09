# Host 分支后续问题核验报告

> 状态：历史问题与验证证据快照，已冻结
>
> 当前权威方案与验收状态：[`agent-runtime-technical-design.md`](./agent-runtime-technical-design.md)
>
> 本文保留问题复现、当时源码判断和浏览器/Provider 证据。所有“当前”“已修复”“已完成”及统计表均以原核验日期为准，不代表重构后的完成度。
>
> 核验分支：`feat/host-contract-harness`
>
> 核验基线：`76a81dd`（源码与 `1121b15` 相同，额外提交仅新增初版问题清单）
>
> 初始核验日期：2026-07-29；修复状态复核：2026-08-02
>
> 范围：逐项核验原 `refactor/chat-message-display` 工作区留下的问题，并跟踪后续新增的真实轨迹问题及源码修复。本文中的“已确认”只表示问题成立，不等于已经修复。

## 重构后的阅读方式

本文只用于追溯症状和原始证据，不能再作为实现索引。最终重构已经删除 JSON
`SessionStore`、transcript/UI 合并、`session-lifecycle`、`session-hygiene`、`/steer`
注入和 Bash 脚本白名单等旧边界，并用 SQLite RuntimeStore、typed turn、cursor replay、
capability matrix 和 mandatory `PreToolUse` 取代。下文出现这些名称时，均表示核验当时的
实现，不表示应恢复或继续维护。

当前版本对这些历史问题的归并如下：

- RUN/SESSION/ASK/SSE/ROUTE/UI/CANVAS 归入 durable turn、Question、Canvas 和 event projection；
- PATH-001/002/003 归入 task capability、路径 containment 和静态资源边界，设计任务不再暴露 Bash；
- ERROR 系列归入 typed AppError 与工具错误双通道；
- 最终实现、自动化结果和未完成的浏览器/六 Skill 验收，以
  [`agent-runtime-technical-design.md`](./agent-runtime-technical-design.md) 为准。

## 总结

旧工作区不需要恢复或合并。host 分支已经包含旧分支的已提交历史，并增加了 Design Skill、Host Contract、Host tools 与 `designSkillId`；旧文件不能整文件覆盖回来。

当时状态以核验时的代码、自动化测试和已留档 Provider/浏览器轨迹为准：

| 当时状态 | 数量 | Issue |
|---|---:|---|
| 已确认，已修复并验证 | 14 | CHAT-001、AGENT-001、RUN-001、RUN-002、RUN-003、RUN-004、RUN-005、SESSION-001、ASK-001、SSE-002、UI-002、PATH-001、PATH-002、PATH-003 |
| 已确认，修复已实现，待专项或浏览器验证 | 9 | SSE-001、ROUTE-001、ROUTE-002、UI-001、CANVAS-001、CANVAS-002、ERROR-001、ERROR-002、ERROR-003 |
| 不构成当前主路径 bug | 3 | PREVIEW-001、CONFIG-001、HYGIENE-001 |
| 回归验收项，待浏览器集成验证 | 1 | DEMO-001 |

当前没有“已确认但尚未开始修复”的条目。第二行的 9 项已经有源码实现，但缺少对应的竞态、断网、错误注入或浏览器回归证据，因此不能算作完整闭环。

剩余闭环顺序建议：

1. 用浏览器覆盖 SSE 断线恢复、A/B/A 路由切换、空/无效 hash、历史消息 loading 和 stop 后画布状态。
2. 用 API 错误注入覆盖画布/文件读取失败，以及 settings/skills 的统一错误体。
3. 运行 `?demo`、`?demo&empty`、无历史 session 和新建草稿回归。

## 核验方法与限制

- 静态检查当前分支控制流、状态所有权、错误契约和路径解析。
- 对纯函数与竞态运行最小探针，不修改产品源码。
- SessionStore 探针使用临时 `DESIGN_AGENT_DATA_ROOT`，40 轮并发写入三个互不冲突字段。
- Agent stop 探针用两个假的 run handle 重现超时与新旧 handle 交错。
- 初始核验未调用真实 Claude provider；后续 RUN-004、RUN-005、SSE-002 已由真实 Provider 轨迹补证，UI-002 已做隔离浏览器回归。浏览器断网、back/forward、画布竞态和 `?demo` 仍按对应条目标记为待验证。

## 逐项核验与修复状态

### CHAT-001 连续正文块无分隔粘连

**结论：已确认，已修复并验证。**

初始实现使用 `merged.join('')`，最小探针结果：

```text
["Hello", "world"]                 -> "Helloworld"
["First paragraph", "Second paragraph"] -> "First paragraphSecond paragraph"
["Host", " Contract", "清楚", "了"]   -> "Host Contract清楚了"
["Hello", "Hello world"]          -> "Hello world"
```

前导空格 token 与累积快照可以正确合并，真正独立的正文/Markdown block 会丢失边界。当前实现已在保留 token、累积快照及 reasoning/think 清理行为的同时，为独立正文块补入段落边界；`packages/web/test/scrub.test.ts` 覆盖上述样例。

### AGENT-001 Provider 中断被标记为成功

**结论：已确认，已修复并通过 SDK terminal message 回放测试。**

初始控制流对 `aborted_streaming` / `aborted_tools` 只记录日志后返回，服务端最终会计算为 `outcome=ok`。

当前消息投影会把没有宿主 interrupt reason 的 provider abort 映射为 `AGENT_FAILED`；user、superseded、shutdown 中断仍映射为 `aborted`。`sdk-stream-dedupe.test.ts` 已覆盖两类 provider abort 和三类宿主中断。

### RUN-001 启动窗口没有原子占位

**结论：已确认，已修复并验证。**

`POST /messages` 在 `packages/server/src/routes/sessions.ts:140` 仅当持久状态为 running 且 `runningAgents` 已有 handle 时返回 busy；但 handle 要等 `runDesignAgent()` resolve 后才在 `:362` 写入。此窗口内：

- 第二个 POST 可以通过 busy 检查并再次启动。
- `setBusy()` 已落盘，但 hygiene 看不到 handle，会把会话愈合为 zombie。
- stop 看不到 handle，只能按“无运行实例”处理。

当前 `claimRunSlot()` 会同步占用 `starting` slot，随后按同一 `runId` attach handle；并发启动回归测试验证第二次 claim 被拒绝。

### RUN-002 旧 run finalizer 可以覆盖新 run

**结论：已确认，已修复并验证。**

`onDone` / `onError` 在 `packages/server/src/routes/sessions.ts:259` 和 `:317` 按 sessionId 无条件删 handle、落盘和发 finish，没有 runId 校验。`awaitInterruptRunningAgent()` 也按 sessionId 在 finally 删除。

最小探针把 A 放入 map、开始等待 A interrupt、再用 B 替换；A 超时后 B 也被删掉：

```json
{"handleAfterTimeout": null}
```

当前 slot、finalizer、状态写入和释放均带 `runId`；回归测试验证 A 的迟到 finalizer 不能删除 B。

### RUN-003 stop 超时被当作已释放

**结论：已确认，已修复并验证。**

`packages/server/src/agent-state.ts:127` 捕获 interrupt 失败/超时，`:139` 仍删除 handle 并正常 resolve。于是 `/stop` 的外层 catch 实际接不到该失败，会继续 `markUserStop` 并返回 200。原进程可能仍运行，且之后无法再通过 map 中断。

当前 stop 超时会保留 `stopping` slot 并返回失败，只有对应 SDK run settled 后才释放；相关路径已有回归测试。

### RUN-004 PromptQueue 关闭后的 steer

**结论：真实 Provider 轨迹确认，已修复。**

会话 `d87b6ecf-c2ae-4212-95ac-d010d56b9f9e` 在同一 SDK query 内注入
`priority: 'now'` steer 后，新的用户消息和模型输出仍继续，但所有需要控制响应的
`Write`、`Edit` 和 Host MCP 调用开始返回 `Stream closed`；自动批准的 `ls`、`date`、
`echo` 仍可执行。这证明关闭的是权限/MCP 控制通道，不是模型输出流或文件系统。

旧实现把这些结果投影成红色工具错误，Hook 又收不到该类 transport failure，Agent
因此尝试 Write、heredoc、Python、echo 等变体直到耗尽 40 个回合。

修复后每个平台 run 只承载一条用户消息：`/steer` 先进入 pending FIFO，把当前 run
标为 `superseded` 并中断，再用相同 `claudeSessionId` 启动 successor query。旧 run
以 `aborted + continued` 收尾，不写失败终态。控制通道关闭的 tool result 统一投影为
`stopped`；若没有 supersede/stop 意图却出现该错误，首个结果会触发 run 级止损，
不进入 ToolFailureGuard，也不允许模型继续重试。

### RUN-005 显式中断被 SDK terminal message 二次报错

**结论：真实 steer 轨迹确认，已修复。**

successor 切换已经正确执行时，SDK 仍会返回
`error_during_execution + terminal_reason=aborted_streaming`。旧消息投影不知道宿主
已经设置 `superseded`，因此先发出“模型生成被服务端中断，请重试”的
`AGENT_FAILED`；服务端随后才发正确的
`turn.finish(outcome=aborted, continued=true)`。用户会在正常接管过程中看到一次虚假
失败提示。

修复后 `SdkMessageContext` 显式提供当前 interrupt reason。只有 `user`、
`superseded`、`shutdown` 与 SDK abort terminal reason 同时出现时抑制错误；没有宿主
意图的 provider abort 仍发 `AGENT_FAILED`。三种宿主中断和两种 provider abort 均有
消息投影层回归测试。

### SESSION-001 并发更新 `meta.json` 丢字段

**结论：已确认，已修复并通过并发 patch 回归测试。**

`packages/agent-core/src/session-store/index.ts:56` 的 `updateSession()` 是无锁 read-modify-write，`replaceSession()` 同样无锁；tmp 名只含 PID 与毫秒时间戳。

40 轮并发写 `claudeSessionId`、`designLibrary`、`designSkillId` 的结果：

```json
{"iterations":40,"lost":40,"errors":78}
```

即 40/40 最终缺字段，并且同毫秒 tmp 文件名碰撞产生 78 个 rejected write。当前 SessionStore 已按 session 串行化 mutation，并使用唯一原子写临时文件；并发写三个互不冲突字段的回归测试通过。

### ASK-001 AskUserQuestion 缺少稳定错误和替换语义

**结论：已确认，已修复并验证。**

- `packages/server/src/routes/sessions.ts:215` timeout reject 普通 `Error`，没有 `ASK_USER_TIMEOUT`。
- `packages/server/src/agent-state.ts:149` stop/shutdown reject 普通 `Error`，没有 `ASK_USER_CANCELLED`。
- 新问题直接 `pendingQuestions.set(sessionId, ...)` 覆盖旧 resolver；旧 timer 因 identity 不匹配直接返回，旧 Promise 永不 settle。
- 旧消息级 answer 路由读取从未在当前流程登记的 `answerQueues`，即使没有 resolver 也返回 200。

当前每个问题均有 identity，answer、timeout、stop 和新问题替换只允许单次 settle，并分别返回稳定的 `ASK_USER_TIMEOUT` / `ASK_USER_CANCELLED`。SSE 重连还会回放当前 pending question，answer 路由在没有待回答问题时返回 404。

### SSE-001 断线后不会可靠重连

**结论：已确认，修复已实现；待浏览器断网恢复验证。**

初始订阅是一次性 fetch stream，断线后只拉一次 session 快照；若状态仍是 running，不会重新订阅。

当前实现加入 1s 至 10s 指数退避重连，并在断线后对账 session 与 transcript；服务端新连接会回放 session occupancy 和 pending question。源码链路已补齐，但仍需浏览器断网期间发生 message、question、canvas 和 finish 的组合验证。

### SSE-002 正常 `signature_delta` 被记录为未知事件

**结论：真实 Provider 轨迹确认，已修复。**

每个带 reasoning 的 assistant block 都会收到 provider `signature_delta`。它是签名元数据，
不应投影到 UI。旧 handler 虽未发 SSE，却把每一条都打印为
`unhandled delta type=signature_delta`，导致正常轨迹充满误报，掩盖真正的协议字段变化。

修复后明确忽略该类型；未知 delta 仍保留诊断日志。回归测试保证它不产生 SSE，也不
调用 `console.log`。

### ROUTE-001 快速切换会话时旧响应回灌

**结论：已确认，修复已实现；待浏览器快速切换与 back/forward 验证。**

消息加载原本已有 `sessionLoadGenRef` 检查，原文关于 `getMessages` 普遍回灌的描述不成立。初始核验仍发现下列未绑定 generation/session identity 的路径：

- `packages/web/src/app/useSessionWorkspace.ts:660` 的 `handleSelectSession -> getSession` 可用 A 的晚响应覆盖 B。
- `packages/web/src/shared/hooks/useSessionRoute.ts:25` 的 hash load 没有 abort/generation，A/B hash 请求会乱序落地。
- 画布恢复没有 session 校验，见 CANVAS-001。

当前 `selectCurrentSession()` 统一推进 session generation 并清理工作区，hash loader 也用独立 request generation 丢弃乱序响应；click handler 不再额外请求 session。待浏览器模拟 A/B/A 延迟响应和 back/forward 做最终闭环。

### ROUTE-002 空路由或无效 hash 保留旧工作区

**结论：已确认，修复已实现；待空路由与无效 hash 浏览器验证。**

初始实现遇到无 hash 或加载失败时只清 `currentSession`，旧消息、pending question 和画布仍可能保留。

当前 hash 路由通过 `selectCurrentSession(null)` 进入统一清理路径，清除 messages、pending question、canvas 和相关操作状态；非 404 错误会显示稳定提示。待空 hash、404 和网络失败的浏览器验证。

### UI-001 历史消息 loading 体验

**结论：已确认，修复已实现；待历史消息 loading 浏览器验证。**

初始核验时，历史消息 loading 不会闪欢迎页，但会卸载整个 `Workspace`，composer 和状态 banner 一并不可用。

当前 `Workspace` 始终挂载，loading 只替换时间线内容，composer 和状态 banner 保留，同时 `messagesLoading` 不进入 welcome state。仍需浏览器验证布局和输入体验。

### UI-002 “继续对话”按钮没有继续行为

**结论：用户实测确认，已修复。**

失败横幅的“继续对话”原先只调用 `editorRef.current.focus()`。输入框已可见或已有焦点
时没有任何视觉变化，也没有请求、状态转换或新 turn，按钮语义与行为不一致。

修复后普通系统/API/启动失败显示“继续完成”，点击会提交恢复指令并启动真实 turn；
缺少可 resume 的 Claude session 时回放最近一条用户指令。`tool_loop` 不能原样重试，
因此显示“输入调整”，点击后收起横幅、滚动到 composer 并聚焦，要求用户改变条件。

隔离浏览器回归已验证：点击“继续完成”后真实发出 `POST /messages`，
请求挂起期间失败横幅消失、进度条和“停止”按钮出现；请求体保留原
`designSkillId` 并使用 resume 指令。纯函数回归覆盖可 resume、无 session 回放和启动失败恢复横幅。

### CANVAS-001 旧会话画布恢复覆盖新会话

**结论：已确认，修复已实现；待 A/B/A 画布恢复竞态验证。**

初始 `restoreCanvasFromWorkspace(sessionId)` 在多个 await 后直接写共享画布状态；A 恢复期间切到 B，A 的结果与 finally 都可以落到 B。

当前 restore 绑定 `sessionId + restoreGeneration`，每个 await 后以及 finally 写状态前都会验证归属，切换时还会主动使旧 generation 失效。缺少可控延迟下的 A/B/A 浏览器回归。

### CANVAS-002 用户停止被显示成页面失败

**结论：已确认，修复已实现；待 stop 中画布浏览器验证。**

初始实现对所有非 ok outcome 调 `markGeneratingPagesAsError`，`aborted` 因此被显示为页面失败。

当前只有 `outcome=error` 会标红并以 error 状态恢复；`aborted` 从 workspace 实况恢复并保留已经写出的 HTML。仍需浏览器验证生成中主动 stop 的可见状态。

### ERROR-001 用英文消息正则猜停止原因

**结论：已确认，修复已实现；待错误注入回归。**

初始实现除检查 `AGENT_STOPPED` 外，还用英文消息正则吞掉 abort 类错误，provider/network 错误可能误判为用户 stop。

当前 UI 只按稳定的 `AppErrorBody.code` 忽略 `AGENT_STOPPED` / `ASK_USER_CANCELLED`，不再匹配英文 message。仍需注入 provider/network AbortError 验证错误可见性。

### ERROR-002 文件与画布恢复静默失败

**结论：已确认，修复已实现；待文件/画布读取错误注入回归。**

- 初始实现静默吞 device type、单个 HTML、整个 workspace 恢复以及 Preview 文件列表/文件读取失败。

当前陈旧 restore 请求按 identity 静默丢弃，当前会话的 workspace、页面文件、文件列表和文件读取失败均显示中文错误；device type 读取也进入统一 restore 错误路径。仍需 API 错误注入回归。

### ERROR-003 settings/skills 未统一错误契约

**结论：已确认，修复已实现；待 settings/skills API 回归。**

初始 settings/skills 路由混用 `{ error: string }` 与 `{ error: AppErrorBody }`，客户端只能回退到 HTTP status。

当前 settings 和 Design Skill API 均用 `appError(...)` 返回 `{ error: AppErrorBody }`。静态检查和类型检查通过，仍需逐个非 2xx 分支的 API 回归。

### PREVIEW-001 资源路径解析

**结论：原问题仅部分成立，不构成当前主路径 bug。**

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

**结论：已确认，已修复并验证；当前产品仍不宣称是完整 OS 沙箱。**

- `packages/agent-core/src/agent.ts:496` 把 bare `Write` / `Edit` 放入 `allowedTools`，SDK 会绕过 `canUseTool`；permission gate 没有对应路径检查。
- `packages/agent-core/src/mcp-tools.ts:29` 把任意 `output_path` 直接交给 image provider。
- Host create tool 只检查 project 是否位于调用方传入的 `workspace_path`，但没有把该参数与本轮 session workspace 比对；传入另一个已存在目录仍可写。
- Host validate tool 同样信任调用方的 `workspace_path/project`，可读取其他目录。

当前运行时闭包绑定权威 workspace：PreToolUse 强制检查 Read/Grep/Glob/Write/Edit/Bash/Skill，image 与 Host MCP server 也绑定同一 workspace；路径 helper 同时处理 lexical boundary、realpath 和 symlink，SDK sandbox 再提供一层写范围限制。相关纯策略和 symlink 测试通过。Bash 仍按产品命令策略放行一部分命令，因此这里不宣称形成完整 OS 沙箱。

### PATH-002 Node preload flag 绕过脚本白名单

**结论：已确认，已修复并验证。**

`packages/agent-core/src/bash-script-policy.ts:21` 只识别紧跟 `node` 的非 flag token。以下命令全部被判定 `{allow:true}`：

```text
node --require /tmp/evil.js /tmp/scan-minimal.mjs
node -r /tmp/evil.js /tmp/scan-minimal.mjs
node --import=/tmp/evil.js /tmp/scan-minimal.mjs
node --loader /tmp/evil.mjs /tmp/scan-minimal.mjs
```

当前策略拒绝 eval/print/preload/import/loader 的长短、空格和等号形式，并继续支持动态 Design Skill 官方脚本目录；回归测试覆盖原重现命令。

### PATH-003 workspace 文件 API 可经 symlink 逃逸

**结论：已确认，已修复并验证。**

`packages/server/src/routes/files.ts:105` 用 lexical `startsWith(basePath)` 判断包含关系，存在相似前缀问题。文件读取使用 `statSync/readFileSync`，会跟随文件 symlink；递归 walk 使用 `statSync`，会跟随目录 symlink，既可逃逸也可形成循环。

当前文件 API 统一使用 `resolveWorkspacePath`，以 lexical boundary + realpath 检查包含关系；读取和递归 walk 使用 `lstat` 并跳过 symlink。路径 helper 的文件、目录、前缀碰撞和 `.da` symlink 回归测试通过。

### CONFIG-001 server/web 端口不可配置

**结论：事实存在，但不构成当前 bug。**

`packages/server/src/index.ts:64` 固定 5181，`packages/web/vite.config.ts:7` 与 `:11` 固定 5180/5181。它会影响多 worktree 并行开发，但 README 的默认启动契约仍可用，也不是其他修复的依赖。

若团队确认需要并行启动，再独立加入 `PORT`、`WEB_PORT`、`API_PROXY_TARGET`，并同步启动日志与 README；不要混入生命周期修复。

### HYGIENE-001 空草稿 GC 从 1 分钟改为 24 小时

**结论：不构成当前 bug，缺少产品需求。**

当前前端点击“新建”只进入内存 draft，首条消息发送时才创建 session，因此正常空草稿不会因用户停留而被 GC。服务端 1 分钟策略只影响“session 已创建但尚无 `claudeSessionId`、仍是默认标题”的异常/失败窗口。

改为 24 小时会显著延长孤立 session 保留时间；在没有保留时长需求与测试前不应迁移旧改动。若要调整，应先定义 create/update/send 部分失败后的清理语义。

### DEMO-001 `?demo` / `?empty` 回归保护

**结论：回归验收项；静态检查通过，仍待浏览器集成验证。**

`packages/web/src/app/App.tsx:61` 与 `:64` 仍解析两个参数；demo fixture 注入和 `isEmptyMode` 分支仍在，点击“新建”也仍进入不落盘的 draft。此项本质是回归验收项，不是已观察到的 bug。

任何 App/Workspace 修改后都应在浏览器验证：`?demo` fixture、`?demo&empty` 强制空态、无历史 session 空态、点击新建进入 composer、Design Skill picker。

## 不要重复迁移的内容

以下能力已经在 host 中，保留现实现并针对上述窄问题修正：

- SDK stream UUID 变化时复用同一 part，以及两条 UUID thrash 回归测试。
- `content_block_start` 时重置下一条 assistant 的 index -> part 映射。
- `mergeAssistantTextChunks` / `buildBlocks` 的 token 与累积快照合并框架。
- `assistantContentScore` 与 transcript/live 合并策略。
- `/steer` 始终进入 pending FIFO，并通过 superseded interrupt 启动 successor query；
  不再向活动 query 注入 follow-up。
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
