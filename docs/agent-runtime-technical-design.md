# Design Agent 运行时重构复盘（STAR）

> 文档定位：当前运行时权威技术说明 + 面试复盘材料
>
> 更新日期：2026-08-03
>
> 代码分支：`feat/host-contract-harness`
>
> 适用链路：Web 发出指令 -> Server 接纳与排队 -> Claude Agent SDK 执行 -> Host/工具落盘 -> Canvas 投影 -> 用户回答 -> 停止、失败与恢复
>
> 兼容策略：当前没有生产用户和历史数据兼容要求，因此采用破坏式重构；不读取旧 JSON SessionStore，不兼容旧 HTTP/SSE 合同，不提供旧 schema 迁移层。

## 0. 面试摘要

### 0.1 一句话成果

我把一个依赖 JSON、Provider transcript、进程内 Map、不可重放 SSE 和浏览器启发式合并的 Agent 原型，重构成了以 SQLite 为运行时唯一事实源、以 typed turn 为命令边界、以 cursor SSE 为投影通道、以能力矩阵和 `PreToolUse` 为权限边界的可恢复状态机；同时收敛了 Question、停止/恢复、Host 交付、Canvas、安全静态资源和工具错误的完整生命周期。

### 0.2 真正的难点

这不是“把数据从 JSON 换成 SQLite”，而是重新划分四类权威：

| 权威 | 负责什么 | 不负责什么 |
| --- | --- | --- |
| Server + SQLite | admission、turn 状态、消息投影、Question、Canvas metadata、事件序号、恢复策略 | 不保存 HTML 和 Provider transcript |
| Claude Agent SDK | 模型推理、工具调度、Provider conversation | 不决定平台 turn 是否成功 |
| Host | 建项、资源安装、结构校验、交付证据 | 不决定设计方法 |
| Web | 渲染 bootstrap + event projection、提交结构化命令 | 不猜测后端状态，不拼 Provider transcript |

核心挑战是：在没有分布式事务、SDK 子进程可能迟到退出、工具事件可能乱序、浏览器可能断线的情况下，仍保证身份、顺序、权限和终态不被旧回调覆盖。

### 0.3 简历版本

- 主导 Agent 平台运行时重构，将 JSON/transcript/内存状态多事实源收敛为 `node:sqlite` 事务状态机，设计 typed turn、幂等 admission、FIFO successor、cursor SSE replay 和有界恢复上下文。
- 基于 Claude Agent SDK 实际权限合同重建 capability matrix：`tools/mcpServers` 暴露能力，mandatory `PreToolUse` 承担逐调用工具与路径授权，`canUseTool` 复用策略做无交互批准；只读 discovery 无摩擦，写入、Host、MCP 和 Skill 按 task kind 隔离。
- 建立 Host completion gate、清理 fence、Question UUID 生命周期、Canvas projection 和工具错误双通道，避免模型“口头完成”、迟到 finalizer、stale answer、错误泄密及同一失败操作无限重试。

### 0.4 技术关键词

`SQLite WAL`、事务状态机、SSOT、幂等接纳、partial unique index、durable queue、cursor replay、SSE、projection、terminal latch、cleanup fence、capability-based security、lexical/realpath containment、Host Contract、bounded context、compensation、fail closed。

---

## S - Situation

### S1. 项目背景

Design Agent 是一个本地 Web Agent：用户选择 Design Skill 和设计库后发出设计指令，Claude Agent SDK 调用 Read/Write/Host/MCP 等工具生成真实项目文件，Web 同时展示对话轨迹和 Canvas。

系统经过多个版本快速迭代后，每一层都保留了一部分“事实”：

```text
用户指令
  -> Web 临时消息与本地 loading
  -> Server 内存 occupancy / steer / Question resolver
  -> JSON session metadata
  -> Claude Provider transcript
  -> live-only SSE
  -> workspace 文件扫描
  -> Web 再按文本、ID 和时间猜测如何合并
```

单条 happy path 可以工作，但刷新、断线、继续对话、等待回答、工具失败和 Canvas 快速切换会暴露系统没有共同提交边界。

### S2. 用户可感知的问题

本轮问题来自真实使用和轨迹观察：

1. 点击“继续对话”没有请求或状态变化。
2. 模型请求失败后，UI 无法可靠判断该恢复原 Provider 会话还是带上下文重启。
3. 为防止破坏性写入而设计的权限策略误伤 Read/Grep/Glob，正常查找也被拒绝。
4. 工具失败只显示“请根据错误信息调整输入或改用其他工具”，用户不知道原因，Agent 也无法据此修正。
5. bootstrap 与 SSE 订阅之间存在窗口，刷新或断线后可能缺消息、工具状态或 Canvas 事件。
6. steer 到达时旧 query 正在退出，迟到回调可能覆盖 successor，或把新指令注入已经关闭的控制流。
7. Question 只靠 session、数组位置或临时状态关联时，旧页面可能回答新问题。
8. 模型可以口头声称“已完成”，但 HTML 仍为空、最后一次修改后未重新校验，平台却显示成功。
9. Skill 中重复放置平台目录和 file-specs，系统提示又要求 Agent 搜索文件，产生冗余调用并让过期提示继续生效。
10. Canvas HTML、设计库 HTML 和相对资源的服务边界不一致，既影响预览，也存在越界读取和同源能力过大的风险。

### S3. 根因不是一个 Bug，而是五类架构问题

| 根因 | 旧实现表现 | 后果 |
| --- | --- | --- |
| 多事实源 | JSON、transcript、内存 Map、live SSE、文件扫描各自保存状态 | 无法回答“哪个状态是真的” |
| 控制面与投影混合 | Web 创建临时消息、按文本去重、猜终态 | 刷新与实时状态不一致 |
| 资源生命周期无 fence | SDK result、MCP mutation、CLI exit、Server finalizer 各自结束 | successor 可能与旧 run 并发写 |
| SDK 权限语义理解错误 | 把 `allowedTools` 当 allowlist，依赖 `canUseTool` 拦截所有调用 | 自动批准工具可能绕过预期检查 |
| 平台/Host/Skill 职责混乱 | 平台规则散在 Skill、仓库提示、脚本和代码 | 冗余搜索、规则漂移、权限扩大 |

### S4. 为什么先区分平台问题与模型问题

轨迹中还存在长时间 reasoning、重复规划、虚构业务数据、Skill 方法不匹配等问题。这些现象影响体验，但不等同于平台故障。

- 工具被错误允许或拒绝、事件丢失/乱序、错误投影失真、停止或恢复无效，归为平台问题，必须修复。
- 模型长思考、同义复述、视觉判断不稳定、Skill 工作流过重，记录到 `skill-trajectory-observations.md`，不通过运行时补丁伪装解决。
- 平台先保证模型“有正确能力、收到真实反馈、不会破坏状态”；模型质量再通过 Skill、模型参数和 eval 独立优化。

这个划分避免用 prompt 掩盖状态机缺陷，也避免为某条模型轨迹写一次性代码分支。

### S5. 约束与机会

- 当前没有生产用户，允许删除旧协议、旧数据格式和过期代码，优先得到一致模型。
- 当前部署是本地单机单 Server，而不是多实例 SaaS。
- HTML/CSS/JS/图片必须保留为真实文件，不能全部塞进数据库。
- Claude transcript 是 Provider 所有的数据，只适合 SDK resume，不包含平台完整语义。
- Node 版本要求为 `>=22.13.0`，可直接使用内置 `node:sqlite`。
- 本轮不为未来假设引入 Postgres、ORM、Kafka 或通用工作流引擎。

---

## T - Task

### T1. 目标

