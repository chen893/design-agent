# 工具错误处理最终技术方案（STAR）

> 状态：历史实现快照，已冻结；不再是当前方案或完成度依据
>
> 当前权威方案：[`agent-runtime-technical-design.md`](./agent-runtime-technical-design.md)
>
> 本文保留 2026-08-01 当时的 SDK 研究、轨迹证据和取舍。文中的“当前”“已实现”“已完成”及测试数字仅描述当时快照，不能用于判断重构后的合同或验收状态。
>
> 最后更新：2026-08-01
> 依据：仓库当前实现、根目录 `claude-agent-sdk.md`、锁定的
> `@anthropic-ai/claude-agent-sdk@0.3.202` 类型声明

## 决策摘要

最终采用“SDK hook 控制面 + query 级纯状态机 + 分受众错误契约”：

1. `PreToolUse` 是所有工具的静态授权和失败循环前置拦截入口。
2. `PostToolUse`、`PostToolUseFailure`、`PermissionDenied` 记录工具结果；SDK 消息流
   只负责补充 UI 投影和 run 终态，不承担授权或循环控制。
3. `ToolFailureGuard` 对同一调用的重复失败先给 Agent 具体纠错上下文，再阻断，
   最后受控结束当前 query。
4. 给 Agent、给用户、给日志的信息使用不同通道，不再共享泛化提示。
5. `Read`、`Grep`、`Glob`、`Skill` 显式自动批准；每次调用仍由 `PreToolUse`
   校验实际目标，破坏性能力保持受限。
6. Host Contract 的必要调用顺序直接写入运行时系统提示，确定性细节由 Host tool
   schema/result 承担；Design Skill 完全不复制或引用平台契约。
7. 不自动重放完整 run，不复制 open-design 的守卫实现或失败分类体系。

## S - Situation：问题与约束

### S1. SDK 的真实执行边界

- SDK 文档明确说明 `allowedTools` 是“无需提示即可自动批准”，不是工具 allowlist；
  未列出的工具仍进入权限流。它解决能力可用性和交互摩擦，不是安全边界。
- 锁定 SDK 的类型声明还说明，native builds 可能使用 Bash `find`/`grep` 代替专用
  `Grep`/`Glob`；要稳定提供专用搜索工具，必须在 `tools` 或 `allowedTools` 中显式列出。
- `allowedTools` 中的调用不会进入 `canUseTool`。SDK 文档明确要求：若要限制每次
  工具调用，应使用 `PreToolUse` hook。因此路径、Bash、Skill 和失败循环策略必须
  放在该 hook。
- `canUseTool` 只在 SDK 进入权限询问流程时调用。当前实现用它处理
  `AskUserQuestion`，并复用静态策略作为兜底。
- `sdk-message-handler.ts` 接收的是执行后的消息。它适合更新工具卡和分类 result，
  但不能作为授权或循环阻断的权威入口。
- `maxTurns`、Provider retry 和 watchdog 无法识别“相同调用无进展失败”。

### S2. 原方案审核结论

| 原方案主张 | 审核结论 | 技术理由 |
|---|---|---|
| 直接移植 open-design guard | 拒绝 | 外部 CLI 与进程内 SDK 的生命周期不同 |
| 在消息 handler 中观察并终止循环 | 拒绝 | handler 只能看到执行后事件 |
| 由 `canUseTool` 阻断重复失败 | 不足 | 自动批准工具可能跳过它，必须使用 `PreToolUse` |
| 通过 `{code, hint}` 同时指导 Agent 和用户 | 拒绝 | 两类受众需要的信息和安全边界不同 |
| UI 展示“查看修正建议” | 拒绝 | 内部 Agent 指令对用户不可操作，也会掩盖真实错误 |
| 大规模文本正则分类和 `userAction` | 延后 | 当前只实现可验证的工具错误与循环终态 |
| 自动重试完整 run | 拒绝 | Write/Edit/Bash/MCP 可能已有副作用 |

### S3. 错误域与权威来源

| 错误域 | 权威来源 | 当前处理 |
|---|---|---|
| 静态策略拒绝 | `PreToolUse` 调用共享 `evaluateToolAccess` | 工具行错误；计入 permission failure |
| 交互权限拒绝 | `canUseTool` / `PermissionDenied` | 兜底记录并按 `toolUseId` 去重 |
| SDK 工具执行失败 | `PostToolUseFailure` | 记录 execution failure，必要时给 Agent context |
| host/MCP 结构化失败 | `PostToolUse` 的响应内容 | 识别 `isError` 或 `structuredContent.ok === false` |
| SDK `tool_result.is_error` | 消息 handler | UI 补偿投影，不作为 guard 主数据源 |
| 工具循环终止 | 本地 guard marker | `AGENT_TOOL_LOOP` + `EndedReason='tool_loop'` |
| 用户停止 | 本地 interrupt intent | `aborted`，不归类为失败 |

