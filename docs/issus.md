# 全链路重构审查与执行计划（历史快照）

> 状态：历史审查与计划，已冻结；其中提议不等于实际实现，依赖选择也可能已被后续决策推翻
>
> 当前权威方案与真实验证状态：[`agent-runtime-technical-design.md`](./agent-runtime-technical-design.md)
>
> 例如本文曾提议 `better-sqlite3` + Drizzle；最终实现采用 Node 内置 `node:sqlite`，不引入 ORM。正文原样保留，用于追溯问题和决策演变。

• 当时暂存内容不建议提交。共审查 85 个文件，确认以下问题。

  阻断问题

  1. P1：工作区级搜索被 .da 全面误伤。 packages/agent-core/src/agent.ts:315 只要搜索根包含受保护目录就拒绝整个 Glob/Grep，而每次运行都会创建 .da。
     正常的工作区搜索因此不可用，packages/agent-core/test/agent-policy.test.ts:297 还把这个回归写成了预期行为。应删除/外移无消费者的 active-skill
     pointer，或排除受保护子树，不能拒绝父目录。

  2. P1：受保护资产策略是 Vercel 特例，而且可以绕过。 packages/agent-core/src/agent.ts:813 写死 Skill ID 和 CSS 路径；packages/agent-core/src/
     bash-script-policy.ts:173 的 cp 未接收 blockedReadPaths；packages/agent-core/src/agent.ts:1090 又允许沙箱不可用时回退到非沙箱执行。应由 Skill
     manifest 的 asset capability 生成统一策略，覆盖 Read/Glob/Grep/Bash/Host copy，并在保护能力无法生效时 fail closed。

  3. P1：所有追加指令现在都依赖无界、进程内队列。 packages/server/src/agent-state.ts:107、packages/server/src/routes/sessions.ts:518。API 返回已接
     纳，但服务重启会丢消息，也没有数量和字节上限。应持久化 inbox、delivery 状态及可配置背压，不能把 Map 当成可靠接纳。

  4. P1：successor 可能拿不到刚创建的 Claude session ID。 packages/server/src/routes/sessions.ts:270 忽略 result.claudeSessionId，packages/server/
     src/routes/sessions.ts:469 使用 setBusy 前读取的旧 session。快速 steer 后，successor 可能开启一个只有追加指令的新对话。应在释放 run slot 前原
     子持久化 provider session ID，并从权威更新结果启动 successor。

  5. P1：新增的“每轮结果可持久恢复”合同没有实现。 packages/server/src/routes/sessions.ts:299 和 :311 对 superseded/continued run 不写生命周期；而
     packages/server/src/session-lifecycle.ts:82 只有结束 session 时才追加 turnResults。应拆出每轮必调的 appendTurnResult()，session 终态单独处
     理。

  6. P1：首次 SSE 订阅仍会永久丢事件。 packages/web/src/app/useSessionWorkspace.ts:410 只在重连后对账。初始 HTTP 快照完成到 SSE callback 注册之间
     的消息、工具和画布事件没有 cursor/replay。至少每次 onOpen 都应合并快照；通用方案是带 event cursor 的回放协议。

  7. P1：AskUserQuestion 新协议会串题，非法输入还能让 Promise 永久挂起。 packages/server/src/routes/sessions.ts:585 只验证数组；packages/server/
     src/agent-state.ts:174 先删除状态和清 timer，再执行 answer.trim()/回调。[null] 或回调异常会使等待永不 settle。内部 UUID 也没有进入 packages/
     shared/src/sse.ts:96 和 answer 请求，旧表单可以回答新问题。必须使用 questionId 做原子 compare-and-set，并在改变状态前验证 string[]。

  8. P1：上游快照被放进了有效 Skill 目录。 .agents/skills/design-taste-frontend/SKILL.md:127 要求 React/Next/Tailwind，而运行时同名 Skill 在
     skills/design-taste-frontend/SKILL.md:58 禁止这些技术。当前仓库级 Agent 会发现前者。来源快照应移入 vendor/ 或 provenance 目录。

  重要问题

  9. P2：权限不变量依赖可选的观测回调。 packages/agent-core/src/agent.ts:1057 只有三个可选参数齐全才安装 PreToolUse。但 SDK 明确说明 allowedTools
     会绕过 canUseTool，claude-agent-sdk.md:477。访问控制 hook 必须无条件安装，失败观测才可以是可选项。

  10. P2：用自然语言正则授予 Skill 安装权限。 packages/agent-core/src/agent-definitions.ts:54、packages/agent-core/src/agent.ts:799。否定句、引用
     示例和多语言改写都可能误判。既然不需要兼容，应直接引入结构化 taskKind: design | skill_authoring，由它决定提示词和工具能力。

  11. P2：错误语义仍由多层英文正则猜测。 packages/agent-core/src/sdk-message-handler.ts:530、packages/server/src/routes/sessions.ts:252、packages/
     server/src/session-lifecycle.ts:263。成功回答中提到 “API Error” 也可能被判失败；packages/agent-core/src/agent.ts:1194 的控制流关闭还可能生成
     两次 run error。应在 SDK adapter 边界只生成一次结构化 terminal cause。

  12. P2：ToolFailureGuard 是硬编码失败配额，不是循环检测。 packages/agent-core/src/tool-failure-guard.ts:41、packages/agent-core/src/tool-
     failure-guard.ts:142。2/5/12/256 固定在类内，成功只删除单调用记录，不恢复总预算；12 个无关失败会终止仍在进展的任务。应改成连续无进展或滑动窗
     口策略，阈值进入运行配置和指标。

  13. P2：项目创建不是事务性的。 packages/agent-core/src/host-contract-scaffold.ts:247 先写骨架再复制资产。复制失败留下半成品，重试又因目录已存在
     而失败。应在 workspace 临时目录完整构建并校验，成功后原子 rename。

  14. P2：恢复被编码成伪造的中文用户消息。 packages/web/src/features/chat/sessionRecovery.ts:3。终态刷新可能把乐观用户消息替换为空 transcript，最
     终只发送无上下文 fallback；packages/web/src/features/chat/SessionStatusBanner.tsx:74 又让视觉 tone 决定是否显示恢复动作。应使用服务端 typed
     resume intent，并建立穷尽的 EndedReason -> action 策略。

  15. P2：provider 在 assistant block 前失败时，持久化错误会消失。 packages/agent-core/src/session-store/index.ts:198 找不到 assistant 就直接跳过
     结果。应根据 TurnResult 合成 terminal assistant 记录。

  16. P2：Skill 合同超出平台能力。 skills/design-taste-frontend/SKILL.md:145 强制桌面/390px、键盘、CDN failure、console/network 验证，但 Agent 没
     有浏览器验证工具；:159 声明不适用场景，却没有结构化退出路径。应提供 Host browser verifier 和 incompatible 结果。

  17. P2：Skill 内仍存在固定场景路由和平台特例。 skills/design-prompts/SKILL.md:32 将“通用 SaaS”等直接映射到固定风格；skills/vercel-design/
     SKILL.md:14 写死 Host tool、返回字段和 href。前者应输出候选并做多信号冲突消解，后者应由通用资产 metadata/runtime capability 提供。

  18. P2：自定义 Skill 文档提到资源，却没有安装资源。 docs/design-skill-authoring.md:7 要求审查专属资源，:11 却只传 skill_id + skill_md。实际
     schema 已支持 resources；按文档执行会得到引用不存在的 Skill。

  19. P3：权威文档与实现不一致。 docs/tool-error-handling-final-plan.md:164 把两个脚本职责写反，:410 和 :424 又错误宣称根搜索和资源保护已经完成；
     docs/host-followup-bugs.md:207 把仍有缺陷的恢复链路标成已修复；docs/design-agent-evaluation-system.md:44 在加入第六个 Skill 后仍写五个。

  暂存快照的 agent-core 69 passed / 1 skipped、server 9 passed、web 9 passed，typecheck、build、git diff --cached --check 都通过。但现有测试没有覆
  盖上述权限降级、持久化、身份匹配和事件时序竞态，个别测试还固化了错误行为。未修改任何文件。



  # Design Agent 全链路重构方案

  ## Summary

  - 一次性覆盖本轮 19 项审查问题，以及此前已选择的 Host、权限、SSE、路由、画布、恢复和 Skill 链路问题。
  - Claude Agent SDK 保持唯一 Agent 执行循环；Server 成为运行状态、消息、事件和画布投影的唯一权威；Web 只消费快照与可重放事件。
  - 不兼容旧 API 和旧 .data 会话，不编写迁移层；旧数据保留在磁盘但新版本不读取。
  - 重写权威文档为 docs/agent-runtime-technical-design.md，按 STAR 组织；历史报告只保留证据并链接新文档。

   分组                覆盖问题
  ━━━━━━━━━━━━━━━━━━  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   权限与 Skill        1、2、8、9、10、16、17、18
  ──────────────────  ───────────────────────────────────────────────────────────────────────────────────────
   Run、错误与恢复     3、4、5、11、12、14、15
  ──────────────────  ───────────────────────────────────────────────────────────────────────────────────────
   事件、问答与画布    6、7、13
  ──────────────────  ───────────────────────────────────────────────────────────────────────────────────────
   文档真实性          19
  ──────────────────  ───────────────────────────────────────────────────────────────────────────────────────
   既有回归            host-followup-bugs.md 中此前确认的 run identity、stop、路由、SSE、canvas、path 等问题

  ## Public Contracts

  统一替换旧 /messages、/steer、/answer 和文本恢复接口：

  type TaskSpec =
    | { kind: 'design'; prompt: string; skillId: string; designLibraryId?: string }
    | { kind: 'skill_authoring'; prompt: string }

  type TurnIntent =
    | { type: 'prompt'; task: TaskSpec }
    | { type: 'steer'; text: string }
    | { type: 'recover'; sourceTurnId: string }

  type TurnState =
    | 'queued' | 'starting' | 'running' | 'waiting_for_user'
    | 'stopping' | 'succeeded' | 'cancelled' | 'failed' | 'interrupted'

  - POST /sessions/:id/turns：提交带 requestId 的幂等 TurnIntent。
  - POST /sessions/:id/turns/:turnId/stop：停止指定 turn，不能按 session 猜当前实例。
  - POST /sessions/:id/questions/:questionId/answer：提交 {version, answers:[{itemId, values}]}；过期回答返回稳定 QUESTION_STALE。
  - GET /sessions/:id/bootstrap：在同一 SQLite 读事务中返回 session、turns、messages、parts、pending question、canvas pages 和 cursor。
  - GET /sessions/:id/events?after=<seq>：标准 SSE，使用 id: <seq>；游标过期时发 stream.reset 并要求重新 bootstrap。
  - AgentTerminalResult 使用 succeeded | cancelled | failed 判别联合，并携带结构化 cause、recoveryMode 和 SDK session ID；不再通过英文消息正则推
    断。

  - 所有事件使用 {seq, sessionId, turnId?, type, data, occurredAt}；客户端忽略错误 session 和不递增的 seq。

  ## Implementation Changes

  ### Persistence And Run Coordination

  - 引入 better-sqlite3、Drizzle 和提交式迁移，建立 sessions、turn_intents、turns、messages、parts、questions、canvas_pages、events。
  - session 状态由 active/latest turn 派生，不再同时维护 JSON status、occupancy Map、endedReason 和 transcript 补丁。
  - 接纳指令、创建用户消息/assistant 占位、排队 turn 和写事件在一个事务完成；因此启动前失败也会留在历史中。
  - 进程内只保留不可持久化的 SDK handle、question resolver 和 SSE 唤醒器；它们不再是业务状态权威。
  - Coordinator 用数据库 CAS claim 每个 session 的唯一 active turn；所有 finalizer 按 turnId + lease 更新，旧 run 不能覆盖 successor。
  - steer 持久化为 FIFO successor，并只触发一次 supersede；服务重启后未执行的队列仍可继续。
  - successor 启动前重新读取最新已提交的 Claude session ID。若首轮在获得 ID 前失败，则用已持久化的原任务和 steer 上下文启动新 SDK session。
  - SDK 中间消息、part 和工具状态边到达边落库；Claude transcript 仅供 SDK resume，不再作为 UI 消息权威。
  - 运行限制集中到经过 Zod 校验的 RuntimeConfig，包括队列数量/字节、question/stop/watchdog 超时、事件保留和 SSE heartbeat，删除散落魔法数字。

  ### SDK Adapter, Permissions And Errors

  - 精确锁定 @anthropic-ai/claude-agent-sdk@0.3.202，使用 settingSources: []、strictMcpConfig: true，避免仓库提示词和未选 Skill 被隐式加载。
  - 平台不再暴露 Bash。搜索使用自动批准的 Read/Grep/Glob；项目创建、资源复制和校验走 Host tools；现有脚本能力并入 Host 实现后删除。
  - PreToolUse 权限 hook 无条件安装，即使没有日志或 failure observer；allowedTools 永远不能绕过平台策略。
  - 权限按能力和资源根判断：workspace 与当前 Skill/设计库只读自动允许，项目页面写入允许，host-owned .design、外部路径、未选 Skill、任意进程执行
    和 Skill 安装默认拒绝。

  - skill_authoring 由显式 TaskSpec.kind 授权安装工具；删除自然语言正则和草稿文本识别。
  - SDK result 只按 subtype、terminal_reason、is_error、api_error_status 和宿主 cancel intent 分类；一个 TerminalLatch 保证每轮只产生一个终态。
  - 删除全局失败配额。新 loop detector 只识别无进展条件下重复的同一失败签名或短周期；不同工具的独立失败不会累计终止。
  - Agent 获得最近一次真实错误、规则 ID、被拒资源和允许范围；用户只看到具体工具结果或结构化 run 状态，不再出现“请调整输入或改用其他工具”一类空泛
    提示。

  - 恢复行为由 recoveryMode: resume | restart_with_context | requires_user_input | none 决定；“继续完成”提交 typed recover intent，不创建伪用户
    消息。

  ### Host, Canvas And Skills

  - 一个 session 固定一个 workspace/project。Host create_design_project 只接收名称、设备和页面计划，不再让模型提交 workspace 绝对路径。
  - .design 和页面登记由 Host 管理；增加页面使用 typed Host tool，模型只负责页面 HTML。失败 Write 不改变 canvas，取消显示 incomplete，真实失败才
    显示 error。

  - Scaffold 使用同目录 staging、完整校验、原子 rename、SQLite 事务和启动时 orphan reconciliation，覆盖文件系统失败、数据库失败与进程中断。
  - Canvas SSE 不携带整页 HTML，只发送 page identity、status、revision 和受控 content URL；刷新直接读 DB 投影，不再由浏览器扫描 workspace。
  - SKILL.md frontmatter 是唯一 Skill manifest。目录约定为 references/、assets/、project-assets/、SOURCE.txt；Host 在建项时通用复制 project-
    assets/ 并返回统一 asset metadata。

  - 自定义 Skill 安装接收完整文件 bundle，校验相对路径、数量、总大小、frontmatter 和资源引用后 staging rename；不再只安装 skill_md。
  - 删除每个 Skill 的 file-specs、.agents/skills 重复快照、.claude/skills symlink 和 workspace .da 指针。确认无引用后删除 skills/_archive 及旧
    transcript/UI/recovery 兼容代码。

  - 项目结构属于 Host，不创建独立“创建项目 Skill”。系统提示只声明必须使用 Host；工具 schema 和结果提供精确路径。
  - 选中的 Skill 始终保持选中。超出专长时使用平台基础设计约束继续完成，不自动切换 Skill；删除固定 SaaS→风格映射和 Vercel 专属 Host 协议。

  ### Web State Projection
  - 浏览器生成稳定 requestId/messageId，服务端幂等接纳；删除临时 ID、文本去重、transcript overlap 和“更丰富消息”猜测。
  - bootstrap cursor 之后的事件全部可重放，解决首次订阅窗口、断线、刷新和 A/B/A 切换竞态。
  - pending question 以 questionId + version + turnId 展示；提交中、关闭、替换、超时和 stale answer 都有确定状态。
  - Banner 文案只解释真实结果；按钮行为完全由 recoveryMode 决定，不再由错误文本或按钮语气控制。

  ## Verification

  - 自动化覆盖权限矩阵、workspace/Skill/library symlink 逃逸、Bash 不可见、mandatory hook、结构化 task kind 和完整 Skill bundle 安装。
  - SQLite 集成测试覆盖重复启动、迟到 finalizer、stop timeout、多 steer FIFO、进程重启、最新 SDK session ID、启动前失败、事务回滚和事件保留
    reset。

  - SDK replay 覆盖所有 result subtype、provider abort、宿主 stop/supersede、正文包含 “API Error/watchdog”、control stream 异常和单一终态。
  - SSE 测试覆盖 bootstrap 与订阅间写入、断线期间 message/question/canvas/finish、重复与乱序事件、过期 cursor。
  - Web 测试覆盖 A/B/A 路由、空/错误 hash、问题 stale answer、typed recovery、停止后画布、失败 Write 和无空泛错误提示。
  - 将此前 host-followup-bugs.md 的确认项转为回归用例，而不是继续依赖人工状态说明。

  六个 Skill 串行验证，难度逐步增加：

  1. design-prompts：未指定风格的简单单页。
  2. od-craft：响应式产品页和一个真实交互。
  3. vercel-design：带给定事实与计算公式的决策报告，验证通用项目资产。
  4. huashu-design：三方向、AskUserQuestion 回答和方向选择。
  5. claude-design：多页面流程，运行中 steer。
  6. design-taste-frontend：故意给出超出其偏好范围的致密操作界面，验证原 Skill fallback。

  每个 Skill 完成后检查 DB 轨迹、工具重复、权限决策、事件序列、question 生命周期和 canvas revision；发现平台问题先加回归、修复、重启并重跑当前
  Skill，再进入下一个。长 reasoning 和事实边界只记录到 docs/skill-trajectory-observations.md，不作为本轮平台阻塞项。

  最终使用本地 mcp__chrome_devtools__* 完成真实链路：发送、工具轨迹、问题回答、steer、服务重启后的 typed recovery、画布更新、页面刷新、桌面/窄屏
  截图、network 与 console 检查。证据单独写入 docs/verification/agent-runtime-browser-acceptance.md。

  ## Documentation And Decisions

  - docs/agent-runtime-technical-design.md 按 STAR：Situation 记录证据和根因；Task 固化目标与约束；Action 描述本方案和取舍；Result 只填写实际测
    试与浏览器结果。

  - docs/tool-error-handling-final-plan.md、handoff、host bug 报告和 docs/issus.md 标为历史并链接新权威文档，不保留虚假“已完成”声明。
  - 同步更新 docs/host-contract.md、docs/design-skill-authoring.md 和评估文档中的 Skill 数量、资源安装、脚本职责及验证边界。
  - 采用 SQLite/Drizzle、现有 Zod 和浏览器原生 EventSource；不引入 Vercel AI SDK、AG-UI、Effect、SDK alpha SessionStore 或 shell AST 依赖。
  - 不增加运行时浏览器 verifier；浏览器验收属于 Host 外部 QA。
