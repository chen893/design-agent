# Canvas Frame 非破坏性生成重构：STAR 面试材料

> 文档定位：本次 Canvas、权限、预览、重试和会话 attachment 重构的完整面试复盘
>
> 更新日期：2026-08-05
>
> 兼容策略：当前没有生产用户，采用非兼容重构；删除旧 Page/version/restore 合同，不建设双模型适配层。

## 0. 面试摘要

### 一句话成果

我把一个以“页面当前版本 + 项目级 restore”表达 Agent 修改的设计原型，重构成 Figma 式 Frame 工作台：Agent 只声明 references 与 outputs，平台确定性校验范围、从不可变 snapshot 分配隔离 target，所有 Agent 内容变更都新增 Frame；同时把选择、消息、turn、GenerationBatch、权限、工具事件、快照和预览收敛成可追溯状态机。

### 简历版

- 主导 Design Agent Canvas 非破坏性编辑重构，拆分业务页面身份、Canvas Frame 身份、GenerationBatch 和内容快照，移除 page upsert、版本下拉与破坏性 restore，使单页分叉、多页批量修改和 Section 派生都保留源稿。
- 设计 `CanvasGenerationIntent -> deterministic scope policy -> platform manifest -> capability-scoped writes` 协议：模型负责语义，平台负责授权和复制；Read/Grep/Glob 保持无摩擦，Write/Edit 只在 intent 接受后开放到隔离 target。
- 建立 SQLite metadata + 内容寻址文件仓的双层持久化，支持 snapshot-pinned preview、两阶段 publication、技术重试复用原 targets、依赖 turn 固定 revision，并通过 monorepo 自动化测试、类型检查、生产构建和桌面/移动浏览器回归验证。

### 技术关键词

`immutable Frame`、`intent admission`、`capability-based security`、`SQLite state machine`、`content-addressed storage`、`copy-on-write`、`scope confirmation`、`lineage`、`durable attachment`、`ownership fence`、`cursor SSE`、`prompt cache stability`。

## S - Situation

### S1. 项目背景

Design Agent 接收自然语言，调用 Claude Agent SDK 的 Read/Write/Edit、Host MCP 和生图工具，在本地 workspace 生成 HTML 原型，并通过 Web Canvas 展示。

快速迭代后，系统形成了错误的“页面版本”心智：

```text
user message time
  ~= page version
  ~= project revision
  ~= current Canvas page
  ~= restore target
```

这在单页 happy path 中看起来可用，但无法表达真实设计工作流：

```text
首页 A -> 首页 B
       -> 首页 C

同时保留：搜索 A、搜索 B、详情 A
```

### S2. 用户可见问题

1. Agent 修改原 HTML 后旧设计消失，用户无法并排比较。
2. 旧 UI 在某个页面上显示版本时间点，但 restore 实际替换整个 project；入口是 page-scoped，副作用却是 project-scoped。
3. A 页面想用 v1、B 页面想用 v2、C 页面想用另一次生成时，项目时间点模型无法组合。
4. restore 改了 workspace，却没有产生正常 user message、turn 或 Canvas operation，Provider continuation 仍可能记得恢复前的文件。
5. “参考 A 修改 C”中，选择既被当作 reference 又被当作 edit target，平台无法解释为什么复制了哪个页面。
6. Skill 要求生成手机外壳，Host 预览又绘制设备壳，出现双壳。
7. 切换 Skill 曾被误解为必须新建 Provider session，丢失会话上下文；若把 Skill 拼进 system prompt，又破坏稳定缓存前缀。
8. 权限为了防破坏写入，连 Read/Grep/Glob 也可能被拒绝；另一端又存在 broad workspace Write 的风险。
9. 生成中的 Frame 被下一条指令引用时，平台可能读取半成品，或 producer 失败后静默换用其它 revision。
10. 旧“添加到对话”把路径写入富文本 chip，但发送时 attachment 来自另一套 Canvas selection，删除 chip 或切换选择后，用户看到的上下文与 Agent 实际收到的不一致。