### S4. 真实 steer 轨迹暴露的控制通道故障

会话 `d87b6ecf-c2ae-4212-95ac-d010d56b9f9e` 证明，同一个 query 内注入
`priority: 'now'` 后，SDK 可以继续输出模型消息和执行自动批准工具，但需要
`canUseTool` 回执的写入与 Host MCP 会统一返回 `Stream closed`。这不是普通权限拒绝，
也不是某个工具的输入错误；它表示 query 的控制通道已经不可用。

旧架构让模型继续收到可重试形态的 tool result，而 Hooks 没有机会观察或累计该失败，
最终出现 30 余次无效调用并耗尽 40 个回合。该问题不能靠提高 Guard 正则覆盖解决，
必须改变 steer 的 query 生命周期。

## T - Task：目标与验收口径

### T1. 目标

1. 所有工具在执行前都经过同一静态策略，不能因 `allowedTools` 自动批准绕过。
2. `Read`、`Grep`、`Glob` 和当前 `Skill` 默认可用且无需用户确认；写入、Bash、MCP
   等能力继续按实际目标和副作用受限。
3. 平台交付规则在运行时直接提供，不产生额外文件发现、权限失败和无意义重试。
4. 同一工具、同一目标、同一稳定失败原因的重复调用在有限次数内被纠正和停止。
5. Agent 收到最近错误、失败类别和具体下一步；用户只看到真实工具错误和 run 状态。
6. 工具错误、run 错误、日志诊断有独立契约，并可通过 `toolUseId` 关联。
7. `.da`、受保护资源和官方脚本的间接路径不能绕过 workspace 边界。

### T2. 非目标

- 不构建通用 `RunFailure`、`failureCategory` 或 `userAction` 平台。
- 不根据任意英文堆栈推断完整业务分类。
- 不自动重放包含潜在副作用的完整 agent run。
- 不把每个工具失败升级为 session 失败、全局 toast 或用户 CTA。
- 不兼容旧 SSE error 形状；当前无用户，shared/server/web 同批次重构。

### T3. 可量化行为

- 对已经执行并失败的同一调用：第 1 次记录，第 2 次通过 hook
  `additionalContext` 指导；第 3、4 次在 `PreToolUse` 阻断；第 5 次受控停止。
- 静态策略拒绝从第 1 次就不执行，第 2 次起附加具体纠错上下文；此路径由 query
  总失败上限兜底停止，不套用“先执行两次”的状态序列。
- query 内累计 12 次失败时兜底停止。
- guard 最多保留 256 条 failure records，同一 `toolUseId` 只记录一次。
- 相同 `callKey` 成功时只清除该调用的失败记录；无关成功不清除历史。
- 默认模式为 `enforce`；`DESIGN_AGENT_TOOL_FAILURE_GUARD` 可设为
  `observe` 或 `off`，仅在新 query 创建 guard 时读取。
- 工具错误只更新行内状态；`tool_loop` 或其他 run 错误才进入 session 终态。

## A - Action：落地设计

### A1. 控制流

```text
model proposes tool
        |
        v
PreToolUse
  |-- evaluateToolAccess: allow / deny / normalize input
  `-- ToolFailureGuard.beforeUse: allow / deny / stop
        |
        v
SDK permission flow -> canUseTool only when SDK asks
        |
        v
tool execution
  | success                     | failure
  v                             v
PostToolUse                 PostToolUseFailure
recordSuccess()             recordFailure() + additionalContext
  |                             |
  `--------------+--------------'
                 v
SDK message stream: UI/result projection only
                 |
                 v
SSE tool/run error + persisted session terminal state
```

控制原则是：hook 决定能否执行和是否继续；message handler 决定如何投影；
session lifecycle 决定如何持久化终态。

### A2. 静态授权与路径安全

`evaluateToolAccess()` 是纯判断，由 `PreToolUse` 强制调用，并由 `canUseTool` 复用：

- `tools` 显式暴露 `Read`、`Grep`、`Glob` 和按 task kind 允许的 built-ins；
  `mcpServers` 暴露 Host/生图能力。运行时不显式设置 `allowedTools`。
