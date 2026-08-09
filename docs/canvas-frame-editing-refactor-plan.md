# Canvas Frame 非破坏性生成重构方案

> 状态：核心生成链路与 Canvas 对象操作已实施；PrototypeEdge、大画布虚拟化等增强项延后
>
> 更新日期：2026-08-05
>
> 适用范围：Canvas 页面修改、多选生成、Section 复制、会话上下文、不可变产物与预览链路
>
> 兼容策略：当前没有生产用户和历史数据兼容要求，允许重置本地 RuntimeStore、删除旧 HTTP/SSE 合同，不建设双模型兼容层。

## 1. 结论

页面修改不再覆盖当前 HTML，也不再通过“项目版本列表 -> 恢复整个项目”表达设计迭代。

新的产品规则是：

> 语义解释属于 Agent，范围授权属于平台。Canvas 选择只是本轮的中性上下文，不自动等于修改目标。

具体规则：

1. Agent 根据自然语言、发送时选择和会话上下文，声明结构化 `CanvasGenerationIntent`：哪些 Frame 仅作参考，以及期望生成哪些 output、每个 output 基于哪个 Frame；
2. 平台校验 intent 是否落在用户已表达或可唯一解析的范围内，不把模型的主观 confidence 当成授权依据；
3. 单个 Frame 可以派生一个或多个新 Frame，具体输出数量由任务语义决定；
4. 多选 Frame 时，Agent 可以把不同 Frame 分别作为 reference 或 output 的 `basedOn`；平台只 fork 被 output 引用的 source Frame；
5. 只有用户明确针对 Section 时，Agent 才能声明一个基于该 Section 的输出分组；
6. 没有选择时，Agent 可以根据指令创建新的 Frame 或 Section；
7. Agent 发起的任何设计内容变更都生成新 Frame，不原地覆盖；源 Frame 始终保持不变；
8. 移动、重命名、分组、缩放、预览等 Canvas 元数据操作不生成新 Frame；
9. 旧 Frame 始终可以查看、继续派生或归档，不需要用户执行破坏性 restore。

这不是完整复刻 Figma。Figma 的手工编辑通常直接修改选中对象，设计师在探索方案时主动复制 Frame。Design Agent 的模型输出具有不确定性，因此平台把“复制后修改”提升为 Agent 内容生成的默认原子操作，同时保留 Figma 式选择、多选、Section、空间排列和原型连接心智。

## 2. 重构前的问题

### 2.1 `pageId` 同时承担了过多语义

旧 Canvas 以 `pageId` upsert 页面。同一个首页生成第二个设计稿时，新投影会替换旧投影，无法在画布中同时表达：

```text
首页 A -> 首页 B
       -> 首页 C
```

业务页面身份、Canvas 对象身份、文件路径、项目 revision 和历史版本被混在同一个模型中。

### 2.2 版本交互与真实修改范围矛盾

旧版本菜单从某个页面进入，但 restore 会替换该页面所属的完整项目目录。API 看起来是 page-scoped，副作用却是 project-scoped，容易造成其他页面和共享资源被意外回退。

### 2.3 restore 不属于会话状态机

恢复接口会修改 workspace 并 reconciliation Canvas，但不会创建用户消息、turn 或明确的 Canvas operation。下一轮 Provider continuation 可能保留旧对话认识，却看见被平台静默改写的文件。

### 2.4 旧 Canvas 是自动画廊，不是对象工作台

旧 `GalleryGrid` 可以平移和缩放，但缺少：

- Frame 稳定身份；
- 持久化坐标；
- 单选、Shift 多选和框选；
- Section；
- 父子派生关系；
- 同一业务页面的多个设计稿；
- 多对象复制和原型连接重映射。

因此不能在现有 reducer 上增加一个 `version` 字段解决问题，需要替换 Canvas 领域模型。

## 3. 术语

本文采用接近 Figma 的术语，但不直接复用当前 `.design` 中的 page node 含义。

| 术语 | 含义 |
| --- | --- |
| Canvas Page | 顶层工作区域，可包含多个 Section 和 Frame |
| Section | 用户可选择、移动和复制的一组 Frame |
| Frame | Canvas 上一张独立页面/屏幕设计稿 |
| logicalPageId | 业务页面身份，例如 `home`、`search` |
| frameId | 某一张具体设计稿的稳定 UUID |
| GenerationBatch | 一次 Agent 生成产生的一组目标 Frame |
| FrameSnapshot | Frame 对应的不可变 HTML 与依赖资源入口 |
| PrototypeEdge | Frame 到 Frame 的交互跳转关系 |
| CanvasOperation | 移动、复制、归档、重命名等非聊天操作 |

“首页”可以对应多个 Frame：

```text
logicalPageId = home

frame-home-a
frame-home-b
frame-home-c
```

## 4. 用户交互