把“从用户发送到交付完成”的整条链路改造成可解释、可恢复、可验证的运行时，使平台能够确定回答：

- 请求是否已被幂等接纳；
- 当前 active turn 是谁，后继指令在哪里排队；
- Provider session ID 是否已经持久化；
- 用户正在回答哪个 Question；
- 浏览器应该从哪个 cursor 继续；
- 工具为什么被允许或拒绝；
- 模型声称完成时，Host 是否真的有交付证据；
- run 何时可以释放 session 并启动 successor；
- 哪些错误给 Agent 看，哪些信息可以安全给终端用户看。

### T2. 运行时不变量

1. 每个 session 最多一个 `starting | running | waiting_for_user | stopping` turn。
2. 同一 session 的 `requestId` 绑定唯一 intent；同 intent 重试幂等返回，不同 intent 冲突失败。
3. HTTP 返回 accepted 时，turn、消息身份和对应事件已经在同一事务中提交。
4. Agent 只能修改自己 turn 的 assistant message/part，不能伪造 Server-owned 事件。
5. Provider session ID 一经观察立即写入 active turn，不等待最终回调。
6. 一个 SDK query 只接受一个结构化 terminal decision。
7. terminal result 只有在 SDK iterator、MCP mutation 和 Claude CLI 资源完成清理后才能交给 Server。
8. bootstrap 快照和 cursor 来自同一读事务；Web 不从 transcript 或其他接口拼初始状态。
9. session 内 event `seq` 严格单调；过期、超前或非法 cursor 必须 reset。
10. 全局 UUID `questionId` 本身是 stale token；回答还必须匹配 session、item 集合、pending 状态和活 resolver。
11. Read/Grep/Glob 默认无人工确认，但每次调用仍检查 capability、lexical boundary、realpath 和 symlink。
12. 模型成功不等于平台成功；最新项目 mutation 后必须有 ready Host validation，Skill 创作必须完成安装。
13. 队列、请求、事件、恢复上下文、Canvas 和 watchdog 都必须有统一且可校验的预算。
14. 浏览器公开 DTO 不得包含绝对 workspace path、Provider ID、原始 tool input/output 或内部 failure detail。

### T3. 非目标

- 不兼容旧 `/messages`、`/steer`、文本恢复、旧 SSE 或旧 JSON SessionStore。
- 不把 Provider transcript 重新定义为 UI 唯一事实源。
- 不把 HTML 正文通过 SSE 或 bootstrap 传输。
- 不在当前单机阶段引入 Postgres、ORM、消息队列或分布式锁。
- 不让 Skill 定义平台目录、权限、排队、终态或 Canvas 生命周期。
- 不把模型思考过长当作本轮运行时完成标准。
- 不宣称当前 owner lock 已支持多进程或多机器协调。

### T4. 验收标准

| 层级 | 验收内容 |
| --- | --- |
| 合同 | shared Zod schema、HTTP body、公开 DTO、SSE frame 严格校验 |
| 状态机 | admission、FIFO、stop、supersede、Question、terminal、recovery、restart reconcile |
| 安全 | task capability、路径逃逸、symlink、静态 HTML sandbox、错误信息脱敏 |
| 体验 | bootstrap/replay、继续完成、Canvas、用户回答、六个 Skill 轨迹和浏览器交互 |

自动化测试通过只证明前三层已覆盖行为；没有重跑的浏览器或 Skill 验收必须单独标记。

---

## A - Action

### A1. 先还原端到端链路

```text
1. Web 构造 typed intent + requestId
2. Server 校验 HTTP schema 与资源选择
3. RuntimeStore 事务接纳 turn/message/event
4. RunCoordinator claim 当前 session 的下一 turn
5. Agent Core 构建稳定 system prompt、当前用户轮次 Skill context、MCP 与权限策略
6. Claude Agent SDK 启动 query/CLI 并流式返回 message/part/tool event
7. Server 持久化投影并唤醒 SSE
8. Host 修改项目，workspace scanner 生成 Canvas projection
9. AskUserQuestion 持久化并等待 Web 回答
10. terminal latch 决定模型结果
11. cleanup fence 等 iterator/MCP/CLI 真正结束
12. Server 提交 turn finish/recovery，并启动 durable successor
```

每个异常被归到一个阶段和一个所有者，避免在 UI 文案、Skill 或路由里打跨层补丁。

### A2. 重建分层

```text
Web
  | typed HTTP command
  | bootstrap + EventSource(after=cursor)
  v
Server routes
  | strict validation / admission
  v
RuntimeStore (node:sqlite) <------> RunCoordinator
  | durable state + projection          | one live handle per session
  |                                     v
  +------------------------------- Agent Core
                                        | Claude Agent SDK
                                        | terminal / cleanup / policy
                                        v
                              Host tools + MCP + workspace
```

依赖方向：

```text
web -> shared
server -> agent-core + shared
agent-core -> shared + Claude Agent SDK
shared -> no runtime package
```

`agent-core` 不知道 Express 和 SQLite；Server 通过 `AgentHost.emit()`、`waitForUserAnswers()` 和结构化完成回调接住 SDK 生命周期。

### A3. SQLite 成为运行时 SSOT

#### A3.1 为什么 SQLite 有必要

一次 prompt admission 至少要原子完成：

1. 检查 `requestId` 是否重复；
2. 检查 intent 体积与 session 队列容量；
3. 分配 `admission_seq`；
4. 创建 turn；
5. 创建 user message 和 Server-owned assistant identity；
6. 更新 session 时间和选择；
7. 分配单调 event `seq`；
8. 写入可重放事件。

多 JSON 文件无法原子提交这组状态；单 JSON 文件会在每个 token/event 到达时重写整份历史。进程内 Map 无法跨重启，Provider transcript 也没有平台 queue、Question、Canvas、stop reason 和 recovery mode。

SQLite 提供本地事务、唯一约束、外键、有序查询和 WAL，不需要额外服务。它不是“为了存数据而加数据库”，而是给 admission 和 projection 一个共同提交边界。

#### A3.2 当前 schema

当前 `PRAGMA user_version = 5`，共十张表：

| 表 | 职责 | 核心约束 |
| --- | --- | --- |
| `sessions` | 标题、workspace、Skill/设计库选择、last event seq | session 主键 |
| `turns` | intent、admission seq、状态、Provider ID、终态和 recovery | `(session_id, request_id)` 唯一；partial unique active index |
| `messages` | Web 消费的 user/assistant projection | 绑定 session + turn，级联删除 |
| `message_part_chunks` | 高频 text/reasoning delta | append-only chunk，终态 compact |
| `tool_errors` | 每个 tool use 的最佳公开错误投影 | `(turn_id, tool_use_id)` 主键 |
| `questions` | items、状态、answers、过期和关闭时间 | 每 turn 最多一个 pending |
| `canvas_sections` | Section 空间边界与标题 | `(session_id, section_id)` 唯一 |
| `generation_batches` | planning、Canvas intent、targets、依赖和终态 | 每 design turn 一个 batch |
| `canvas_frames` | Frame identity、lineage、坐标、状态与 snapshot URL | `(session_id, frame_id)` 唯一 |
| `events` | replayable event 与 session-local seq | `(session_id, seq)` 主键 |

高频 delta 不再每个 token 重写完整 message。运行中只向 `message_part_chunks` 追加；part upsert 或 turn 终态再物化并 compact。这保留 crash 后可恢复的流式文本，又控制 write amplification。

`tool_errors` 解决另一个顺序问题：SDK 的 tool part 和独立 error event 到达次序不固定。Server 为同一 tool use 保留更具体的稳定错误，通用 `TOOL_EXECUTION_FAILED` 不能覆盖已确认的路径、权限、参数或超时原因。