- Read/Glob/Grep 只允许 workspace、当前设计 Skill 和显式设计库读取根。
- Write/Edit 只允许 workspace，且 `.da` 始终拒绝。
- 路径在词法检查后再次解析真实路径；现存目标、父目录和符号链接别名都不能越界。
- 受保护实现资源同时按请求路径和真实路径拒绝。
- Bash 只允许白名单命令、官方脚本和明确支持的参数；未知参数拒绝。
- Skill 只允许当前 query 选择的设计 Skill。
- SDK sandbox 额外配置 `.da` 的 `denyRead/denyWrite`，作为纵深防御。

这里必须区分两个概念：`tools/mcpServers` 决定“本轮暴露什么”，`PreToolUse` 决定
“本次具体调用是否允许”。`canUseTool` 只处理 SDK 权限流并复用同一判断，合法的
Read/Grep/Glob 无需人工确认；越界路径仍在执行前被 hook 拒绝。Bash
`find`/`grep`/`ls` 不作为读取替代通道，避免 shell 语法扩大策略面。

官方脚本本身也复核派生路径：

- `scan-minimal.mjs` 校验 `css.json.font.assets.*.zipPath` 必须留在项目内。
- `apply-theme-head.mjs` 校验 `.design` 中的 `htmlSrc`、`imageSrc` 必须留在项目内。

这两层都必须存在：调用参数安全不代表脚本读取的配置内容安全。

### A3. `ToolFailureGuard`

`packages/agent-core/src/tool-failure-guard.ts` 按一次 SDK `query()` 创建，query 结束后释放。
它不会把旧 query 的失败状态带入新请求或 resume。

实际公开 API：

```ts
guard.beforeUse(toolName, input, toolUseId)
guard.recordFailure({ toolName, input, toolUseId, kind, error })
guard.recordSuccess(toolName, input, toolUseId)
guard.hasObservedToolUse(toolUseId)
```

键和记录规则：

- `callKey = hash(toolName + canonicalize(relevantInput))`。
- `failureKey = hash(callKey + failureKind + stableReason)`。
- `failureKind` 区分 `permission` 与 `execution`。
- `stableReason` 只取有限枚举：`path_not_found`、`path_denied`、
  `command_exit_nonzero`、`invalid_input`、`mcp_error`、`unknown`。
- 输入对象键排序、空白规范化、字段和集合限长后再 hash；未知工具回退到规范 JSON。
- 最近错误正文只保留受限长度用于 Agent 纠错，不作为 key，也不作为固定 UI 指令。

状态机：

1. 对实际执行失败，`recordFailure()` 第一次只记录并返回 `allow`。
2. 第二次返回 `guide`；Post hook 将 context 送给模型。
3. 后续相同 `callKey` 由 `beforeUse()` 返回 `deny`，不再执行工具。
4. 该调用累计第五次尝试，或 query 总失败达到 12 次时返回 `stop`。
5. 静态策略拒绝在 access 检查阶段直接调用 `recordFailure()`：第一次即拒绝，第二次
   起携带 guide，并由 query 总失败上限兜底停止。
6. `recordSuccess()` 仅删除相同 `callKey` 的记录。
7. `hasObservedToolUse()` 防止 Post hook、PermissionDenied 和其他补偿入口重复计数。

### A4. Hook 接入与 Agent 纠错

- `PreToolUse` 先执行静态策略，再调用 `beforeUse()`。策略拒绝立即用
  `recordFailure(kind:'permission')` 计数。
- `PostToolUseFailure` 记录 SDK 执行失败。第二次相同失败时，使用 SDK 支持的
  `additionalContext` 给模型补充纠错信息。
- `PostToolUse` 不假定 hook 名称等于成功；它检查结构化响应，识别 host/MCP
  返回的业务失败。
- `PermissionDenied` 只记录尚未观察过的 SDK 拒绝，避免和 `PreToolUse` 双计数。
- `canUseTool` 继续完成 `AskUserQuestion` 的异步 UI 往返，并复用静态策略兜底。
- 用户取消 `AskUserQuestion` 是交互停止，不是工具失败：不计入失败 guard，工具行
  投影为 `stopped`。

给 Agent 的 context 不是泛化口号。它包含：

- 相同失败出现次数；
- 最近一次具体错误；
- 根据稳定失败类别选择的下一步，例如核对真实路径、补齐前置写入、修正 schema
  字段、修改命令参数或修正 host contract 状态。