### 4.1 首次生成

用户没有选择 Canvas 对象，输入“设计一个包含首页、搜索和详情的旅行 App”。

1. Server 持久接纳 user message 和 turn；
2. 平台创建处于 `planning` 状态的 GenerationBatch，Canvas 显示批次级规划状态，此时还没有伪造输出数量或 Frame 占位；
3. Agent 解释任务并声明 `CanvasGenerationIntent`，本例可以声明首页、搜索、详情三个 output，但页面数量不是平台从关键词硬编码推断；
4. 平台接受 intent 后才从 outputs 推导执行动作、分配 target Frame ID、创建 generating Frame 和隔离 sandbox；
5. 多个相关 Frame 可以自动放入一个 Section，并按 intent output 顺序排列；
6. Agent 逐页交付，Frame 渐进变为 done；
7. 失败页面保持 error/incomplete，不把整批任务伪装成完全成功。

一个用户指令只创建一次已接受 intent 中的 output Frame。Agent 在执行期间的多次 Write/Edit/生成工具调用都只是更新这些 generating target，不得把内部工具调用次数表现为更多 Canvas 版本。

### 4.2 修改一个 Frame

用户选中“首页 A”，输入“把导航改为底部 Tab”。

```text
[首页 A]  ->  [首页 B / generating]
```

发送时固定中性的 `frameId + snapshotRevision` attachment。Agent 根据“把……改为……”声明一个 `basedOn: 首页 A` 的 output；平台接受 intent 后，在源 Frame 右侧创建首页 B，Agent 只能修改首页 B 的生成空间。用户之后改变选择、移动源 Frame 或切换 session，都不能改变本轮输入和结果归属。

如果同样选中首页 A，但用户说“参考这个视觉风格新增一个搜索页”，Agent 应把首页 A 声明为 reference，而不是复制并修改首页 A。用户不需要在发送前手工标记“参考”或“修改目标”。

### 4.3 从旧 Frame 分叉

用户可以重新选择首页 A，而不是最新的首页 B，再发出新指令。Agent 声明另一个 `basedOn: 首页 A` 的 output，平台接受后形成兄弟派生：

```text
[首页 A] -> [首页 B]
       \--> [首页 C]
```

`parentFrameId` 只用于解释来源、定位和清理引用，不强迫用户进入 Git 式分支操作。

### 4.4 多选 Frame

用户框选首页、搜索、详情，输入“统一为暗色主题”。

1. Agent 根据“统一”为三个选中 Frame 分别声明一个 `basedOn` output；
2. 平台校验通过后 fork 三个 source Frame；
3. 新对象放在原选择包围盒右侧；
4. 保持三者相对坐标；
5. 一个 GenerationBatch 绑定三个 output/target 对应关系；
6. Agent 只修改三个 target；
7. 没有被 output 的 `basedOn` 引用的页面不会被可见地复制或修改。

```text
源选择                         生成结果
[首页 A]                       [首页 B]
[搜索 A]       ->              [搜索 B]
[详情 A]                       [详情 B]
```

混合意图必须由来源关系表达。例如用户选中 A、C 并输入“参考 A 页面修改 C 页面”，Agent 声明：

```ts
{
  references: [{ frameId: 'A', snapshotRevision: 'r1' }],
  outputs: [{
    key: 'c-variant',
    basedOn: { frameId: 'C', snapshotRevision: 'r3' },
    logicalPageId: 'c',
    title: 'C 页面修改稿'
  }]
}
```

平台据此只从 C 创建 draft；A 只读且不产生 Canvas 副本。Agent 声明的是期望结果和来源，不是 `duplicate C` 命令。

### 4.5 复制 Section

只有用户明确选中或唯一指名 Section，并要求“整套重新设计”时，Agent 才能声明一个 `basedOnSection` 输出分组。平台校验该分组完整覆盖 Section members 后，才推导出 Section 和成员 Frame 的复制操作。修改 Section 内的单页不能隐式扩大为整组；单 Frame 请求扩展到 Section 必须先确认。

### 4.6 指令与选择范围矛盾

选择不是编辑授权本身，而是帮助 Agent 理解指代、帮助平台判断范围是否需要确认的中性事实。平台先验证 Agent 声明的结构化 intent，再决定直接执行还是通过 AskUserQuestion 确认。

以下情况必须确认：

1. Agent 将 output 的 `basedOn` 指向既未选中、也未被用户唯一指名的 Frame；
2. “全部页面”“相关页面”等范围无法唯一解析；
3. 多个 Frame 同名，无法确定用户指的是哪一个；
4. 单 Frame 请求被扩展为整个 Section；
5. 范围跨越项目；
6. 共享资源修改会影响 intent outputs 之外的 Frame；
7. 输出数量超出用户明确给出的数量、页面枚举或平台配置的资源预算；开放式任务不使用写死的页数阈值；
8. Agent 提议删除、归档或替换已有对象。