#### A3.3 SQLite 参数与代价

- `journal_mode = WAL`：读写并发更友好，崩溃恢复简单；
- `foreign_keys = ON`：约束 turn/message/question/event 生命周期；
- `busy_timeout`：由 RuntimeConfig 提供；
- `synchronous = NORMAL`：换取本地交互性能，接受极端断电下最近提交的耐久性取舍；
- `BEGIN IMMEDIATE`：事务开始时取得写锁，尽早暴露竞争。

`node:sqlite` 是同步 API，会阻塞 Node event loop。当前单机低并发、schema 小且事务短，这个代价可接受；若出现多用户、高频事件或可测量的 event-loop stall，应把数据库边界迁移到 worker/独立进程或外部数据库，而不是先加 ORM。

#### A3.4 为什么不选其他方案

| 方案 | 未采用原因 |
| --- | --- |
| 进程内 Map | 进程退出即丢失，无法提供 accepted durability |
| 多个 JSON 文件 | admission 无跨文件原子性，崩溃会产生半提交 |
| 单个 JSON 文件 | 高频 part/event 导致全量读改写，锁粒度和查询能力差 |
| Claude transcript | Provider-owned，缺少 queue/question/canvas/recovery 语义 |
| Postgres | 当前没有多实例、远程共享或运维基础，引入成本大于收益 |
| ORM | schema 和查询可控、无多数据库目标；抽象层不能解决状态机设计 |

### A4. 单进程 owner lock 与 schema 策略

SQLite 文件本身不等于“只有一个 Server”。Server 启动时使用 `O_CREAT | O_EXCL` 创建 owner lock，记录随机 token、PID、hostname 和时间：

- 同 hostname 且 PID 存活：拒绝第二个 owner；
- 能证明旧 PID 不存在：按 inode + token 再确认后清理 stale lock；
- 远端 hostname、进程状态未知、lock 非普通文件或内容损坏：fail closed；
- release 时再次核对 token 和 inode，避免删除别人的新 lock。

它只防止本机同一 data root 被两个 Server 同时占用，不是 lease，也没有 fencing token。多实例演进必须使用外部数据库、租约、心跳和每次写入校验的 fencing token。

当前明确不兼容，因此 runtime 只接受全新数据库或完全匹配的 schema v5；其他非零 `user_version` 都拒绝启动。

### A5. typed intent、幂等接纳和 durable successor

```ts
type TurnIntent =
  | { type: 'prompt'; task: DesignTask | SkillAuthoringTask }
  | { type: 'steer'; text: string }
  | { type: 'recover'; sourceTurnId: string }
```

`POST /sessions/:id/turns` 在一个事务里做 strict schema、资源存在性、幂等、上下文和背压校验。`requestId` 相同且 intent 相同返回原 turn；相同 ID 对应不同 intent 返回冲突。

```text
queued
  -> starting -> running <-> waiting_for_user
                         -> stopping
  -> succeeded | cancelled | failed | interrupted
```

`turns_one_active_per_session` partial unique index 提供数据库级最后防线。Coordinator 只 claim FIFO 下一条 queued turn，进程内 Map 仅保存不可序列化的 SDK handle/finalizer 身份。

运行中收到 steer 时不向即将关闭的 query 注入文本：

```text
active turn A
  -> 事务接纳 durable steer B
  -> 标记 A superseded
  -> interrupt/terminate A 并等待清理
  -> A 进入 interrupted
  -> claim B，按 Provider ID resume 或用持久上下文重启
```

这比“向当前 query 追加消息”多一个 turn，但得到清晰审计、幂等、重启恢复和资源隔离。所有 finalizer 和 release 都校验 `sessionId + turnId`，旧回调不能终结或释放 successor。

### A6. Bootstrap + cursor SSE 取代浏览器猜测

`GET /sessions/:id/bootstrap` 在同一事务返回：

```text
session + turns + messages + pendingQuestion
+ canvasFrames + canvasSections + canvasGenerations + cursor
```

Web 应用快照后只订阅：

```text
GET /sessions/:id/events?after=<cursor>
```

每个业务 frame 都有稳定的：

```text
seq + sessionId + turnId? + type + data + occurredAt
```

关键行为：

- `seq` 在 session 内严格递增；
- EventHub 只负责“有新数据”的内存唤醒，事件正文和重放来自 SQLite；
- 订阅时先注册 listener 再 drain 数据库，避免查询与监听之间的窗口；
- 断线后 EventSource 从最后 cursor 重连；
- cursor 已被 retention 淘汰、超前或非法时，Server 发 `stream.reset` 并关闭流，Web 重新 bootstrap；
- heartbeat 是 SSE comment，不污染业务 event union；
- Web 对 frame 做 Zod 校验和 session identity 校验。

这不是 exactly-once 网络传输。它提供可重放的有序事件，Web reducer 通过稳定 message/part/frame/section/generation ID 幂等 upsert，从而容忍重连时重复投递。

当前 bootstrap 仍一次物化该 session 的全部 turns、messages 和 chunks。它解决了一致性，但尚未解决无限长历史的分页与总字节上限，这是明确遗留风险。

### A7. Question 生命周期不再依赖数组位置

Question 使用全局 UUID `questionId` 和每个选项项的 UUID `itemId`。没有额外 version 字段：

1. SDK `AskUserQuestion` 进入 `canUseTool` 的交互分支；
2. Server 创建 Question，持久化 items/expiry，把 turn 置为 `waiting_for_user`；
3. Web 展示 identified Question，提交 `answers: [{itemId, values}]`；
4. Server 先验证 session、pending 状态、item 完整性、重复、单选数量和字符串边界；
5. 只有内存 resolver 仍属于该 `questionId` 时才把答案送回 SDK；
6. answer/cancel/timeout/supersede/stop/shutdown 都写关闭状态并释放或拒绝 resolver。

为什么 UUID 足够充当 stale token：每次 Question 都生成新 ID，旧表单天然只能命中旧记录；再结合 pending CAS 和活 resolver，旧回答不能落到新问题。单独的 version 只会增加两套身份和前后端同步成本。

Server 重启后 resolver 不可能恢复，因此启动 reconcile 会把遗留 active turn 变成 interrupted。数据库里仍 pending 但没有 resolver 的回答不会假装已送达模型。

### A8. Provider identity、结构化终态和恢复

#### A8.1 Provider ID 即时持久化

Provider session ID 在 SDK 首次暴露时通过 `onProviderSessionId` 立即写入当前 active turn。不能等 `onDone`，因为进程可能在二者之间退出，而 Provider ID 决定下一轮能否 resume。

只有匹配当前 `sessionId + turnId` 且 turn 未终态时允许更新，迟到旧 run ID 被忽略。

#### A8.2 单一 terminal decision

Agent Core 使用 terminal latch，first terminal wins：

```text
succeeded(summary?)
failed({ kind, message, detail? })
interrupted(reason)
```

SDK 文本、result subtype、tool loop、watchdog、Question timeout 和 control stream 都映射为结构化 failure kind。Server 再统一决定 public turn state、result reason 和 recovery mode，避免 Agent Core、路由和 UI 各猜一次。

#### A8.3 清理 fence

Provider result 不是资源可释放终态。真正顺序是：

```text
terminal decision
  -> 停止接受新的 mutating MCP
  -> 等待 SDK iterator 结束
  -> 等待 MCP mutation drain
  -> 等待 Claude CLI 子进程 exit
  -> 超过 grace timeout 时强制 abort/SIGKILL
  -> 全部清理成功后才 deliver onDone
  -> Server finish turn + release + pump successor
```

