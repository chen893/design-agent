# 工具错误处理调研交接（历史记录）

> 状态：历史调研快照，已冻结；不得作为当前实现指南
>
> 当前权威方案：[`agent-runtime-technical-design.md`](./agent-runtime-technical-design.md)
>
> 本文中的“当前”“已实现”“已完成”和测试数字只描述交接时的工作区，后续已发生不兼容重构。
>
> 最后更新：2026-07-31
> 用途：保留问题背景、外部方案调研和被否决的设计，**不得作为当前实现指南**。

## 0. 交接结论

这份 handoff 最初建议把 open-design 的失败循环守卫迁入 design-agent，并把
`canUseTool`、SDK 消息流和统一“修正建议”作为主要接入点。后续结合根目录
`claude-agent-sdk.md`、锁定版本 `@anthropic-ai/claude-agent-sdk@0.3.202` 的类型声明
以及仓库代码审核后，确认这些建议不能直接落地：两个项目的运行时不同，
`canUseTool` 也不是所有工具调用都会经过的强制边界。

当时的后续方案见 `docs/tool-error-handling-final-plan.md`；当前合同见
`docs/agent-runtime-technical-design.md`。本文件只回答：
最初发现了什么、哪些思路有价值、哪些建议已经被推翻。

后续针对真实 session 的复现还确认了另一类问题：能力声明、权限策略和提示词互相
矛盾。只读查找被拒绝后，Agent 被引导改用同样被禁的 Bash；Skill 又要求读取运行时
不存在的 `docs/host-contract.md`。这不是失败 guard 能修好的问题，最终通过能力配置和
系统提示契约一起修正。

## 1. 原始问题

调研时 design-agent 已有轮次上限、Provider API retry 和 watchdog，但它们分别处理
回合数、上游请求和无活动超时，无法识别“同一工具、同一目标、同一原因持续失败”。
典型后果是 Agent 原样重试，直到耗尽 turns 或 watchdog 才结束。

同时，旧错误通道把不同受众混在一起：

- 模型需要最近一次具体错误、稳定失败类别和下一步纠正动作。
- 前端用户需要工具真实错误和当前运行结果，不需要 Agent 操作指令。
- 服务日志需要原始诊断信息和关联 ID，但不应把敏感输入直接推到 SSE。

“请根据错误信息调整输入或改用其他工具”这类句子对三类受众都缺乏有效信息，
因此不再作为 UI 提示，也不再作为给 Agent 的固定回填。

## 2. 外部方案调研的有效部分

open-design 提供了值得保留的设计洞察：

- 重复失败应按工具、目标和稳定失败原因聚合，而不是只看总错误次数。
- 读取成功或任意写入成功都不能自动等价为“任务已有进展”。
- 失败循环需要分级处理：先补充纠错上下文，再阻止相同调用，最后受控结束。
- 完整 run 可能包含 Write、Edit、Bash 或 MCP 副作用，不能默认自动重放。
- 单次工具失败和 run 终态失败必须使用不同的 UI 与持久化语义。

open-design 的具体进程终止方式、事件 chokepoint、默认阈值、shell 进展判断和
大规模失败分类没有迁移。它运行外部 CLI，而 design-agent 直接使用 Claude Agent
SDK；复制代码会绕过 SDK 已提供的 hook 生命周期，并制造第二套控制面。

## 3. 已否决或修正的原建议

| 原建议 | 最终处理 | 原因 |
|---|---|---|
| 以 `canUseTool` 作为同步授权网关 | 否决 | `allowedTools` 等自动批准路径可能跳过它；静态策略必须在 `PreToolUse` 执行 |
| 在 `sdk-message-handler` 中做循环控制 | 否决 | 消息流是执行后的展示投影，不能作为执行前拦截器 |
| 几乎直译 open-design guard | 否决 | 运行时、事件模型和停止方式不同；只复用“无进展重复失败”的思想 |
| 默认 `warn`，以后再决定是否阻断 | 调整 | 当前无用户，无兼容负担；实现默认 `enforce`，仍保留 `observe/off` 开关 |
| 任意写成功清零，读成功不清零 | 调整 | 当前只清除相同 `callKey` 的失败记录，不以工具读写类别猜测进展 |
| 每类工具拒绝都升级成 `AppErrorCode` | 否决 | 工具错误使用 `ToolErrorBody`；只有循环终止升级为 `AGENT_TOOL_LOOP` |
| `{code, hint}` 同时回给模型和 UI | 否决 | `hint` 混淆受众；模型走 hook context，UI 只展示真实错误和 attempt |
| UI 增加“查看修正建议” | 否决 | 修正策略是 Agent 内部控制信息，不是用户可操作事实 |
| 新增通用 `RunFailure/userAction` | 延后 | 当前需求只需要稳定 tool/run 边界和 `tool_loop` 终态，没有实现该类型 |
| 自动重试完整 run 一次 | 否决 | 无法保证工具副作用幂等 |
| 不自动批准任何读取，由 `canUseTool` 逐次决定 | 否决 | 造成低风险查找阻塞，且 `canUseTool` 本来就不是每次调用的安全边界 |
| 禁用 Bash 查找但不显式提供 `Grep/Glob` | 否决 | native SDK 构建可能不暴露专用工具，形成无可用发现能力的死路 |
| 让 Skill 读取 `docs/host-contract.md` | 否决 | 平台规则应由运行时直接提供，插件运行目录也不存在该仓库路径 |