### S3. 根因

| 根因 | 旧表现 | 后果 |
| --- | --- | --- |
| 身份混用 | `pageId` 同时代表业务页、Canvas 对象、路径、版本 | 无法分叉和组合 |
| 语义与授权混用 | Canvas selection 直接暗示修改目标 | 参考/修改范围不可解释 |
| 控制面与 bytes 混用 | SQLite、workspace、Provider transcript 各保存一部分事实 | 无共同提交边界 |
| 模型承担平台操作 | 让 Agent 复制文件、命名 v2、维护 `.design` | 冗余调用、权限扩大、特例路径 |
| 版本与对象混用 | restore 项目时间点 | 非局部副作用、会话漂移 |
| 静态与动态 prompt 混用 | Skill/路径进入 system prompt | cache prefix 失效、切 Skill 重建会话 |
| UI 临时态与 durable input 混用 | chip、selection、message 分离 | 用户无法审计本轮上下文 |

### S4. 约束

- 当前无生产用户，允许删除旧协议、旧表和旧代码。
- 任务不仅是 landing page，还包括 8 到 9 页 App/Web 原型和后续多轮修改。
- Agent 输出不确定，不能照搬 Figma 手工编辑“默认原地改”的假设。
- HTML/CSS/JS/图片是真实文件，不能全部写进 SQLite 或 SSE。
- 产品是本地单机单 Server，不提前引入 Postgres、Kafka 或对象存储服务。
- 不能为某个 session ID、Skill ID、文件名、错误码或一句 prompt 写特例。
- 模型长思考属于模型/Skill eval；平台本轮只保证工具、状态、权限和投影正确。

### S5. 为什么不直接照搬 Figma

Figma 的设计师知道自己正在修改哪个对象，并能主动复制 Frame。Agent 的自然语言解释有不确定性，且一次生成可能改多个文件。因此我借鉴 Figma 的对象模型和空间交互，但改变默认原子操作：

| 场景 | Figma 手工编辑 | Design Agent |
| --- | --- | --- |
| 内容修改 | 常原地改选中对象 | 平台强制新增 Frame |
| 复制时机 | 用户主动复制 | intent 接受后平台复制 |
| 来源解释 | 设计师心中明确 | Agent 声明 references/basedOn |
| 权限 | 用户拥有文档 | target capability 写根 |
| 回退 | undo/history | 旧 Frame 始终可见并可再派生 |

## T - Task

### T1. 产品目标

1. 同一业务页面可以在 Canvas 同时存在多个设计稿。
2. Agent 发起的任何内容修改都新增 Frame，源 Frame 永远不变。
3. 选择只是发送时的中性上下文，由 Agent 根据语义区分 reference 与 basedOn。
4. 单选、多选和 Section 都支持派生；“参考 A 修改 C”只复制 C。
5. 初次多页生成和后续批量修改可以处理 8 到 9 页，不受内部 project 边界阻断。
6. Frame 预览固定 immutable snapshot，不随 workspace 后续写入变化。
7. 用户消息可以审计本轮实际发送的 Canvas attachments。
8. 技术 retry 不制造重复稿，新用户修改才创建新 Frame。

### T2. 工程不变量

1. intent 接受前没有 target Frame，也没有 workspace Write 根。
2. source revision 在 attachment、intent、materialization、Frame projection 和 preview route 中一致。
3. 平台分配 `generationId/frameId/projectId/path`，模型不能提交这些操作身份。
4. target path 是本轮唯一可写能力；source workspace 可读不可写。
5. 未分配 scanner discovery 不能创建 Canvas Frame。
6. Section intent 必须完整、恰好覆盖冻结成员，不能偷换为子集。
7. 同一 batch 可派生多个内部 project，因为 output 写根彼此隔离。
8. technical retry 复用原 generation、targets、paths 和已有草稿。
9. dependent turn 只能消费 producer 的 done snapshot，不能消费 sandbox 半成品。
10. 迟到 event/result 必须通过 session、turn、generation、frame/path ownership。
11. Web 只从 bootstrap + cursor SSE 恢复，不从文件列表或时间戳猜“当前版本”。
12. Skill、设计库和 Canvas context 不进入稳定 system prompt。