以下情况不应额外打断：用户唯一指名了一个未选中的 Frame；选中对象仅被当作视觉参考；自然语言与选择共同形成唯一范围；一次目标修改合理产生多个明确变体。

因此产品不展示“把选中对象标为参考/目标”的常驻控件，也不要求用户每轮审批 intent。只有命中上述规则时，界面才展示简短的范围摘要，例如“参考：首页 A；基于搜索 A、详情 A 新增 2 个 Frame”，允许用户确认或缩小范围。

确认是同一逻辑 turn 的 durable control response，在会话中可追溯，但不伪造成新的设计指令，也不提前创建 target Frame。用户接受后，平台保存修订后的 intent 并继续原 GenerationBatch；用户拒绝后，Agent 可以缩小 intent 或结束本轮。平台不得只依赖模型提供的 confidence 决定是否跳过确认。

当前每个 output 使用独立内部 target project 作为写隔离单元，因此同一 GenerationBatch 可以派生来自不同内部 project 的 Frame。平台逐 output 物化 snapshot 并开放互不重叠的写根；内部 project 边界不应泄漏为用户必须理解或确认的产品限制。

### 4.7 失败、中断和重试

- planning 阶段 Provider/start 失败：GenerationBatch 显示批次级 error，此时没有 target Frame 占位；
- accepted intent 执行失败：保留对应的 error/incomplete target Frame，可重试或归档；
- 技术性重试复用原 GenerationBatch；如果 target 已分配，则必须继续复用原 target Frame，避免重复稿件；
- 用户发出新的设计指令：创建新的 target Frame；
- 用户针对仍在 generating 的 Frame 发出后续指令：创建依赖前序 generation 的 queued turn；前序 snapshot 发布后再固定 revision 并开始意图声明，不读取前序任务的半成品 sandbox；
- 前序 generation 失败或被中断：依赖 turn 进入明确的 blocked 状态，由用户选择重试前序任务、改用已有 Frame 或取消，不静默改用其他 revision；
- stop：planning 阶段只结束 batch；生成阶段保留已经生成的可查看内容，并标记 incomplete；
- 迟到结果只能更新属于同一 `sessionId + turnId + generationId + frameId` 的目标；
- 切换 session 后，后台任务可继续，但不得把结果投影到当前 session。

### 4.8 删除与归档

删除默认进入可恢复归档，不立即删除 snapshot。存在子 Frame、turn attachment、PrototypeEdge 或运行中 batch 引用时禁止物理回收。

## 5. 原型连接

PrototypeEdge 使用 Frame ID，而不是依赖“当前页面版本”。复制规则：

1. 只复制一个 Frame：出边默认继续指向原目标 Frame；
2. 复制多个 Frame：复制集合内部的边重映射到对应副本；
3. 指向复制集合外部的边保持原目标；
4. 复制 Section：Section 内部边全部重映射；
5. 源 Frame 的边永远不会因为后续复制而改变。

示例：

```text
复制前：首页 A -> 搜索 A

只复制首页：
首页 B -> 搜索 A

同时复制首页和搜索：
首页 B -> 搜索 B
```

点击“演示”从选中 Frame 开始遍历 PrototypeEdge。系统不维护一个用户不可见、会自动改变跳转结果的“全局当前版本”。

## 6. 会话与模型上下文

### 6.1 用户消息 attachment

Agent 设计指令是正常 user message。Canvas 当前选择保存在浏览器本地状态中；只有发送时解析并持久化的 attachment 才是该 turn 的不可变输入。attachment 不带 `reference` 或 `edit_target` 标签：

```ts
interface FrameRef {
  frameId: string
  snapshotRevision: string
}

interface SectionRef {
  sectionId: string
  members: FrameRef[]
}

type CanvasFrameAttachment =
  | {
      kind: 'canvas_frame'
      frameId: string
      snapshotRevision: string
      sectionId?: string
    }
  | {
      kind: 'canvas_frame'
      frameId: string
      producingGenerationId: string
      sectionId?: string
    }

interface CanvasSectionAttachment extends SectionRef {
  kind: 'canvas_section'
}

type CanvasAttachment = CanvasFrameAttachment | CanvasSectionAttachment

interface CanvasGenerationIntent {
  references: FrameRef[]
  outputs: Array<{
    key: string
    basedOn?: FrameRef
    logicalPageId: string
    title: string
    groupKey?: string
  }>
  groups?: Array<{
    key: string
    title: string
    basedOnSection?: SectionRef
  }>
}
```

Agent 必须通过结构化平台工具声明期望结果，而不是复制命令。`references` 只提供只读上下文；`outputs` 描述期望出现的 Frame；`basedOn` 只声明来源和 lineage，不表示 Agent 已执行复制；`groups` 描述输出的空间分组。用户不需要理解或手工维护这些字段。