如果 graceful cleanup 超时，进入 force cleanup；如果一次 force cleanup 仍失败，首次 `onDone` 会被 fence，terminal result 保留在当前 owner 上，后续显式强制清理重试只有在重新证明资源退出后才允许投递。若重试仍失败，session 不释放。这是安全优先的 fail-closed 取舍：宁可需要运维介入，也不允许旧 CLI/MCP 与 successor 并发修改同一 workspace。

同样，终态持久化回调属于 cleanup fence 之后的独立边界。一次 SQLite 写入异常不会合成新的结果；平台保留原 terminal result，允许同一 owner 重试提交，避免把“持久化失败”误报成模型成功或失败。

持久化失败时不会释放运行槽，也不会启动排队 successor；同一 `sessionId + turnId` 的后续 terminal callback，或接纳后继指令触发的下一次 `pump`，取得 retry lease 后重新提交，成功后才释放并继续 FIFO。这条路径同时覆盖正常终态和同步启动失败，避免 finalizing slot 因一次暂时性数据库异常永久卡死。它不是无限定时重试：若没有后续 callback/命令，保留 owner 等待显式 stop 或进程重启 reconcile，以避免后台无限写库。

因此不能宣称“所有异常都会自动释放”。当前保证的是：未证明旧 owner 结束时，不启动新的 mutating turn。

#### A8.4 恢复策略

| recovery mode | 条件 | 行为 |
| --- | --- | --- |
| `resume` | failed/interrupted 且已有 Provider ID | 用最小内部指令恢复原 Provider conversation |
| `restart_with_context` | 没有可 resume 的 Provider ID | 从持久任务链重建有界上下文 |
| `requires_user_input` | tool loop、budget、Question timeout 等自动重试不安全 | 要求用户改变条件，不显示伪“继续” |
| `none` | success 或 user stop | 不提供恢复 |

restart context 不加载整段历史。Server 查询有限最近 turns 和相关已回答 Question，构建时优先保留：

1. 原始 prompt；
2. 最新 steer；
3. 相关用户回答；
4. 其他较早 steer；
5. 公开失败摘要。

再按 UTF-8 字节预算裁剪，并添加显式 truncation marker。恢复不是伪造一条用户消息，因此 Web 历史和审计语义保持真实。

### A9. Host completion gate 防止“口头完成”

模型返回 success 前，平台需要 Host-owned evidence：

- design task：最新 workspace/project mutation 之后，每个已知项目都必须重新通过 Host Contract validation，且所有登记页面 ready；
- skill_authoring task：`install_design_skill` 必须成功。

任何后续 Write/Edit 都会使该项目的旧 validation 失效。SDK 即使声称成功，缺少最新证据也会被转换为 `completion_incomplete`，由 Server 按可恢复失败处理。

这个 gate 放在 Host/Agent Core，而不是 UI 或 prompt：

- prompt 只能提醒，不能证明；
- UI 看不到真实文件和 mutation 时序；
- Host 知道项目身份、修改和验证结果，能给确定性证据。

### A10. 基于 SDK 合同重建权限模型

#### A10.1 先纠正 `allowedTools` 的语义

根目录 `claude-agent-sdk.md` 给出的关键合同：

| 文档位置 | SDK 事实 | 架构结论 |
| --- | --- | --- |
| 477 | `allowedTools` 表示无需提示即可自动批准，不会把 Claude 限制为这些工具 | 它是 UX 配置，不是安全 allowlist |
| 479、892 | 自动批准调用不会进入 `canUseTool`；要限制每次调用应使用 `PreToolUse` | mandatory hook 才是逐调用边界 |
| 521 | `settingSources: []` 禁用用户、项目和本地设置源 | 不让仓库旧提示隐式污染 run |
| 522 | `skills` 可限制会话可用 Skill | 本系统不使用 Skill discovery；Host 直接提供 selected Skill 正文 |
| 525 | `strictMcpConfig` 忽略项目/用户/plugin 的隐式 MCP | MCP 由 task kind 显式构造 |
| 526 | preset 支持 `append` 和 `excludeDynamicSections` | 平台规则保持稳定；每会话动态信息进入用户轮次以复用 prompt cache 前缀 |

因此权限设计分成三个职责，而不是两套 allow 规则：

- `tools` / `mcpServers`：按 task kind 暴露能力；
- mandatory `PreToolUse`：对每次实际调用做 tool/capability/path 校验；
- `canUseTool`：复用同一纯策略，对合法调用直接返回 allow，并承接 AskUserQuestion。

运行时不再显式设置 `allowedTools`。Read/Grep/Glob 仍无人工确认，但不会绕开统一策略；
这也消除了 `CLAUDE_SDK_CAN_USE_TOOL_SHADOWED` 轨迹警告。

#### A10.2 task capability matrix

| 能力 | design | skill_authoring |
| --- | --- | --- |
| Read/Grep/Glob | 有，自动批准但逐调用检查 | 有，自动批准但逐调用检查 |
| 当前 selected Skill | 有 | 无 |
| Write/Edit | 仅当前 session workspace | 无 |
| AskUserQuestion | 有 | 有 |
| TaskCreate/Update/Get/List | 有 | 无 |
| Host 建项/校验 | 有 | 无 |
| Host 安装 Skill | 无 | 有 |
| 生图 MCP | 有 | 无 |
| Bash/任意进程执行 | 无 | 无 |

用户自然语言不会扩大 capability。比如用户说“执行脚本”并不会让 Bash 出现在 design task 的工具集合。

#### A10.3 为什么查找应该无摩擦

Read/Grep/Glob 没有修改副作用，正常设计任务必须能发现 workspace、当前 Skill 引用和用户选中的设计库。它们不需要人工确认，但也不是“任意读取磁盘”：

- 只允许明确的 read roots；
- 先做 lexical containment，防 `..`、绝对路径和相似前缀碰撞；
- 对现存目标和父级做 realpath containment；
- 拒绝或跳过 symlink；
- Glob 额外验证 pattern 的固定根；
- Host 私有 project assets、未选 Skill、产品源码和项目级提示不进入 read roots。

Write/Edit 只允许 session workspace，Edit 要求现存普通文件；SDK sandbox 再限制 write root，并设置 `failIfUnavailable: true`、`allowUnsandboxedCommands: false`。sandbox 是纵深防御，不替代平台策略。

### A11. System Prompt、Host 和 Skill 职责归位

| 层 | 应包含 | 不应包含 |
| --- | --- | --- |
| stable runtime system prompt | 事实边界、read-before-write、建项与交付条件 | 当前 workspace/Skill/设计库、过期仓库路径、要求搜索平台文档 |
| latest user-turn task context | selected Skill 正文、设计库和其授权资源根 | 权限、安全边界和 Host lifecycle |
| Host tool | schema、确定性路径、原子建项、project asset 安装、结构验证 | 视觉风格和创作方法 |
| Design Skill | 适用场景、设计判断、工作流、review 标准、专属 reference/asset | 平台目录、权限、终态、队列和 Canvas 协议 |

项目创建没有单独做成 Skill。它是所有 design task 都必须遵守的平台生命周期，不应该依赖模型再次判断“是否调用某个 Skill”。Host tool 用 schema 和代码保证目录、page ID、staging、assets 与返回路径。

每次 run 只创建当前 selected Skill 的不可变 read-only context snapshot：