### T3. 非目标

- 不实现矢量编辑器或完整 Figma。
- 不实现 PrototypeEdge 演示模式、矢量编辑、自动对齐或大画布截图虚拟化；这些是独立增强项。
- 不保留旧版本下拉、restore route 或历史 Page API。
- 不允许 Agent 执行 Bash、copy shell command 或改 `.design`。
- 不以模型 reasoning 时长作为平台验收指标。
- 不宣称单机 owner lock 支持多 Server。

## A - Action

### A1. 先重建领域模型

我删除公开 `CanvasPage`，新增四个清晰概念：

```text
logicalPageId  业务页面身份，如 home
frameId        一张具体设计稿 UUID
generationId   一次 Agent 生成批次
snapshotRevision  Frame 对应不可变项目 bytes 的 SHA-256
```

`CanvasFrame` 状态：

```text
generating -> done
     |         |
     v         v
  error     archived
     |
     v
 incomplete
```

Frame 还保存 `parentFrameId/baseSnapshotRevision` 形成 lineage，以及统一的 `x/y/width/height` 空间坐标。Section 只保存分组边界，成员关系由 Frame.sectionId 表达。

### A2. 将“模型规划”与“平台执行”拆开

Agent 的唯一生成声明：

```ts
interface CanvasGenerationIntent {
  references: FrameRef[]
  outputs: Array<{
    key: string
    basedOn?: FrameRef
    logicalPageId: string
    title: string
    groupKey?: string
    deviceType?: DeviceType
    previewFrame?: 'host' | 'none'
  }>
  groups?: Array<{
    key: string
    title: string
    basedOnSection?: SectionRef
  }>
}
```

Agent 不返回 copy JSON 操作符。`basedOn` 本身就是“结果从哪个 source 派生”的声明，平台据此推导复制；`references` 只给 Agent 读取和风格参考，不创建 target。

“参考 A 页面修改 C 页面”：

```json
{
  "references": [{ "frameId": "A", "snapshotRevision": "rA" }],
  "outputs": [{
    "key": "c-variant",
    "basedOn": { "frameId": "C", "snapshotRevision": "rC" },
    "logicalPageId": "c",
    "title": "C 页面修改稿"
  }]
}
```

结果只产生 C 的 child Frame。

### A3. 建立确定性 scope policy

平台不相信模型 confidence，也不把“我已得到用户允许”做成 tool 参数。policy 逐项验证：

- output/group key 唯一；
- groupKey 必须声明；
- 同一 Frame 不能同时作为 reference 和 basedOn；
- source Frame 必须 done 且 snapshotRevision 匹配；
- Section ID 必须存在，成员集合必须与当前完整 done members 相等；
- Section derivation 对每个成员恰好产生一个 output；
- selected attachment 可直接引用；
- 未选择 source 必须能从用户原文唯一匹配标题，否则需要确认。

若需要确认，RunCoordinator 根据 intent 生成：

```text
参考：首页 A；基于：搜索 A、详情 A；新增 2 个 Frame。是否继续？
```

用户回答“按此范围生成”后，Server 以内部 approval 继续同一 intent。approval 不在 Agent tool schema，因此模型不能绕过确认。

### A4. 平台原子分配 target

Turn admission 只创建 `planning` GenerationBatch。intent 被接受时，RuntimeStore transaction 才：

1. 固定 canonical intent digest；
2. 分配 target Frame UUID；
3. 分配 generation-scoped project/path；
4. 创建 generating Frames；
5. 计算父子 lineage、设备尺寸和 Canvas 坐标；
6. 需要时创建 Section；
7. 保存 manifest 并发出 typed SSE events。

输出数量完全来自 Agent 对用户语义的声明，不用关键词或固定页数猜测。

### A5. 为什么每个 output 使用隔离 project

第一阶段把内部 project 当作写隔离单元：