Agent-facing 的 Canvas 领域入口只有声明式 `declare_canvas_generation_intent(intent)`。它的 JSON 参数是 Agent 与平台之间的类型化协议，不向最终用户展示。工具先返回 `accepted`、`confirmation_required` 或 `rejected`；只有 `accepted` 分支才由 CanvasGenerationService 创建 target 和 draft，并把平台生成的 output-to-target manifest 返回给同一 turn。不存在 `duplicate_iframe`、`copy_frame` 或让 Agent 传目标路径的工具。

平台根据 intent 推导执行动作：output 没有 `basedOn` 时创建空白 Frame；存在 `basedOn` 时从对应 snapshot fork draft；group 没有 `basedOnSection` 时创建新 Section；存在 `basedOnSection` 时复制其布局并重映射内部连接。Agent 不提交 `operation`、`targets`、target Frame ID、文件路径或复制命令。

平台接受 intent 前必须验证以下不变量：

- 每个 FrameRef 都存在、属于当前 session/project，并与不可变 revision 一致；
- `references`、`outputs[].basedOn` 和 `groups[].basedOnSection` 必须来自中性 attachment，或能在发送时的 Canvas revision 中由用户文本唯一解析；
- output 的 `basedOn` 已隐含该 source 的只读能力，同一个 Frame 不得同时出现在 references 和 `basedOn` 集合；
- output key 和 group key 在 intent 内唯一，每个 `groupKey` 都能解析到已声明 group；
- 同一个 source Frame 可以作为多个 output 的 `basedOn`，从而明确产生多个变体；
- 基于 Section 的 group 必须对每个固定 member 恰好包含一个 `basedOn` output；额外的空白 output 需要由用户指令单独授权；
- 分配的 Canvas target 数量必须与 outputs 一致；
- accepted intent 的 digest 是幂等和恢复依据，Agent 后续工具调用不能自行增加 output 或 target。

第二种 Frame attachment 只用于依赖仍在生成的 Frame。它在前序 publication 成功后由平台解析成固定 `snapshotRevision`，解析前不能启动 Agent 或接受生成 intent。Section attachment 在发送时固定成员列表，用于区分“明确选中 Section”和“选中恰好属于 Section 的单个 Frame”。

Turn admission 第一阶段在一个事务中持久化：

```text
user message
turn
neutral Canvas attachments
send-time Canvas revision
generation batch in planning state
```

Agent 声明 intent 后，CanvasGenerationService 执行第二阶段事务：校验 attachment revision、解析指名对象、应用确定性范围策略、持久化 accepted intent，并为 outputs 分配 target Frame ID。intent 需要用户确认时，target 不得提前创建。

同一个 admission request ID 重试必须得到相同的 turn 和 batch；同一个 accepted intent digest 重试必须得到相同的 target IDs，不能重复复制 Canvas 对象。

### 6.2 Canvas operation 不是用户消息

以下操作不伪造成 user message：

- 移动 Frame；
- 重命名；
- 创建或调整 Section；
- 手工 duplicate；
- 归档和恢复归档；
- 调整 PrototypeEdge。

它们记录为 durable CanvasOperation，并提供对象级 Undo/Redo；Undo/Redo 生成反向 operation，不改写或删除操作历史。下一轮 Agent 只接收与当前选择和任务相关、尚未消费的结构化 Canvas 状态，不把大量操作日志拼入 system prompt。

### 6.3 Skill 与 Provider session

- 切换 Skill 不创建新应用 session；
- 新 Skill 只影响新的 turn；
- 中性 Canvas attachment 不因 Skill 切换失效；
- 初始 system prompt 保持稳定；
- Skill context、中性 Canvas attachment 作为最新 turn 的动态任务上下文；accepted intent 和 output-to-target manifest 通过结构化工具结果继续注入本轮，不重写初始 system prompt；
- Provider context identity 必须表达“已经被 Provider 接收”，不能只在成功 turn 后更新。

## 7. 领域模型

以下为目标形态，不是最终数据库 schema：

```ts
interface CanvasFrame {
  id: string
  sessionId: string
  projectId: string
  logicalPageId: string
  sectionId?: string
  parentFrameId?: string
  generationId?: string
  snapshotRevision?: string
  title: string
  status: 'generating' | 'done' | 'incomplete' | 'error' | 'archived'
  x: number
  y: number
  width: number
  height: number
  deviceType?: 'desktop' | 'tablet' | 'mobile' | 'freeSize'
  createdAt: number
  updatedAt: number
}

interface CanvasSection {
  id: string
  sessionId: string
  title: string
  x: number
  y: number
  width: number
  height: number
  createdAt: number
  updatedAt: number
}

interface GenerationBatch {
  id: string
  sessionId: string
  turnId: string
  canvasRevision: string
  state: 'planning' | 'awaiting_confirmation' | 'accepted' | 'generating' | 'publishing' | 'succeeded' | 'failed' | 'interrupted' | 'blocked'
  attachments: CanvasAttachment[]
  intent?: CanvasGenerationIntent
  targets?: Array<{
    outputKey: string
    basedOnFrameId?: string
    targetFrameId: string
  }>
  createdAt: number
  completedAt?: number
}

interface PrototypeEdge {
  id: string
  sessionId: string
  sourceFrameId: string
  targetFrameId: string
  trigger: string
}
```