这些内容只进入 SDK 模型上下文，不进入用户 UI。

### A5. Host Contract 注入与文件写入顺序

- 页面设计 query 的系统提示直接包含 Host Contract 的必要规则；Skill 不声明服从、
  不复制目录结构，也不引用或搜索 `docs/host-contract.md`。
- `create_design_project` 的 tool description 和结果明确返回的 HTML 骨架已经存在。
- Claude Code 对已有文件有 read-before-write 保护，因此 Agent 必须对每个 tool 返回的
  精确 `htmlPath` 先 `Read` 一次，再首次 `Write/Edit`；不再用 `Glob` 猜路径。
- 创建 Design Skill 的 query 不注入页面交付细节，避免把页面运行规则污染到 Skill
  编写任务；安装 tool 只验证标准 frontmatter 和 skillId 一致性。

项目创建不实现为独立 Skill。它是每个设计运行都必须可用、顺序固定且需要确定性
校验的宿主能力；若做成 Skill，会多一次触发判断和上下文加载，还允许设计 Skill
意外覆盖平台不变量。最终分层为：

| 层 | 内容 | 载体 |
|---|---|---|
| 平台不变量 | 权限、workspace、目录、`.design`、画布同步 | `PreToolUse` + Host tools + validator |
| 模型必需顺序 | 何时建项、read-before-write、交付前校验 | runtime system prompt |
| 可替换方法论 | 风格判断、访谈、方向探索、设计评审 | Design Skill |

### A6. 跨层错误契约

工具级错误：

```ts
interface ToolErrorBody {
  v: 1
  code:
    | 'TOOL_PERMISSION_DENIED'
    | 'TOOL_PATH_DENIED'
    | 'TOOL_EXECUTION_FAILED'
    | 'TOOL_RETRY_BLOCKED'
  message: string
  attempt?: number
}
```

SSE error 是不兼容旧结构的判别联合：

```ts
type ErrorEvent =
  | { scope: 'tool'; toolUseId: string; error: ToolErrorBody }
  | { scope: 'run'; error: AppErrorBody }
```

三条信息通道严格分离：

- Agent：hook `additionalContext` 或 permission reason，包含可执行的纠错信息。
- UI：`ToolErrorBody.message`、`attempt` 和原工具结构化 `output`。
- 日志：原始错误和关联 ID；敏感输入不通过 SSE 扩散。

前端收到 tool error 后只合并对应工具行。`mergeToolErrorState()` 会保留已有
`output`，避免稍晚到达的 SSE error 覆盖结构化工具结果。工具错误不再弹全局 toast，
也不显示“请根据错误信息调整输入或改用其他工具”或“查看修正建议”。

### A7. Run 终态

只有 guard 确认停止时才设置本地 tool-loop marker 并发出 run error：

- `AppErrorCode='AGENT_TOOL_LOOP'`
- `EndedReason='tool_loop'`
- `MessageOutcome='error'`

server 优先读取显式 marker，把终态通过 session lifecycle 原子落盘并发布
`session_status`。不能只看到 SDK `terminal_reason='hook_stopped'` 就推断为循环；
其他 hook stop 仍按原有错误路径处理。用户 stop/shutdown 保持 aborted 语义。

当前没有实现通用 `RunFailure`、`failureCategory` 或 `userAction`。前端仅为
`tool_loop` 显示“工具连续失败，已停止”和“输入调整”，将用户带到输入框；系统、
Provider 或启动类失败显示“继续完成”，并真正发起恢复 turn，不再用仅聚焦输入框的
假动作冒充继续。

任务活动卡以 run outcome 为终态权威来源。一次成功 run 中已经恢复的工具错误仍可在
展开历史里审计，但不会把整轮标为“未完成”，也不会在折叠摘要里显示失败计数。

### A8. 文件级落地