- 以允许暴露的内容生成指纹目录；
- 只包含 `SKILL.md`、references 和可读 assets；
- 排除 `script`、`project-assets`、隐藏 metadata 和 `SOURCE.txt`；
- 使用 staging + rename 原子发布；
- 作为 `additionalDirectories` 和权限 read root，不生成 plugin manifest；
- 不依赖 Skill 工具、SDK plugin、仓库级 `.claude/skills` symlink、`.da` 指针或全量 Skill discovery。

Design task 使用固定的 Claude Code preset append，并设置 `excludeDynamicSections: true`。Host 从上述
snapshot 读取 `SKILL.md`，将 selected Skill、设计库和资源根放进最新用户轮次的
`<platform_task_context>`；该上下文明确覆盖更早选择，但不能覆盖 system 层权限和 Host Contract。
RunCoordinator 记录当前 Provider 已应用上下文的 SHA-256，未变化时不重复附加；Skill、设计库或
Skill 内容变化时才附加新上下文。这个 identity 是进程内去重，不是 durable 业务状态，Server 重启后
首次 resume 会保守补发一次。

Provider conversation 只在 task kind 的职责边界切换时重建。`design` 内切换 Skill 或设计库继续
使用同一个 Provider ID，保留 workspace、历史和用户回答；`design ↔ skill_authoring` 因工具、权限、
完成条件和 system policy 变化而启动新 Provider session。没有持久化 SDK prompt cache telemetry，
因此这里证明的是缓存友好的输入结构和 Provider ID 复用，不能宣称实测 cache hit 率。

`project-assets` 由 Host 从原始 Skill 包读取并在建项时复制，Agent 不需要读取其安装路径。旧 archive、重复 file-specs、同步脚本、旧 transcript/session-store 和无效提示被删除，减少第二权威和隐式发现路径。

### A12. Host Contract、Canvas Frame 与静态资源边界

#### A12.1 intent 接受后原子建项或物化

Agent 不再调用 `create_design_project`。Agent 先声明 `CanvasGenerationIntent`；平台接受后为每个 output 创建隔离 target：

```text
workspace/draft-{generation-key}-{index}/
  draft-{generation-key}-{index}.design
  assets/
  pages/{slug}.html
```

Blank output 由 Host 在同一 workspace 建 staging，写入最小 `.design`、空 `<main>` 和声明式 project assets，再 rename。basedOn output 从 Artifact Store 的固定 snapshot 复制所选页面和非页面依赖，重写 target `.design` 后原子 rename。两条路径都不修改 source。

Agent 只能使用 manifest 返回的精确 target path，首次 Write/Edit 前先 Read。intent 接受前没有 workspace 写根；交付前调用 Host validator。

#### A12.2 一份共享 Host Contract

`.design` 最小合同：

- `config.deviceType`；
- `config.projectName`；
- page node 的 `id/type/devMetadata.htmlSrc`。

page ID 由共享 `pageIdFromSlug()` 生成，例如 `page-index`，只用于 Host document 与内部 scanner。公开 Canvas identity 是平台分配的 Frame UUID，与 page slug、project path 和业务 `logicalPageId` 分离。

validator 和 workspace scanner 共享 basename/page ID/path/HTML ready 规则，避免“校验通过但 Canvas 不发现”。

#### A12.3 Canvas Frame 只存 metadata，不传 HTML

workspace scanner 只为本轮已分配 target 提供生成证据，并发内部事件：

```text
canvas.page_generated(pageId, path, revision, ...)
```

Server 将命中 manifest target 的内部事件映射为 `canvas.frame.upsert`，持久化 Frame metadata，并生成绑定 `frameId + snapshotRevision` 的 content URL。未分配 discovery 不创建 Frame。bootstrap/SSE 不包含 HTML 正文；Web 按需从 Artifact Store snapshot 读取。

`generating` Frame 只在 accepted intent 中由平台创建；Scanner 不能凭 workspace 文件增删 Canvas 对象。终态 finalizer 将剩余 target 确定为 done、error 或 incomplete，启动恢复以 SQLite Frame/Generation projection 为准，不再扫描文件系统猜测用户对象。

#### A12.4 不可信 HTML 隔离

workspace HTML 和设计库 HTML 都按不可信主动内容处理：

- URL 必须属于已注册 session 或设计库；
- lexical + realpath containment；
- 路径链拒绝 symlink；
- 只服务普通文件；
- `X-Content-Type-Options: nosniff`；
- HTML response 使用 CSP `sandbox allow-scripts allow-forms allow-popups`，不授予 `allow-same-origin`、top navigation 或 popup escape；
- Web iframe 同样不授予 `allow-same-origin`；
- workspace 文件路由保留受控 MIME 和 `nosniff`，设计库注册资源路由额外使用 `sendFile` 的 cache、Last-Modified/ETag 语义。

response-level CSP 也约束用户把 URL 单独打开的情况，iframe sandbox 不是唯一防线。

### A13. 工具错误采用双通道，而不是一句万能提示

同一个失败有两个消费者，需求不同：

| 消费者 | 需要什么 | 不应收到什么 |
| --- | --- | --- |
| Agent | SDK/Host 返回的具体诊断、失败 operation、最近错误、可执行修正方向 | 空泛“换个工具” |
| 终端用户 | 稳定原因分类、发生了什么、可采取动作 | 绝对路径、密钥、Provider detail、raw input/output |

Server 把原始诊断分类为：

- `TOOL_PATH_DENIED`；
- `TOOL_PERMISSION_DENIED`；
- `TOOL_RESOURCE_NOT_FOUND`；
- `TOOL_RESOURCE_EXISTS`；
- `TOOL_INVALID_INPUT`；
- `TOOL_TIMEOUT`；
- `TOOL_UNAVAILABLE`；
- `TOOL_AUTHENTICATION_FAILED`；
- `TOOL_CONFIGURATION_REQUIRED`；
- `TOOL_EXECUTION_FAILED`；
- `TOOL_RETRY_BLOCKED`。

分类只用 raw message 作为输入，公开结果重新从稳定 code 生成文案，不复制原文。这样 UI 能说明真实类别，又不会泄露 `/Users/...`、token 或 Provider 细节。

公开 tool input 先按 schema 白名单投影：`file_path/path/output_path` 走 workspace containment 和
`/workspace/...` 映射；普通 prose 不猜测任意 POSIX token，只替换 configured workspace root、
`file://`、Windows drive 和 UNC。因此 `/api/health`、`/tmp`、指标分隔符和中文斜杠短语不会被
误删；来自结构化 path 字段的工作区外绝对路径不会进入浏览器 DTO。

Agent 侧 ToolFailureGuard 不做 query-wide 总失败计数，而按“工具 + 语义目标”生成 operation key：

- 同一资源/操作失败达到阈值后注入 `runtime-correction`，包含最近具体错误和针对 path_not_found/path_denied/invalid_input/MCP 等原因的下一步；
- 只阻止相同失败调用，不因为其他工具失败而惩罚当前操作；
- 某个 operation 成功后清除它的失败记录；
- 到 stop 阈值时产生结构化 `tool_loop`，不让模型用路径变体无限重试；
- 最大跟踪 operation 数有界。

这同时回应了“用户提示无意义”和“回填 Agent 也无意义”：用户看到稳定的原因分类和真实状态；只有安全且明确的类别才给出动作建议，未知失败不会要求用户自行猜测或改写输入。Agent 保留具体诊断，并在重复失败时收到与当前 operation 绑定的修正上下文。

### A14. 配置集中化与硬编码治理

`RuntimeConfig` 统一管理：

- HTTP body、session 数量；
- Question/interrupt/SSE heartbeat；
- event replay/retention；
- SQLite busy timeout；
- queue count、单 intent 和 session queue bytes；
- Agent event budget；
- restart context turns/bytes；
- workspace traversal/file count；
- Agent execution config。