Frame ID 使用平台生成的 UUID。业务 slug、标题、文件路径和时间戳都不能作为 Frame identity。

## 8. 运行链路与职责

当前 `Host` 一词同时表示 Agent bridge、平台工具和文件合同。重构后避免继续扩大这个词。

| 组件 | 职责 |
| --- | --- |
| RunCoordinator | turn admission 后启动/停止 Agent，保证 session 单 active run 和终态所有权 |
| CanvasGenerationService | 校验 Agent intent、从期望结果推导操作、执行范围授权、分配 target Frame、布局、GenerationBatch 和 output-to-target manifest |
| AgentRuntimeBridge | 接收 Agent event、处理 AskUserQuestion，不拥有 Canvas 业务规则 |
| PlatformTools | 暴露 intent 声明、受约束写入等少量结构化 Agent 工具，不让 Agent 绕过 accepted intent 直接创建 Canvas 对象 |
| ArtifactStore | 不可变 tree/blob、manifest、引用校验和 GC |
| RuntimeStore | session、turn、message、Frame metadata、Section、edge、operation 和 event cursor |
| Web | 渲染公开投影、提交结构化选择与命令，不直接读写 workspace |

Agent 负责理解“选中对象是参考还是 output 来源”、输出多少页面以及页面之间的语义关系；平台负责验证这些判断是否得到用户输入授权，从 intent 推导 create/fork/Section 操作，并拥有最终 target identity、写入边界和不可变发布。两者不能互相越权。

目标链路：

```text
用户发送指令
  -> RuntimeStore 原子接纳 message/turn/attachments/Canvas revision/planning batch
  -> RunCoordinator 以 planning 权限启动 Agent：可读授权上下文，可声明 intent，不可写设计产物
  -> Agent 读取自然语言与中性 attachment，声明 CanvasGenerationIntent
  -> CanvasGenerationService 校验范围
     -> 有歧义或扩大范围：AskUserQuestion，保存 durable control response 后重新校验
     -> 无歧义：接受 intent
  -> CanvasGenerationService 从 outputs 推导操作，分配 target、创建占位 Frame 和 output-to-target manifest
  -> ArtifactStore 从 outputs[].basedOn 对应的 source snapshot 建立隔离 sandbox；无 basedOn 时创建空白 draft
  -> RunCoordinator 开放 target sandbox 写工具，Agent 只在 target sandbox 中实现 intent
  -> Platform 校验输出
  -> ArtifactStore 发布不可变 snapshot
  -> RuntimeStore 完成 Frame/turn 投影
  -> EventHub/SSE 通知 Web
```

Frame 复制范围是 Canvas 语义；底层为了保持 HTML、CSS、图片依赖完整，可以在 copy-on-write sandbox 中物化更大的依赖闭包，但这些内部文件不能被表现成“平台复制了整个 Section”。

## 9. Artifact 与 workspace

### 9.1 不可变 snapshot

每个 done Frame 必须绑定不可变 snapshot。旧 Frame 的 HTML、CSS、图片和字体不能被新生成修改。

ArtifactStore 保存：

- content-addressed blobs；
- project/tree manifest；
- Frame entry path；
- snapshot dependency metadata；
- published 和 pending 引用。

多个 Frame 可以共享相同 blob，duplicate 不产生文件级完整拷贝。

### 9.2 Run sandbox

Agent 不直接修改 source snapshot，也不共享 session 的单一可变 workspace 作为所有 Frame 的事实源。

accepted intent 落库后，CanvasGenerationService 针对每个 output 调用 ArtifactStore 创建 draft。这个过程由平台自动触发，不是 Agent 的 Bash 命令或 Canvas tool call：

```text
output.basedOn snapshot --\
                           -> draft overlay -> validated target snapshot -> target iframe src
blank base --------------/
```

iframe 只是 snapshot 的渲染器，永远不参与复制。不能使用 `cloneNode`、读取 `contentDocument.outerHTML` 或复制 iframe 运行时状态来创建新 Frame；这些方式会丢失源码结构、CSS/图片依赖、路由、构建配置和不可变 revision。

Draft 使用平台拥有的声明式 manifest：