```text
GenerationBatch
  |- output home   -> draft-g1-1/pages/home.html
  |- output search -> draft-g1-2/pages/search.html
  `- output detail -> draft-g1-3/pages/detail.html
```

收益：

- 每个 Frame 有独立 target root，写权限简单且可审计；
- basedOn 可以从单个 source snapshot 物化，不会改其它页面；
- 一个 output 失败不污染其它 source；
- 多 project source 仍可在同一 batch 中派生。

代价是共享项目结构和 assets 有重复。当前页面数量与本地磁盘规模可接受；未来若证据显示重复成本显著，可在保持 Frame/intent 合同不变的前提下，把 materialization 优化成 batch project 或 copy-on-write filesystem。

我特别移除了“batch 不能跨 source project”的旧 policy，因为它与“每 output 独立 project”组合后，会让首次多页生成的页面在下一轮无法批量修改。这是一个架构不变量冲突，而不是某个页面的特例。

### A6. Blank 与 basedOn 物化

Blank output：平台内部调用 `createDesignProject()`，原子生成 `.design`、HTML skeleton 和 Skill project assets。

basedOn output：Artifact Store 从固定 snapshot：

1. 读取 page/project metadata；
2. 校验 revision 与每个 blob digest；
3. 在 staging 中复制所选 HTML 与非页面依赖；
4. 过滤其它页面，避免隐式扩大 output；
5. 重写 target `.design` 标题和 project basename；
6. 原子 rename；
7. 安装当前 Skill 声明的 Host assets。

复制发生在 Server，不是选中 Frame 时由前端复制，也不是 Agent 用 Bash/Write 整文件复制。用户的选择只是 attachment，直到 Agent intent 被接受才产生 target。

### A7. Capability-based 写权限

我把权限拆成三层：

```text
tools/mcpServers      决定本轮暴露什么能力
mandatory PreToolUse  每次调用都执行能力 + 路径策略
canUseTool            复用同一策略自动批准合法调用
```

设计任务：

| 工具 | 策略 |
| --- | --- |
| Read/Grep/Glob | workspace、Skill context、设计库内自动批准，仍检查 lexical/realpath/symlink |
| Write/Edit before intent | 拒绝，无 write roots |
| Write/Edit after intent | 仅 target HTML + target assets |
| source Frame | Read allowed，Write denied |
| `.design`/Host assets | Write denied |
| Bash | 不暴露 |
| Host intent/validate | 显式 MCP capability |

这解决了“为了防破坏性修改而误伤查找”的问题，同时避免 broad workspace Write。

### A8. 稳定 system prompt 与动态上下文

稳定 system prompt 只保留：

- 平台权限和工具顺序；
- intent-before-write；
- Host completion 条件；
- 不在 HTML 重复绘制设备壳；
- 查找文本工具的正确使用。

它不要求 Agent 再去读 `docs/host-contract.md`，也不包含 Skill 路径、Canvas 列表或设计库。

当前 Skill 主指令由 Host 直接放入最新用户轮次 `<platform_task_context>`；Canvas context 也只附加到当前 turn。`design` 内切换 Skill 继续原 Provider conversation，context digest 变化时补发新上下文，不改变 system prompt cache prefix。

### A9. SQLite 与 Artifact Store 的分工

#### SQLite 为什么仍有必要

一次 admission 需要原子完成：

```text
requestId 幂等
turn + FIFO predecessor
user message + Canvas attachments
assistant identity
planning GenerationBatch
event seq
session projection
```

多 JSON 文件无法提供共同提交边界，进程内 Map 无法跨重启，Provider transcript 也没有平台 queue、Question、Canvas 或 recovery 语义。因此 `node:sqlite` 不是为了“存页面版本”，而是本地 durable state machine。

schema v6 的 Canvas 表：

- `generation_batches`：intent、targets、state、attachments；
- `canvas_frames`：对象、lineage、坐标、snapshot；
- `canvas_sections`：空间分组。
- `canvas_operations`：可逆 before/after projection patch 与历史游标；
- `canvas_operation_requests`：Canvas command/history request 的幂等结果。

#### 为什么 bytes 不放 SQLite

HTML/CSS/JS/图片可能大且重复。Artifact Store 使用：

```text
blobs/{sha256}
projects/{project}/{revision}.json
pages/{page}/{revision}.json
publications/{turn}.json
published/{project}/{revision}
```

完整项目 revision 由排序后的路径与 file digest 计算。同项目 revision 的多个页面事件只物化一次 project blobs，避免多页项目重复 hash/copy。

### A10. Publication 跨介质一致性

SQLite 与文件仓无法共享 ACID transaction，我采用两阶段 publication：

```text
capture immutable checkpoint
  -> prepare publications/{turn-id}.json (不可见)
  -> SQLite commit succeeded turn
  -> promote published markers