| 文件 | 实际改动 |
|---|---|
| `packages/agent-core/src/tool-failure-guard.ts` | 失败 key、状态机、去重和容量限制 |
| `packages/agent-core/src/agent.ts` | 静态策略、四类 hooks、guard 生命周期、tool/run error 发射 |
| `packages/agent-core/src/path-safety.ts` | `.da`、真实路径和受保护路径复核 |
| `packages/agent-core/src/bash-script-policy.ts` | Bash 命令、脚本和参数白名单 |
| `packages/agent-core/src/sdk-message-handler.ts` | tool result 与 SDK result 的展示投影 |
| `packages/agent-core/src/transcript.ts` | 只恢复主会话 transcript，不再折叠禁用的子 Agent 记录 |
| `packages/agent-core/src/agent-definitions.ts` | Agent 错误处理约束、内联 Host Contract 与 read-before-write 流程 |
| `packages/agent-core/src/host-contract-scaffold.ts`、`host-tools.ts` | 明确返回路径已存在且必须先 Read |
| `packages/agent-core/src/part-builders.ts` | 用户取消提问投影为 `stopped` |
| `packages/shared/src/errors.ts` | `ToolErrorBody` 与 `AGENT_TOOL_LOOP` |
| `packages/shared/src/sse.ts` | tool/run error 判别联合 |
| `packages/shared/src/message.ts` | 保留 output 的工具错误状态合并函数 |
| `packages/shared/src/session.ts` | `EndedReason='tool_loop'` |
| `packages/server/src/session-lifecycle.ts` | `markToolLoop` 持久化终态 |
| `packages/server/src/routes/sessions.ts` | guard marker 到 server 终态的映射 |
| `packages/web/src/features/chat/useAgentEvents.ts` | tool error 行内合并，run error 才走全局错误路径 |
| `packages/web/src/features/chat/SessionStatusBanner.tsx` | tool-loop banner 与继续入口 |
| `packages/web/src/features/chat/message/taskActivitySummary.ts` | run outcome 驱动任务摘要 |
| `packages/web/src/features/canvas/PreviewCanvas.tsx` | 以 `CanvasPage[]` 为唯一画布模型，移除单 HTML 兼容态 |
| `packages/web/src/app/useSessionWorkspace.ts` | 首次消息加载、终态同步与 SSE 重连各自只有一个触发条件 |
| `packages/web/src/features/skills/createSkillDraft.ts` | 新 Skill 提示明确排除平台运行时契约 |
| `skills/*/SKILL.md` | 只保留设计方法与资源引用 |
| `skills/*/file-specs/design-minimal.md` | 删除五份重复平台规格 |
| `skills/claude-design/script/scan-minimal.mjs` | 字体 zip 派生路径校验 |
| `skills/claude-design/script/apply-theme-head.mjs` | HTML/图片派生路径校验 |

### A9. 回归覆盖与验证

自动化覆盖包括：

- key 规范化；第 2 次 guide、第 3/4 次 deny、第 5 次 stop；总失败上限；去重；
  无关成功不清零、同调用成功清零；observe 模式。
- 自动批准 host/MCP 工具仍经过 `PreToolUse`；静态策略拒绝立即计数；
  PermissionDenied 不重复计数；host/MCP 结构化错误保留具体错误。
- `.da` 直接路径和符号链接别名、受保护资源真实路径、Bash 未知参数、
  两个官方脚本的项目外派生路径均被拒绝。
- tool error 合并保留已有结构化 `output`。
- tool-loop server 终态和 web 事件处理回归。
- `Read/Grep/Glob/Skill` 显式自动批准，同时自动批准调用仍经过 `PreToolUse`。
- 页面 query 内联必要调用顺序；活动 Skill 不含 Host Contract、平台工具名或
  `file-specs`；Host tool 返回 read-before-write 指令。
- 用户取消 `AskUserQuestion` 投影为 `stopped`；成功 run 忽略已恢复错误并显示“已完成”。
- 失败的 Write 不发画布事件；成功 Write/Edit 后从磁盘重扫权威页面。
- run outcome 与摘要写入 session `turnResults`，刷新后重新附着到 transcript。
- `Agent/Task/TaskOutput` 禁用且旧消息折叠/UI 卡片已删除；回答只保留 session 级接口。
- 画布恢复只请求一次文件清单；首次会话加载不再重复请求 messages。

2026-08-01 最新全量验证：

```text
pnpm typecheck                         passed
pnpm test                              agent-core 69 passed, 1 skipped
                                       web 6 passed, server 9 passed
pnpm build                             passed（仅既有字体解析与 chunk-size warning）
git diff --check                       passed
git diff --cached --check              passed
original session browser regression    已完成；成功 run 显示“已完成”
                                       1 次 /messages，1 次 /files
                                       3 个页面恢复，console 无 error/warn
```

原始 session `ea07ac34-adbb-4ae9-8062-b2c2840ad11c` 已在浏览器回归：历史中的失败
仍可展开审计，但折叠摘要从“未完成 · 8 失败”恢复为“已完成”。真实 Provider E2E
仍由环境变量控制，测试套件中保持 skipped。