```ts
interface DraftManifest {
  batchId: string
  outputKey: string
  targetFrameId: string
  baseSnapshotRevision?: string
  changedFiles: Record<string, string> // relative path -> blob hash
  deletedFiles: string[]
}
```

读取按 `changedFiles -> baseSnapshot -> not found` 解析。写入只产生新的 blob 和 overlay entry；未修改的 HTML、CSS、图片和字体继续引用原 blob。多个 output 使用独立 manifest，ArtifactStore 可以安全复用相同内容，但不能把一个 output 的可变目录共享给另一个 output。

如果 Agent SDK 的 Bash 或构建工具必须访问真实目录，由 ArtifactStore 在显式的 batch/target 临时目录中物化 draft。实现可以优先使用受支持文件系统的 reflink/clone，并回退为校验后的普通复制；禁止使用可能被原地写入并污染 source 的硬链接。物化策略是 ArtifactStore 内部优化，不进入 Agent prompt，也不改变 DraftManifest 语义。

Sandbox 权限规则：

- source 只读；
- target project 可写；
- Skill 和 design library 只读；
- 平台 metadata、其他 session、其他 batch 不可见；
- destructive 写入只影响 sandbox；
- Read/Glob/Grep 等只读发现不应被写权限策略误伤。

Agent 使用受范围限制的 Read/Edit/Write 修改 target sandbox。局部改动可以 Edit，完整重构可以 Write 整个文件，两者都只改变 draft overlay，不代表“复制 Frame”。Bash 只用于 target sandbox 内的安装、构建和测试，不得创建 Canvas target、复制 source artifact 或写入平台 metadata。

target Frame 创建后，有 `basedOn` 时可以暂时渲染同一个不可变 base snapshot 并覆盖 generating 状态；没有 `basedOn` 时显示 placeholder。校验后的 target snapshot 发布后，Web 使用新的 `frameId + snapshotRevision` URL 重载 iframe。需要中间预览时发布可回收的、内容寻址的 checkpoint snapshot，不直接暴露未校验 sandbox。

### 9.3 GC roots

GC 必须至少保留：

- 所有未归档 Frame 的 snapshot；
- trash 保留期内的 Frame；
- 运行中和 pending publication batch；
- turn/message attachment；
- PrototypeEdge 的 source/target；
- 当前 sandbox 所基于的 source revision。

GC 在成功、失败、中断和启动恢复时都运行，不能只依赖成功 publication。

## 10. Canvas 布局

Canvas 使用持久坐标，不再根据数组顺序每次重建 GalleryGrid。

布局算法由纯函数或专用 service 实现：

- 单 Frame：放在源 Frame 右侧；
- 多选：放在选择包围盒右侧；
- Section：复制 Section 边界和内部相对坐标；
- 无选择：放在当前 viewport 可见空白区域；
- 多页面首次生成：创建 Section 并使用稳定网格；
- 布局间距、Frame 最小尺寸和 Section padding 来自集中 Canvas layout tokens；
- 用户手工移动过的对象不被后续自动 fit 重新排列。

当前已支持：

- 单击选择，双击或 Enter 打开预览，避免“点击即预览”阻断多选；
- Shift/Cmd 多选；
- 框选；
- 移动端显式多选模式与退出入口；
- Frame/Section 拖动和坐标持久化；
- 聚焦选择；
- 键盘删除进入归档；
- duplicate、group、ungroup、Section 重命名；
- 上下文菜单与键盘快捷操作；
- durable CanvasOperation Undo/Redo；
- generation placeholder。

后续增强项是对齐/自动整理、Section 折叠、PrototypeEdge 演示模式，以及大规模 Frame 的截图缩略图和视口虚拟化。它们不改变 Frame、Section、CanvasOperation 和不可变 snapshot 的领域边界。

重构必须保留现有预览能力：desktop/tablet/mobile device mode、源代码查看、下载、刷新和新窗口打开。设备外壳只由预览层渲染一次；Skill 产物不得再次生成手机外壳。Frame 自身的 `deviceType` 决定默认预览模式，不能因为 Canvas 上同时展示多张移动稿就把它们包装进一张桌面网页。

## 11. HTTP、SSE 与投影

公开协议围绕完整 Frame projection，而不是增量猜测：

```text
canvas.frame.upsert
canvas.frame.remove
canvas.section.upsert
canvas.section.remove
canvas.prototype_edge.upsert
canvas.prototype_edge.remove
canvas.generation.upsert
canvas.generation.finish
```

每个 runtime event 保持：

```text
seq
sessionId
turnId?
generationId?
occurredAt
```

内容 URL 由 Server 生成并绑定 `frameId + snapshotRevision + entryPath`。SSE 不传输 HTML bytes。Bootstrap 和 live reducer 使用同一完整 projection schema。

Canvas move/rename/archive API 使用 request ID 保证幂等，并执行 session ownership 和 expected revision 校验，避免多标签页或迟到请求覆盖新状态。