```

Server 重启按 durable turn state 提交或丢弃 manifest。失败 turn 的中间快照不能进入用户可见结果。

### A11. Snapshot-pinned preview

旧预览 URL 可以读取 workspace 当前文件，后续 Edit 会污染旧稿。新 route：

```text
/sessions/{session}/canvas/frames/{frame}/snapshots/{revision}/content/{path}
```

Server 必须确认：

- Frame 属于 session；
- Frame.status === done；
- Frame.snapshotRevision === URL revision；
- path 属于该 Frame 的 project snapshot。

旧 Frame 因此永远显示当时 bytes。Canvas thumbnail 不画设备壳，全屏 preview 依据 `deviceType + previewFrame` 只绘制一层 Host shell。

### A12. 用户消息 attachment 单一事实源

发送前：Canvas selection 显示在 composer 上方，可逐项移除。

发送时：Web 将当前 Frame/Section refs写入 typed turn intent。

接纳时：RuntimeStore 将同一 attachments 同时写入 user message 和 planning GenerationBatch。

执行时：RunCoordinator 从 GenerationBatch 注入 Agent Canvas context。

发送后：聊天消息回显持久化 attachments。

这样用户看到的选择、Agent 收到的 context 和 Server policy 使用的范围来自同一 durable 数据，不再依赖富文本路径 chip。

### A13. 依赖 generating Frame

若用户在 B 仍 generating 时发“继续修改 B”：

```text
attachment = { frameId: B, producingGenerationId: G1 }
turn G2 stays queued
```

claim G2 前：

- B done：固定为 `{ frameId: B, snapshotRevision: rB }`；
- G1 failed/interrupted：G2 batch blocked，不启动模型；
- 不读取 G1 的半成品目录，不回退到 A。

### A14. Retry 保留有价值草稿

技术恢复解析回原 GenerationBatch。检查每个 target：

- 完整目录 + `.design` + manifest HTML：保留；
- 完全缺失：重新物化；
- symlink、普通文件、缺合同文件：拒绝并保留现场。

随后复用原 Frame IDs/path，将非 done targets 重置为 generating。测试覆盖了双输出批次中一个草稿保留、另一个目录丢失时的恢复，避免“一处缺失就要求人工修复”或“删除全部重来”。

### A15. Canvas 空间与复杂任务

Frame 使用实际设备尺寸：mobile `390x844`、tablet `768x1024`、desktop `1440x900`，Section 边界从真实成员包围盒推导。派生组保留 source 相对坐标，放到现有 Canvas 右侧并做碰撞避让。

9 个 desktop Frame 横向约 13,500px。旧最小缩放 20% 使 fit 不可能完成，因此将无限画布缩放边界扩展为 2% 到 400%。这是对大画布能力范围的修正，不是固定“9 页”分支。

## R - Result

### R1. 产品结果

| 之前 | 之后 |
| --- | --- |
| 一个 pageId 只能显示一个当前稿 | 同 logicalPageId 可同时存在任意多个 Frame |
| Agent 原地覆盖 source | 平台先物化 child target，source 不可写 |
| 时间点版本切换 | 所有稿件直接并排在 Canvas |
| 页面入口恢复整个 project | 无破坏性 restore；选择旧 Frame 再派生 |
| selection 自动等于 edit target | Agent 声明 reference/basedOn，平台验证 |
| copy 交给 Bash/Write | Server 从 CAS snapshot 原子物化 |
| 失败重试产生重复稿 | 复用原 GenerationBatch/targets |
| generating source 可能读半成品 | dependency resolution 固定 done revision 或 block |
| chip 与实际 attachment 两套状态 | composer、message、batch 使用同一 attachment |
| 20% 最小缩放看不全复杂原型 | 2% fit 支持大画布 |
| iframe 相对链接只在单文件内跳转 | Host bridge 校验 source revision 后切换目标 Frame |

### R2. 工程结果

- 公共 `CanvasPage/canvasPages/canvas.page.upsert/remove` 合同删除。
- Agent-visible `create_design_project` 与实现死代码删除，项目创建归 Server。
- Artifact Store 不再暴露 list/restore API，只提供 capture/read/materialize/publication。
- Runtime schema 升为 v5，Frame/Section/GenerationBatch 成为 durable projection。
- system prompt 保持稳定，Skill 与 Canvas context 移到 user turn。
- Write/Edit roots 在 intent accepted 后动态开放，source workspace 只读。
- Section subset、跨隔离 project batch、部分 target retry 和 message attachment 均有回归测试。

### R3. 自动化验证

截至 2026-08-05：

```text
pnpm typecheck                         passed
pnpm test                              passed
  agent-core                           122 passed, 1 skipped
  server                               214 passed
  web                                  46 passed
  total                                382 passed, 1 skipped