### A10. Steer 与控制通道终态

平台不再向活动 query 注入 follow-up。新的追加指令执行以下状态转换：

```text
running run + user steer
  -> persist pending user message (delivery=queued)
  -> mark active run superseded
  -> await SDK interrupt/settle
  -> turn.finish(outcome=aborted, continued=true)
  -> start successor query with the same claudeSessionId
  -> promote queued user message to accepted
```

前端以 `continued` 为队列权威：无论旧 run 是 `ok` 还是被 supersede 后的 `aborted`，
都保留 queued 消息，直到 successor 的 `message.upsert(delivery=accepted)` 到达。

`PromptQueue` 退化为单轮输入流：只发送首条消息，但在 SDK result 或 host interrupt
之前保持 iterable 打开，保证权限控制响应仍可写入 stdin。`AgentRunHandle` 删除
`enqueue()` 与兼容 `streamInput()`，从类型层禁止恢复旧路径。

tool result 若严格匹配 `Stream closed` 或 `Tool permission request failed: ... Stream closed`：

- 工具卡投影为 `stopped`，不发 `TOOL_EXECUTION_FAILED`；
- transcript 重载保持相同投影；
- 不计入 ToolFailureGuard；
- 已有 superseded/user-stop intent 时由该 intent 收尾；
- 没有中断意图时，首个结果发出具体 run error 并立即中断 query，保留已有文件。

SDK 在显式 `user`、`superseded` 或 `shutdown` interrupt 后，仍可能返回
`error_during_execution + aborted_streaming/aborted_tools`。消息投影层必须读取同一个
宿主 interrupt reason：有上述显式意图时不发 run error，也不记录错误日志；没有宿主
意图的同名 terminal reason 仍按 provider abort 发出 `AGENT_FAILED`。这样正常 steer 的
事件序列只有 `turn.finish(aborted, continued=true)`，不会先闪一次失败提示。

## R - Result：结果与剩余风险

### R1. 已达到的行为

- 自动批准工具不再绕过静态路径、Bash 和 Skill 策略。
- Read/Grep/Glob/Skill 默认可用；低风险发现不再因为权限配置矛盾而失败。
- Host Contract 不再触发不存在文件或 Skill 内副本的读取；已有骨架遵循
  read-before-write。
- Agent 在第二次相同失败时收到包含真实错误和具体下一步的纠错上下文。
- 对已经执行失败的调用，Agent 持续原样提交时第三次开始不执行，第五次结束当前
  query；静态违规调用从第一次就不执行。
- 单个工具错误只影响对应工具行；用户不再看到无意义的内部操作提示。
- 工具循环、普通 run 失败和用户停止在 SSE、UI 与持久态中保持不同语义。
- 成功 run 不再被已经恢复的工具错误错误标记为“未完成”；提问取消不再计为失败。
- 追加指令不再破坏 SDK 权限控制通道；被取代的工具显示为停止而非失败。
- 正常 stop/steer 不再被 SDK 的 abort terminal message 二次投影成失败。
- Provider 的正常 `signature_delta` 元数据不再作为未知协议事件重复打印。
- 失败横幅的“继续完成”会启动恢复 turn；需要用户改变输入的 tool loop 明确显示
  “输入调整”。
- `.da`、受保护资源和官方脚本派生路径有一致的真实路径防护。

### R2. 已知边界

- 稳定失败类别仍有少量受测文本匹配，只用于 guard 聚合和选择 Agent 下一步，
  不是完整业务错误分类器。
- guard 是 query 级内存状态，不跨新 query 或 resume 持久化。
- 当前没有服务端自动 run retry，也没有通用 `userAction` 模型。
- 自动化中的真实 Provider E2E 仍受环境变量控制并保持 skipped；轨迹会话
  `d87b6ecf-c2ae-4212-95ac-d010d56b9f9e` 已在架构修复后恢复并完成四页交付，
  Host Contract 返回 `pageCount=4`、`readyPageCount=4`、`issues=[]`。

### R3. 完成定义

当前改动以以下事实作为完成标准：静态策略全量经过 `PreToolUse`；重复失败状态机
和跨层错误契约有自动化覆盖；typecheck、全量测试、build 与 diff check 通过；
文档只陈述已经实现和已经验证的行为。真实 Provider 验证若后续启用，应作为补充
验收记录追加，而不是倒推修改现有错误契约。