## 12. 删除的旧能力

新链路稳定后直接删除：

- 用户侧 `CanvasPageRevision` 列表；
- revision restore HTTP API；
- “当前版本/历史版本”下拉菜单；
- 以 page route 触发完整项目目录替换；
- publication marker 与 turn 成功时间点绑定的用户版本语义；
- `workspace-${Date.now()}` 伪 revision；
- 用 `pageId` upsert 覆盖同业务页面旧设计稿的 reducer；
- 声称失败 checkpoint 一定不可见或历史必然有界的过期文档。

内部 content-addressed snapshot 保留，但不再作为主要产品交互。

## 13. 实施状态

下面保留原实施顺序，并按当前代码状态标记。`部分完成` 表示核心合同已落地，但其后的增强能力仍有独立工作量。

### Phase 1：合同和存储（部分完成）

1. 新增 Frame、Section、GenerationBatch、PrototypeEdge 和 attachment schema；
2. 重建 RuntimeStore tables/indexes；
3. 建立 Frame snapshot ArtifactStore；
4. 实现引用图和 GC；
5. 删除旧数据兼容入口，提供明确的本地数据重置说明。

### Phase 2：生成流水线（部分完成）

1. Turn admission 固定中性 Canvas attachment 并创建 `planning` batch；
2. PlatformTools 增加 `CanvasGenerationIntent` 声明合同；
3. CanvasGenerationService 实现确定性范围校验和 AskUserQuestion 确认续跑；
4. CanvasGenerationService 从 accepted intent 推导 create/fork/Section 操作并分配 target Frame 和布局；
5. 建立 run sandbox 与 output-to-target manifest；
6. Agent event 改为 target Frame identity；
7. 完成 publication、失败、中断和依赖 turn 终态；
8. 实现多选和 Section 连接重映射。

### Phase 3：Canvas UI（部分完成）

1. 已完成 Gallery reducer 到 Frame/Section projection 的替换；
2. 已完成持久坐标渲染和 Server-owned move；
3. 已完成单选、多选、框选、拖动、复制、归档、编组和对象级 Undo/Redo；
4. 已完成 Composer attachment；
5. 已完成 generation placeholder 与失败状态；
6. 已完成 Frame 实时预览、设备切换、源码、下载、刷新与新窗口；作者 HTML 的相对链接可通过
   sandbox bridge 切换到目标 done Frame，durable PrototypeEdge 的写入、可视化与复制重映射延后。

### Phase 4：清理与文档（持续）

1. 删除 revision/restore UI、API、Store 和测试；
2. 删除过期 prompt、Skill file-specs 和项目版本描述；
3. 重命名含义过载的 Host 边界；
4. 更新 architecture、session lifecycle、DesignProjectContract 和 Skill authoring 文档；
5. 输出浏览器问题记录和 STAR 复盘。

## 14. 测试与验收

### 14.1 Intent、状态和存储测试

- 单 Frame 复制生成不修改 source；
- 从旧 Frame 创建兄弟分支；
- Agent 能把选中 Frame 分别判定为 reference 或 output 的 `basedOn`；
- 单个输入能够按 intent 产生一到多个 output；
- 多选只 fork accepted intent 中被 `basedOn` 引用的 source，reference 不产生副本；
- `operation`、独立 `targets` 和 target ID 不属于 Agent intent 合同；
- Section 复制包含完整成员；
- 相对坐标保持；
- 内部 PrototypeEdge 重映射，外部 edge 保持；
- duplicate 复用 blob；
- “参考 A 修改 C”只为 C 创建 draft，A 不产生 target；
- 没有 `basedOn` 的 output 创建空白 draft，有 `basedOn` 的 output 复用对应 base snapshot；
- Agent 使用 Edit 或 Write 整个文件都只能改变 target overlay，source snapshot 字节保持不变；
- Bash 不能创建 target、复制 source artifact 或写入其他 draft；
- iframe 只切换 snapshot URL，不复制 DOM 或运行时状态；
- source 被归档后 result 仍可完成；
- shared assets 不污染旧 Frame；
- GC 不删除 live/pending/attachment 引用；
- 崩溃恢复/重启可对账 planning/awaiting_confirmation/accepted/generating/publishing/blocked batch。

### 14.2 Turn 和并发测试