`AgentExecutionConfig` 统一管理：

- max turns 和 API timeout；
- Canvas scan interval、单 HTML/总 HTML bytes；
- watchdog timeout/poll interval；
- graceful cleanup/force termination timeout；
- ToolFailureGuard mode、guide/deny/stop threshold、tracked operations。

配置通过 Zod 做正整数、端口上限及跨字段约束，例如：

- 单 intent 不能大于 HTTP body limit 和 session queue budget；
- restart budget 必须至少容纳原 prompt、最新 direction 和 envelope；
- watchdog poll 不能大于 watchdog timeout；
- Canvas total budget 不能小于单页 budget；
- failure guard 必须满足 `guideAt <= denyAt < stopAt`。

默认值集中在配置模块，业务路由和状态机不散落同义魔法数字；部署可用环境变量覆盖。

### A15. 文件系统与数据库的补偿

SQLite 无法与文件系统做原子事务，因此不伪装成“完全原子”：

- create session：先建 workspace；DB insert 失败则删除新目录；
- delete session：先 rename 为 tombstone；DB 删除失败则 rename 回去；提交后再清 tombstone；
- create project / install Skill / Skill context snapshot：同文件系统内 staging + rename；
- Canvas checkpoint 发布：先写不可见 publication manifest，再提交 SQLite turn，最后提升为
  published marker；启动时按 durable turn state 提交或丢弃 manifest；
- Canvas basedOn：从 immutable snapshot staging 到新 target，source 不参与交换；
- Canvas publication：启动时按 durable turn state 提交或丢弃遗留 manifest；
- active turn：启动时 reconcile 为 interrupted，并依据 Provider ID 设置恢复方式。

session 删除等路径仍采用 tombstone + 补偿；Canvas snapshot publication 使用 journal、
pending 可达性保护与启动恢复，不再提供破坏性 project restore。尚未提供的是断电级目录 `fsync` 和多实例 fencing；这些需要
外部 lease/对象存储协议，而不是继续扩展单机进程锁。

---

## R - Result

### R1. 架构结果

| 维度 | 重构前 | 重构后 |
| --- | --- | --- |
| 状态权威 | JSON + transcript + Map + Web 猜测 | SQLite runtime projection |
| 用户命令 | 多端点/文本语义 | typed prompt/steer/recover |
| 并发 | 内存 busy 判断 | DB active index + Coordinator identity |
| 继续对话 | 聚焦输入框或伪提示 | 创建可审计 recover turn |
| 实时事件 | live-only SSE | bootstrap cursor + replayable SSE |
| Question | session/位置/临时状态 | question UUID + item UUID + pending CAS + resolver |
| 权限 | `allowedTools`/`canUseTool` 混用 | capability matrix + mandatory `PreToolUse` |
| 搜索体验 | 保护范围过大，正常查找被拒 | read roots 内无确认 discovery |
| Skill | 全量发现、重复平台规则 | 最新用户轮次 selected Skill context + 不可变只读 snapshot |
| 项目创建 | Skill/脚本/提示共同约定 | Host lifecycle capability |
| 完成判断 | 模型 result 即成功 | terminal latch + cleanup fence + Host gate |
| Canvas | Page current-version + restore | immutable Frame/Section/Generation projection + snapshot contentUrl |
| 工具错误 | 通用提示或 raw 泄漏 | Agent 诊断通道 + 用户稳定投影 |
| 配置 | 多处常量 | Zod Runtime/Execution config |

### R2. 已通过代码和自动化验证的行为

以下结论有实现和回归测试支撑：

- SQLite schema v5、十表模型、WAL/foreign key、active partial index、幂等 admission、FIFO queue 和 event retention；
- bootstrap/replay/reset、Server/Agent event ownership、part chunk append/compact；
- Provider ID 即时持久化、迟到 finalizer 隔离、shutdown 不启动 successor；
- identified stop/recover/Question、stale answer、timeout/supersede resolver 关闭；
- bounded restart context 保留原 prompt、最新 direction 和相关用户回答；
- operation-scoped ToolFailureGuard，成功清除单 operation；
- task capability matrix、mandatory `PreToolUse`、read/write path 与 symlink 边界；
- 单 selected Skill immutable context snapshot，排除脚本、Host project assets 和 metadata；
- design 内切换 Skill/设计库复用 Provider，task kind 切换才新建 Provider；动态上下文 SHA 去重；
- Host intent/scaffold/materialization/validator/scanner、completion gate 和 target-only capability writes；
- SDK stream typed identity、重连 pending tool 去重、superseded alias 撤销、stale result 与 generation/frame ownership 隔离；
- 工具错误分类、typed path/prose 分层脱敏、普通斜杠保真、具体错误优先与前端展示；
- workspace/design-library 静态资源注册、containment 和 HTML sandbox；
- Canvas 全屏 dialog 初始焦点、body 级背景 inert、正反 Tab loop、trigger/fallback 焦点恢复；
- strict public runtime schema 不表示绝对路径、Provider ID、raw failure detail。

### R3. 最终自动化结果

本表记录本次所有并行修改收口后重新执行的真实命令结果，不沿用旧测试数字：

| 命令 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过；shared、agent-core、web、server 全部通过 |
| `pnpm test` | 通过；Agent Core 116、Server 194、Web 34，共 344 passed；真实计费图片 E2E skipped |
| `pnpm build` | 通过；shared、agent-core、web、server 全部构建成功；Web 正确产出 Inter 字体资产 |
| `git diff --check` | 通过 |

`pnpm build` 只保留 Web 主 bundle 约 598 kB、超过 500 kB 提示线的非阻断警告；没有为了消除提示而提高阈值或写死 manualChunks。应先做 bundle attribution 和浏览器性能基线，再决定 modal/route lazy loading。测试中默认关闭的真实计费图片 E2E 只有同时设置 `MINIMAX_LIVE=1` 和 `MINIMAX_API_KEY` 才执行。

### R4. 轨迹与浏览器证据的边界

旧 Page/version/restore 架构下的 Chrome 轨迹仍保存在专门观察文档中，但不能作为当前 Frame 架构的验收结论。当前自动化已经覆盖 intent、scope confirmation、target materialization、source immutability、retry、dependency block、snapshot route 和 Web reducer；Frame/Section Canvas 的真实浏览器验收结果必须在新服务启动后重新记录，不能沿用旧 session ID、旧 DOM 或 historical-version UI 的证据。

面试时应把三类指标分开：运行时/权限正确、Provider 正常终止、产物视觉与交互合格。任何一类不能由另外两类代替。

### R5. 已知风险

| 风险 | 当前影响 | 演进方向 |
| --- | --- | --- |
| bootstrap 历史未分页 | 长 session 增加物化时间和响应体 | turn/message cursor、总字节上限、归档 |
| `node:sqlite` 同步阻塞 | 高事件吞吐可能阻塞 HTTP/SSE | benchmark 后迁 worker 或外部 DB |
| owner lock 非 lease | 不支持多实例与网络分区 | 外部 DB + lease + fencing token |
| FS/DB 无跨资源 ACID | Canvas 使用 publication journal；其它运维路径仍可能留 tombstone | startup GC、目录 fsync；多实例使用外部 lease/fencing |
| MCP handler 忽略 abort 或 force cleanup 失败会占住 run | 强制清理有超时，不会无限 await；为避免并发写，run 仍保持占用 | supervisor、进程隔离、kill escalation、告警 |
| 终态持久化持续失败会占住 run | 不自动合成结果、不启动 successor；需后续 pump/stop 或重启 reconcile | 持久化重试指标、退避与运维告警 |
| Skill context snapshot/tombstone 无系统 GC | 长期可能累积磁盘占用 | fingerprint reference tracking + retention |
| event retention 有界 | 久未连接客户端必须 full bootstrap | 可配置归档或 durable consumer cursor |
| 尚无性能基准 | 不能量化吞吐/延迟提升 | admission、delta、bootstrap、replay benchmark |
| 浏览器验收仍是人工 DevTools 流程 | 不能在 CI 自动发现交互/Console 回归 | 固定任务集 + 轨迹断言 + Playwright |