pnpm build                             passed
git diff --check                       passed
```

生产构建仍提示 Web 主 chunk 630.07 kB 超过 Vite 500 kB warning；该问题与本次 Canvas 正确性无直接关系，未通过提高 warning 阈值掩盖。

2026-08-05 的真实复杂回归进一步覆盖 17 个 done Frame、2 个 Section：已有 Section 定向追加、
“参考 A 修改 C”、多选编组、复制、归档、对象级 Undo/Redo、键盘微移、五页移动 App、hard reload
和两类预览内相对链接均通过；归档 lineage 的 V1 后，可见 child 仍稳定显示 V2。验收同时保留三类非平台问题：Agent 漏声明 `basedOn` 导致新 V1、
生成页上传状态自相矛盾、固定 `390px` 内部画布与表单可访问性缺陷。它们没有通过标题、Skill ID、
CSS 类名或错误文案在 Host 中打补丁。

### R4. 代码位置

| 关注点 | 位置 |
| --- | --- |
| Canvas schema | `packages/shared/src/canvas.ts` |
| user message attachment | `packages/shared/src/message.ts` |
| scope policy | `packages/server/src/canvas-generation-policy.ts` |
| target layout | `packages/server/src/canvas-generation-targets.ts` |
| blank/basedOn/retry 物化 | `packages/server/src/canvas-generation-service.ts` |
| durable state | `packages/server/src/runtime-store.ts` |
| scope confirmation/依赖 turn | `packages/server/src/run-coordinator.ts` |
| CAS snapshot | `packages/server/src/canvas-revisions.ts` |
| Agent permission roots | `packages/agent-core/src/agent.ts` |
| stable prompt | `packages/agent-core/src/agent-definitions.ts` |
| Canvas UX | `packages/web/src/features/canvas/PreviewCanvas.tsx` |
| Canvas 对象交互 | `packages/web/src/features/canvas/CanvasBoard.tsx` |
| Canvas command/undo | `packages/server/src/canvas-operations.ts`, `packages/server/src/runtime-store.ts` |
| selection/message UX | `packages/web/src/app/App.tsx`, `packages/web/src/features/chat/Workspace.tsx` |

### R5. 未完成与残余风险

我不会把第一阶段描述成完整 Figma：

1. 作者 HTML 的相对链接已能切换 done Frame；durable PrototypeEdge、可视化连线和演示模式仍未实现。
2. Frame/Section 拖拽持久化、框选、archive、CanvasOperation 与 undo/redo 已实现；尚未提供独立的“归档箱”浏览界面，恢复依赖当前历史中的 undo。
3. 多 Frame Canvas 仍使用 iframe，尚未做截图缩略图与视口虚拟化。
4. 每 output 独立 project 会复制部分结构/assets，需要用实际磁盘与生成性能数据判断是否优化为 batch project/COW。
5. `CanvasArtifactStore` 已完成概念重命名，但文件仍叫 `canvas-revisions.ts`，属于低风险命名债务。
6. `node:sqlite` 是同步 API；当前本地低并发可接受，高并发前需测 event-loop stall。
7. 单机 owner lock 不是分布式 lease，多实例必须重做 ownership/fencing。
8. 浏览器复杂任务验收必须记录 fixture 类型、DOM、console/network 和轨迹，不能用单元测试代替；文档不固化临时 session ID。

## 5. 关键取舍

### 为什么不是 Git/项目 restore

Git 擅长仓库时间点，不直接表达 Canvas 对象、多选 source 组合、reference/basedOn 语义和用户消息 attachment。restore 还会静默改变 Provider 看到的 workspace。Frame 模型直接匹配产品对象，不需要用户理解 branch/checkout。

### 为什么不是每次修改自动复制整个 Section

用户“修改首页”通常只期待一个新首页。整组复制会制造噪音和错误授权。只有 Agent 声明 `basedOnSection` 且完整覆盖冻结 members 时，平台才创建新 Section。

### 为什么让 Agent 判断意图，而不是前端按钮选 reference/edit target

“参考 A 修改 C”“沿用 A 风格新增搜索页”“把选中三页统一暗色”都依赖语言语义。前端常驻模式增加操作成本且仍无法覆盖混合意图。Agent 适合解释语义；平台必须用结构化 source refs 和确定性 policy 控制授权。

### 为什么复制由 Server 执行

复制是低自由度、权限敏感、需要原子性和 snapshot 校验的平台动作。让 Agent 用 Bash/Write 会增加 token、工具失败、路径逃逸和源稿污染风险。Server 已拥有 Artifact Store 和 manifest，是正确挂载点。

### 为什么 SQLite + 文件仓，而不是只选一个

SQLite 提供 command/state/event 的事务和约束；文件仓处理大 bytes、内容去重和 immutable read。把所有内容放 SQLite 会膨胀 WAL/event；只用文件系统无法原子接纳 turn/message/batch/cursor。两者通过 publication journal 和 reconciliation 组合。

### 为什么不做兼容层

没有生产用户时保留 `CanvasPage` 与 Frame 双写，会让每个 bug 都要判断两套事实源，测试也无法证明唯一语义。直接 reset schema、删除旧 route/event/reducer，让错误尽早暴露，成本低于长期维护双模型。

## 6. 面试追问准备

### Q1：模型声明 intent 还是可能错，平台如何保证？

平台不能保证模型理解绝对正确，但能保证错误不会越权或破坏 source。source 必须是当前 session 中精确 revision；未选择且不唯一的范围需要 Host confirmation；Section 不能扩大/缩小成员；target 由平台分配。语义错误仍可产生不满意的新 Frame，但不会覆盖旧稿，用户可继续从任意旧 Frame 派生。

### Q2：为什么不用模型 confidence 决定是否确认？

confidence 不可校准，也可被 prompt 影响。授权依据必须是用户 attachment、用户原文可验证的唯一标题、当前 Canvas 状态和明确 Host answer。

### Q3：scope confirmation 会不会被 Agent 伪造？

不会。Agent tool schema没有 approval 字段。第一次 decision 需要确认时，RunCoordinator 自己打开固定 Question；只有 durable Host answer 为指定选项才调用 Service 的内部 approval 参数。

### Q4：如果源 workspace 被改了，basedOn 会复制错吗？

不会从 workspace 复制。Frame 固定 snapshotRevision，Artifact Store 校验 metadata 与 blob digest后物化。workspace 只给 Agent 只读参考，snapshot 才是派生事实源。

### Q5：为什么同一 batch 允许跨 project？

内部 project 是 output 写隔离，不是用户项目边界。每个 output 有独立 target root，跨 source project 不会产生共享写冲突。禁止跨 project 会让系统自己生成的多页稿无法下一轮批量修改。

### Q6：重试时为什么不删除半成品重建？

失败前可能已有有价值修改。完整 target 被保留，缺失 target 重建。对可疑目录 fail closed 是为了避免误删用户或其它进程留下的内容。技术 retry 的目标是继续原工作，不是制造新版本。

### Q7：为什么 preview route 还需要 frameId，revision 不够吗？

revision 是内容身份，不是授权身份。frameId 让 Server 验证该 session 确实拥有一个 done Frame 指向该 revision/path，避免客户端枚举任意 snapshot。

### Q8：如果 outputs 很多，Frame 一直增长怎么办？

非破坏性默认会增加对象数量，这是产品取舍。当前已有 archive、Section 和聚焦；后续需要归档箱、缩略图虚拟化和 GC，而不是回到覆盖旧稿。物理删除必须考虑 lineage、message attachment 和 PrototypeEdge 引用。

### Q9：SQLite 会不会阻塞 Node？

`node:sqlite` 同步 API 会阻塞 event loop。当前单机、短事务和 bounded event payload 下简单可靠；未来用性能数据判断迁移 worker/独立进程或外部 DB，不能因为“可能扩展”先引入分布式复杂度。

### Q10：怎样证明不是 prompt 补丁？

核心不变量在 shared schema、RuntimeStore transaction、scope policy、path permission、Artifact Store 和 preview route 中强制。prompt 只告诉 Agent正确协议；即使模型忽略，intent-before-write 和 target-only permission 仍阻止源稿写入。

## 7. 可复述的 STAR 答案

### 2 分钟版本

Situation：Design Agent 最初用 pageId 和项目 revision 表达编辑历史。Agent 原地修改后旧稿消失，页面级版本入口却恢复整个项目，多页还无法组合不同时间点；selection、消息和权限也没有统一语义。

Task：我要在没有兼容负担的情况下，把修改重构成非破坏性 Frame 工作流，同时保证 Agent 能自主理解“参考谁、修改谁”，平台仍掌握授权、复制、重试和预览一致性。

Action：我先拆出 Frame、Section、GenerationBatch 和 snapshotRevision；设计结构化 CanvasGenerationIntent，让 Agent 声明 references 和 basedOn outputs，Server 用确定性 policy 校验并在 intent 接受后从 CAS snapshot 物化隔离 target。权限层在接受前不开放写根，接受后只允许 target HTML/assets。SQLite 原子保存 turn、消息 attachment、batch 和 SSE cursor，大文件由内容寻址文件仓保存；技术重试复用原 targets，generating dependency 只在 producer done 后固定 revision。Web 删除版本菜单和富文本路径 chip，改成 Figma 式并排 Frame、选择回显和 immutable preview。

Result：源 Frame 不再被 Agent 覆盖；A reference/C target 的混合意图只复制 C；多内部 project 可批量派生；部分 target 丢失时保留已有草稿并自动重建缺失项。类型检查、生产构建、自动化测试和桌面/移动浏览器回归通过，旧 Page/restore/create-project Agent 合同已删除；拖拽、框选、归档和对象级 Undo/Redo 已落地，PrototypeEdge 与大画布虚拟化保留为明确后续范围。

### 30 秒版本

我把 Design Agent 的“项目版本恢复”改成了非破坏性 Canvas Frame 模型。Agent 只声明 reference 和 basedOn output，平台验证用户范围、从不可变 snapshot 复制隔离 target，并动态开放最小写权限；SQLite 管运行状态、CanvasOperation 和消息 attachment，CAS 管 HTML/assets bytes。这样复杂多页修改、分叉、重试、对象级撤销和预览都能追溯，源稿不会被模型覆盖，并通过自动化与真实浏览器链路验证。