- admission 原子写 message、attachment 和 planning batch，尚未写 target ID；
- accepted intent 原子写 intent、target ID 和 output-to-target manifest；
- intent 接受前不复制 Frame、不创建可写 target sandbox；
- 范围扩大只询问一次，确认响应可幂等续跑同一 batch；
- 唯一指名的未选中 Frame 可以被 Agent 用作 output 的 `basedOn`；
- 同名、模糊全量、跨项目和共享资源影响按确定性规则确认或拒绝；
- 相同 request ID 不重复创建 Frame；
- 两个 queued turn 固定同一个旧 source revision；
- 依赖 generating Frame 的 queued turn 只在 publication 后解析 revision；
- 生成期间改变选择不改变 target；
- A/B/A session 切换不串投影；
- skill 切换不清空 session；
- failure、stop、supersede 和 shutdown 不发布错误 Frame；
- stale Agent event 被 generation ownership fence 拒绝；
- CanvasOperation 不产生伪 user message；
- 下一轮动态上下文能看到相关 Canvas 选择与操作。

### 14.3 浏览器串行验收

1. 无选择生成一个开放式 8-9 页 App：先看到 batch planning，再按 Agent intent 动态出现 Frame，不预设一个固定页面占位；
2. 对同一首页连续执行“修改这个首页”和“参考这个首页新增搜索页”：分别验证 target 与 reference 判定、旧稿分叉和 source 不变；
3. 多选首页、搜索、详情，要求“参考首页，把搜索和详情统一为暗色”：只复制两个 target；随后用“修改所有相关页面”验证模糊范围只确认一次；
4. 分别选中 Section 和 Section 内单个 Frame 执行修改：只有前者复制整组，并验证内部 PrototypeEdge 指向副本；
5. 针对 generating Frame 提交依赖指令，并串行执行 stop、session/Skill 切换、SSE 重连和技术重试：验证依赖 revision、原 batch/target 复用和投影隔离。

2026-08-05 的补充复杂回归已覆盖 17 个 done Frame、2 个 Section：已有 Section 定向追加没有
复制原成员；“参考 A 修改 C”只派生 C；Canvas 多选、编组、复制、归档、Undo/Redo 和键盘微移持久化
通过；五页移动 App hard reload 后保持完整，正文链接和底部导航均能在全屏预览中切换 Frame。
Chrome DevTools 对缩放 iframe 的语义 click 存在坐标偏移，本轮以真实 event target 和键盘激活复核，
避免把测试 harness 误差当作 Host 缺陷。版本标签使用包含 archived ancestor 的完整 lineage 计算；
归档 V1 时可见 child 仍保持 V2，Undo 后编号不跳变。

每个任务完成后检查：

- Canvas DOM 与坐标；
- Frame/Section/selection 投影；
- user message attachment；
- Agent 声明的 intent、平台推导操作、scope decision 和可能的确认响应；
- turn/generation ownership；
- ArtifactStore manifest 和 blob 引用；
- PrototypeEdge；
- SSE cursor；
- Console error/warn；
- 刷新后的 bootstrap 等价性。

## 15. 风险与约束

| 风险 | 处理 |
| --- | --- |
| Canvas Frame 数量持续增长 | Section、归档、聚焦选择、虚拟化；不通过覆盖旧稿规避 |
| 多 Frame iframe 带来性能压力 | 缩略图/截图优先，视口内才挂载 live iframe |
| 共享资源导致旧稿变化 | 不可变 snapshot + copy-on-write sandbox |
| 物化 sandbox 使用硬链接污染 source | 禁止可写 hardlink；优先 reflink/clone，回退为校验后的普通复制 |
| Agent 对 reference、basedOn 或输出数量理解错误 | Agent 声明结构化 intent；平台按确定性 scope policy 授权，歧义或扩大范围才 AskUserQuestion |
| 重试制造重复稿件 | request ID 和 GenerationBatch 幂等 |
| 迟到 Agent event 覆盖新对象 | session/turn/generation/frame 四级 ownership fence |
| Frame 删除破坏 lineage 或链接 | 先归档，引用图约束物理 GC |
| 自动布局覆盖用户整理 | 坐标持久化，自动布局只作用于新目标 |
| 把 Figma 当作完整需求 | 只借鉴对象选择和空间组织，不建设矢量编辑器 |

## 16. 完成标准

满足以下条件才算完成重构：

1. 同一个业务页面可以在 Canvas 同时存在多个 Frame；
2. 所有 Agent 内容修改都生成新 Frame，source bytes 和 projection 不变化；
3. 单选、多选和 Section 的复制范围完全由 accepted `CanvasGenerationIntent` 中的来源关系决定，Canvas 选择本身不自动触发复制；
4. 原型连接复制规则确定且可测试；
5. Frame 预览使用不可变 snapshot，旧稿不会被共享资源污染；
6. user message、turn、中性 Canvas attachment、Agent intent、平台推导操作、授权结果、generation batch 和 target Frame 可追溯；
7. 失败、中断、重试、session 切换和服务重启不产生串写或重复稿件；
8. 用户不再依赖项目版本下拉框和破坏性 restore；
9. 旧 revision 方案、过期提示词和重复职责代码已经删除；
10. 复杂浏览器验收通过，实际问题单独记录并闭环。