### R6. 这次结果如何衡量

当前无线上用户，因此没有虚构“故障率下降 xx%”或“性能提升 xx%”。本轮使用可审计的工程指标：

- 原来无法表达的状态现在有 schema、状态机和唯一约束；
- 原来会丢失的 accepted command 和 event 现在有事务与 replay；
- 原来靠文本猜的恢复/错误/权限现在有判别联合和稳定 code；
- 原来只能靠人工复现的竞态现在有迟到 finalizer、restart reconcile、stale Question、cursor reset 和 symlink 回归；
- 未验证的体验项被明确列出，而不是用单元测试替代端到端证据。

---

## 关键技术取舍

### 1. 一致性优先于“少一个 turn”

steer 创建 durable successor 会多一次状态转换，但比向正在关闭的 query 注入文本更容易证明正确，也能跨重启恢复。

### 2. 安全优先于自动释放

force cleanup 失败时保持 session occupied 会牺牲可用性，但避免两个 Claude CLI/MCP 同时改同一 workspace。当前本地工具的破坏成本高于一次人工恢复成本。

### 3. 平台确定性与模型自由度分离

目录、身份、权限、建项和完成证据放在 Server/Host；设计方法放在 Skill。平台不依赖模型“记得遵守”，Skill 也不承担无法验证的系统合同。

### 4. 公开错误稳定性优先于原始细节

用户不需要 Provider stack 和绝对路径；Agent 需要。双通道比“全脱敏”或“全透传”更符合两个消费者的需求。

### 5. 当前简单性优先于过早分布式

SQLite、单进程 owner 和 EventHub 足以覆盖本地部署。文档明确多实例边界，避免把单机方案包装成分布式正确。

---

## 面试表达

### 30 秒版本

> 我处理过一次 Agent 平台运行时重构。旧系统同时依赖 JSON、Claude transcript、内存状态和 live SSE，导致刷新丢事件、继续无效、权限误伤查找、旧回调覆盖新任务。我的核心方案是用 `node:sqlite` 建立事务状态机，把用户行为建模为幂等 typed turn，用 bootstrap cursor + 可重放 SSE 做前端投影，再通过 mandatory `PreToolUse`、Host completion gate 和 cleanup fence 分别解决权限、假完成和资源迟到问题。最后把工具错误拆成 Agent 诊断和用户稳定投影，并明确保留 bootstrap 分页、多实例 lease 和 FS/DB journal 等演进项。

### 2 分钟版本

> 背景是一个本地 Design Agent，模型会调用工具生成 HTML，Web 展示消息和 Canvas。随着版本迭代，状态分散在 JSON、Provider transcript、进程内 Map、不可重放 SSE 和浏览器临时消息里。用户实际遇到了点击继续无反应、搜索被权限拒绝、工具错误提示无意义、刷新后状态不一致等问题。
>
> 我先按用户指令、admission、SDK、tool、Host、Canvas、Question、terminal 和 recovery 还原整条链路，确认根因不是单点 Bug，而是缺少运行时权威和资源生命周期边界。然后用 SQLite 把 session、turn、message、Question、Canvas 和 event 放到一个事务模型里；`requestId` 保证幂等，partial unique index 保证每个 session 只有一个 active turn，steer 作为 durable successor 排队。
>
> 前端改为一次 bootstrap 获取快照和 cursor，再消费可重放 SSE；断线、过期 cursor 和重复事件都有明确语义。权限方面，我查了 Claude Agent SDK 文档，确认 `allowedTools` 只是自动批准，`canUseTool` 也不会看到已批准调用，因此取消显式 `allowedTools`，用 `tools/mcpServers` 暴露能力、mandatory `PreToolUse` 做逐调用边界、`canUseTool` 复用同一策略完成无交互批准。Read/Grep/Glob 在授权根内无确认，但仍检查 realpath 和 symlink；Bash 完全不暴露。
>
> 最后我加了 terminal latch、MCP/CLI cleanup fence 和 Host completion gate。模型说成功后，平台还要证明最新修改已经通过 Host 校验，旧资源也必须退出后才能启动 successor。工具错误则分成 Agent 原始诊断和用户稳定分类，避免既无意义又泄密。当前自动化覆盖核心状态机和安全边界；我也明确保留了长历史分页、多实例 lease、FS/DB journal 和最终全量浏览器回归作为后续项。

### 5 分钟版本提纲

1. 先讲一个具体症状：继续按钮无行为，或 Read 被错误拒绝。
2. 展开根因：多事实源，没有共同提交和身份边界。
3. 说明为什么 SQLite 是状态机基础，而不是普通存储替换。
4. 讲 typed turn、幂等 admission、active index 和 durable successor。
5. 讲 bootstrap cursor + SSE replay 如何关闭订阅窗口。
6. 用 SDK 文档事实解释 `allowedTools`、`canUseTool` 和 `PreToolUse`。
7. 讲 terminal latch、cleanup fence、Host gate 如何防止假完成和并发写。
8. 讲工具错误双通道，说明如何同时服务 Agent 和用户。
9. 用真实测试与未验证项收尾，主动讲同步 SQLite、多实例和 FS/DB 风险。

### 面试官高频追问

#### Q1：SQLite 真的有必要吗？

有必要的不是“数据库”三个字，而是跨 turn/message/event 的原子 admission、有序 replay、唯一约束和重启恢复。如果只保存少量独立配置，JSON 足够；但这里一次 accepted response 同时改变多个相关实体，多 JSON 无法原子提交，单 JSON 又会被高频 delta 放大。SQLite 是当前本地单机约束下的最小正确方案。

#### Q2：为什么不用 Postgres？

当前没有多实例、远程共享或高并发需求。Postgres 会增加部署、连接、迁移和本地开发成本，却不能替代状态机设计。触发条件是多实例、lease、跨机器共享或基准显示同步 SQLite 成为瓶颈。

#### Q3：`node:sqlite` 同步 API 不会阻塞吗？

会，所以这是明确取舍。当前事务短、单机低并发，并通过 chunk append 避免每 token 重写大 JSON。后续先量化 event-loop latency；若成为瓶颈，再把存储放到 worker/独立进程或外部 DB。

#### Q4：`allowedTools` 为什么不是权限边界？

SDK 文档明确说明它只代表无需提示即可自动批准，而且自动批准调用不会进入 `canUseTool`。
所以真正逐调用的边界必须是 `PreToolUse`。当前实现不再显式设置 `allowedTools`；
只读 discovery 的低摩擦由 `canUseTool` 直接批准实现，capability/path 检查仍由 mandatory hook 保证。

#### Q5：为什么搜索可以自动批准？

Read/Grep/Glob 是完成设计任务的必要 discovery，没有修改副作用。风险不在“有没有确认弹窗”，而在读了哪里。因此取消人工确认，但仍限制 read roots，并做 lexical、realpath、symlink 和 Glob 固定根检查。

#### Q6：为什么 Question 不需要 version？

每次 Question 都有新的全局 UUID，旧页面持有的 ID 本身就是 stale token；回答还必须命中同 session、pending 记录、完整 item UUID 集合和活 resolver。再加 version 是重复身份，不增加实际防护。