## 4. 当前已实现结果

### 4.1 控制面

- `PreToolUse` 对所有工具执行静态访问策略和 `ToolFailureGuard.beforeUse()`。
- `PostToolUseFailure` 使用 `recordFailure()` 记录 SDK 执行失败。
- `PostToolUse` 检查 host/MCP 的 `isError` 与 `structuredContent.ok === false`，否则
  调用 `recordSuccess()`。
- `PermissionDenied` 只补记 SDK 产生的权限拒绝，并用 `hasObservedToolUse()` 去重。
- `canUseTool` 负责 `AskUserQuestion` 的 UI 往返，并复用静态策略作为权限流兜底，
  不是静态授权的权威入口。
- `tools/mcpServers` 按 task kind 暴露能力，不显式配置 `allowedTools`；Read/Grep/Glob
  由 `canUseTool` 在授权根内无交互批准，每次调用仍由 `PreToolUse` 校验实际目标。

### 4.2 安全边界

- Read/Glob/Grep/Write/Edit/Bash/Skill 静态策略集中在共享的访问判断中，由
  `PreToolUse` 强制执行。
- workspace `.da` 的直接路径和符号链接别名均拒绝读写。
- 受保护实现资源不能通过真实路径别名读取。
- Bash 只允许受支持命令和参数，未知脚本参数直接拒绝。
- 文件发现只走 Read/Grep/Glob，不开放 Bash `find`/`grep`/`ls` 作为旁路。
- 两个官方脚本对 `css.json` 的字体 zip 路径以及 `.design` 的 `htmlSrc/imageSrc`
  做真实路径复核，不能借间接配置读取项目外文件。

### 4.3 错误与 UI

- 工具错误事件为 `scope: 'tool'`，携带 `ToolErrorBody` 和 `toolUseId`。
- run 错误事件为 `scope: 'run'`，循环终止使用 `AGENT_TOOL_LOOP`。
- 工具错误只更新工具行，保留已有结构化 `output`，不弹全局错误 toast。
- Agent 的纠错上下文由 hook 生成，包含最近错误、稳定类别对应的具体下一步；
  不进入用户 UI。
- `tool_loop` 作为持久化 `EndedReason`，刷新后仍可恢复失败 banner。
- Host Contract 的必要顺序直接注入页面设计系统提示，确定性细节由 Host tool
  schema/result 提供；活动 Skill 不再包含平台契约或重复 `file-specs`。Host tool
  同时告知 Agent 对已有骨架先 Read 再 Write/Edit。
- 用户取消 `AskUserQuestion` 投影为 `stopped`，不计入失败 guard。
- 任务活动卡以 run outcome 判断“已完成/未完成”，成功 run 中已恢复的工具错误只保留
  在展开历史中，不污染整轮摘要。
- 画布事件只在 Host 建项或 Write/Edit 成功后从磁盘权威状态发出；失败 Write 不再产生
  幽灵页面。
- run outcome 持久化到 session `turnResults`，刷新 transcript 后仍能恢复完成/停止/失败。
- 已禁用的子 Agent transcript/UI、旧消息级回答接口和单 HTML 画布兼容态已删除。
- 首次消息加载与画布恢复已去重：初次打开、终态同步、SSE 重连有独立触发条件，
  同一次画布恢复复用一份文件清单。

## 5. 当前状态与验证

实现和测试均已完成并暂存。已通过：

- `pnpm typecheck`
- `pnpm test`：agent-core 58 passed、1 个 Minimax E2E skipped；web 6 passed；server 7 passed
- `pnpm build`
- `git diff --cached --check`
- Web 与 API HTTP 200 检查
- 目标 session 首次加载只有 1 次 `/messages`、1 次 `/files`，三页均恢复，console
  无 error/warn

原始 session `ea07ac34-adbb-4ae9-8062-b2c2840ad11c` 已在浏览器回归，成功 run 的
折叠摘要显示“已完成”，不会再附带 8 个已恢复失败。真实 Provider E2E 仍保持 skipped。

## 6. 后续阅读顺序

1. `docs/tool-error-handling-final-plan.md`：权威 STAR 方案、实际行为和验收结果。
2. `claude-agent-sdk.md`：确认 hook、`allowedTools` 与 `canUseTool` 的 SDK 语义。
3. `packages/agent-core/src/agent.ts`：hook 接入、静态策略和错误投影入口。
4. `packages/agent-core/src/tool-failure-guard.ts`：失败签名和状态机。
5. `packages/shared/src/errors.ts`、`packages/shared/src/sse.ts`：跨层错误契约。