#### Q7：为什么不把 HTML 放 SQLite？

HTML/CSS/JS/图片是 Agent 和浏览器直接使用的项目文件，存在相对资源和外部编辑需求。数据库只保存 Canvas metadata 和 revision；正文按需从受控 contentUrl 读取。这样 event log 不被大 HTML 放大，也保留真实文件工作流。

#### Q8：SQLite 和文件系统不能原子提交，怎么处理？

不声称能跨资源 ACID。session 生命周期使用 staging/tombstone、失败补偿和启动对账；Canvas
snapshot 使用两阶段 publication manifest，basedOn target 通过 staging + rename 从不可变 blob 物化。
启动时依据 SQLite turn state提交或丢弃 publication；不再交换或恢复 source project。剩余边界是断电级 `fsync` 和多实例 fencing。

#### Q9：为什么 project creation 不是 Skill？

建项目录、page ID、初始文件、project assets 和返回路径是平台不变量，所有 design task 都必须遵守。做成 Skill 会多一次模型触发判断，也允许可替换方法覆盖系统合同。Skill 只保留设计方法，Host 负责确定性生命周期。

#### Q10：为什么用 SSE 而不是 WebSocket？

当前主要是 Server -> Web 的有序投影，命令仍适合普通 HTTP 幂等提交。SSE 自带 EventSource 重连语义，配合数据库 cursor 足够简单。双向高频控制或多人协作出现后再评估 WebSocket，但它同样不能替代 durable event log。

#### Q11：这是不是 exactly-once？

不是。HTTP admission 通过 `requestId` 做幂等；event 是可重放、有序、可能重复的投影；Web 用稳定 ID 幂等 reduce。用“effectively-once admission + at-least-once replay”描述更准确。

#### Q12：最大的遗留问题是什么？

短期是 bootstrap 未分页、浏览器验收未自动化，以及第六个 `od-craft` 没有进入本轮最终任务集；中期是 force cleanup 失败的运维恢复与 Skill context snapshot/tombstone GC；若转多实例，当前 owner lock 和 SQLite 都必须升级为外部数据库、lease 和 fencing token。

#### Q13：如何证明不是为某个特例打补丁？

修复点都落在通用边界：request identity、turn state、event cursor、task capability、path containment、operation failure key、Host evidence。没有按特定 session ID、用户名、错误字符串或页面名称写业务分支；错误正则只负责把未知 Provider 诊断投影成有限公开 code，并有 generic fallback。

#### Q14：没有线上用户，Result 怎么讲？

不编造业务指标。讲可验证的结构性结果、自动化回归和 5 个真实浏览器任务，同时明确没有性能基准、Playwright CI 和全部 6 个 Skill 的最终 E2E。面试中诚实区分“实现完成”“自动化验证”“浏览器验收”更能体现工程判断。

---

## 代码证据索引

| 主题 | 实现 | 主要测试 |
| --- | --- | --- |
| SQLite/state/event | `packages/server/src/runtime-store.ts` | `packages/server/test/runtime-store.test.ts`、`runtime-schema.test.ts` |
| Coordinator/terminal | `packages/server/src/run-coordinator.ts`、`runtime-terminal-policy.ts` | `run-coordinator.test.ts` |
| owner lock | `packages/server/src/runtime-owner-lock.ts` | `runtime-owner-lock.test.ts` |
| recovery context | `packages/server/src/agent-task.ts` | `agent-task.test.ts`、`runtime-store.test.ts` |
| runtime config | `packages/server/src/runtime-config.ts`、`packages/agent-core/src/agent-execution-config.ts` | `runtime-config.test.ts`、`agent-execution-config.test.ts` |
| SDK permission | `packages/agent-core/src/agent.ts`、`path-safety.ts` | `agent-policy.test.ts`、`core.test.ts` |
| tool loop | `packages/agent-core/src/tool-failure-guard.ts` | `tool-failure-guard.test.ts` |
| terminal cleanup | `agent-terminal.ts`、`run-completion-fence.ts`、`claude-process.ts`、`mcp-operation-latch.ts` | `agent-stream-terminal.test.ts`、`run-completion-fence.test.ts`、`core.test.ts` |
| Host completion | `packages/agent-core/src/host-completion.ts` | `host-completion.test.ts` |
| Host/Canvas | `host-contract-scaffold.ts`、`host-contract-validate.ts`、`workspace-scanner.ts` | `host-contract.test.ts`、`workspace-scanner.test.ts` |
| Skill isolation | `packages/agent-core/src/design-skills.ts`、`packages/server/src/design-skill-usage.ts` | `design-skills.test.ts`、`design-skill-usage.test.ts` |
| tool error projection | `packages/server/src/tool-error-projection.ts`、`packages/shared/src/errors.ts` | `tool-error-projection.test.ts`、`tool-error-runtime-projection.test.ts`、`tool-error-presentation.test.ts` |
| static asset boundary | `workspace-http-policy.ts`、`routes/files.ts`、`routes/design-library-assets.ts` | `files-route-policy.test.ts`、`design-library-assets.test.ts` |
| Web replay/projection | `packages/web/src/features/chat/useAgentEvents.ts`、`shared/api/client.ts`、`canvasReducer.ts` | `runtime-api.test.ts`、`public-runtime-schema.test.ts`、`canvas-reducer.test.ts` |

参考材料：

- `../claude-agent-sdk.md`：SDK 权限、Skill、MCP、system prompt 和 settings 合同；
- `event-protocol-research.md`：本项目、OpenCode 与 SDK event 模型对比；
- `skill-trajectory-observations.md`：模型/Skill 问题，与平台缺陷分开记录；
- `issus.md`、`host-followup-bugs.md`：历史审计快照，不作为当前合同。

---

## 发布前检查清单

- [x] `pnpm typecheck` 全仓通过并回填真实结果；
- [x] `pnpm test` 全仓通过；真实计费图片 E2E 按显式环境开关 skipped；
- [x] `pnpm build` 全仓通过；Inter 字体已打包，只保留 bundle 体积警告；
- [x] `git diff --check` 通过；
- [x] 浏览器验证 prompt/recover/Question、用户回答和 hard reload/bootstrap；
- [ ] stop 与 `stream.reset` 尚未纳入本轮 5 任务浏览器集合；
- [x] 浏览器验证 Canvas preview、相对资源、设计库资产和 console/network；
- [ ] 源码视图和第六个 `od-craft` 尚未纳入本轮最终浏览器集合；
- [x] 记录失败轨迹，平台问题修复并重启后复验；
- [x] 长 reasoning、Provider 和 Skill 事实边界问题留在独立观察文档；
- [x] 发布说明明确不迁移旧 runtime database。

---

## 最终复盘

这次重构最重要的经验不是“用了 SQLite”，而是把 Agent 系统拆成可证明的权威和生命周期：

1. Provider 负责推理，不负责平台事实；
2. Server 负责 durable state，不依赖浏览器猜测；
3. Host 负责确定性交付证据，不依赖模型自述；
4. Skill 负责可替换的方法，不携带平台不变量；
5. 权限以实际 capability 和资源边界为准，不以确认弹窗数量为准；
6. 终态必须包含资源清理完成，而不只是收到 result；
7. 错误必须针对消费者设计，不能用一句万能提示同时糊弄 Agent 和用户；
8. 没有验证过的结果要明确保留为风险，而不是写成最佳实践。

这使系统从“多数时候能跑的 Agent Demo”向“状态、权限、恢复和交付都可解释的本地 Agent Runtime”迈进，同时保留了清晰的多实例、性能和可靠性演进路径。
