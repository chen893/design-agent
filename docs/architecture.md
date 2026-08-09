# Design Agent 当前架构

> 状态：Canvas Frame 非破坏性生成架构，2026-08-05
>
> 运行时复盘：[`agent-runtime-technical-design.md`](./agent-runtime-technical-design.md)
>
> Canvas 决策与范围：[`canvas-frame-editing-refactor-plan.md`](./canvas-frame-editing-refactor-plan.md)

## 1. 架构结论

Design Agent 是本地、单 Server 进程的设计生成应用。当前架构有四个权威边界：

| 权威 | 负责 | 不负责 |
| --- | --- | --- |
| SQLite `RuntimeStore` | session、turn、message、Question、Canvas metadata、event cursor、恢复状态 | HTML/CSS/图片 bytes、Provider transcript |
| Canvas Artifact Store | 不可变项目快照、内容寻址 blob、发布与 draft 物化 | 用户命令、运行调度、UI 选择 |
| Claude Agent SDK | 推理、Provider conversation、工具循环 | 平台授权、target 分配、turn 最终提交 |
| Web projection | bootstrap + SSE 渲染、Canvas 选择、用户命令 | 猜测后端状态、直接修改 workspace |

关键产品规则是：

> Agent 解释用户语义并声明结果；平台验证范围、分配隔离 target 并物化源快照。Agent 发起的内容变更永远新增 Frame，不覆盖源 Frame。

当前没有生产用户和历史数据兼容要求。RuntimeStore 只接受 schema v6，不保留旧 `CanvasPage`、项目版本菜单、restore API 或 `create_design_project` Agent tool。

## 2. 模块与依赖

```text
packages/web
  | typed HTTP + cursor SSE
  v
packages/server
  | RuntimeStore / RunCoordinator / CanvasGenerationService
  | CanvasArtifactStore / routes / EventHub
  v
packages/agent-core -----------------> Claude Agent SDK
  | stable prompt / tools / permission policy / scanner
  v
packages/shared

skills/                     bundled Design Skills
assets/design-libraries/    bundled read-only design libraries
.data/                      SQLite, workspaces, snapshots, user Skills
```

依赖约束：

- `web -> shared`；浏览器不导入 SDK、SQLite 或 Node 文件 API；
- `server -> agent-core + shared`；持久化、调度、Canvas 物化只在 Server；
- `agent-core -> shared + Claude Agent SDK`；Agent Core 不依赖 Express/RuntimeStore；
- `shared` 只提供跨边界 schema、类型和纯函数。

## 3. 持久化与数据布局

RuntimeStore 使用 Node 内置 `node:sqlite`，启用 WAL、外键、短事务和单 data-root owner lock。schema v6 包含：

| 表 | 职责 |
| --- | --- |
| `sessions` | 会话设置与公开投影来源 |
| `turns` | typed intent、FIFO、Provider identity、终态、恢复策略 |
| `messages` | 浏览器 user/assistant message projection |
| `message_part_chunks` | 流式 text/reasoning 追加片段 |
| `tool_errors` | 稳定、脱敏的工具错误投影 |
| `questions` | durable AskUserQuestion 生命周期 |
| `canvas_sections` | Canvas 空间分组 metadata |
| `generation_batches` | planning、intent、targets、依赖与终态 |
| `canvas_frames` | Frame 身份、lineage、坐标、状态与 snapshot URL |
| `canvas_operations` | 可逆 Canvas projection patch、顺序与 applied/undone 状态 |
| `canvas_operation_requests` | mutation/history request 幂等结果 |
| `events` | session-local 单调序号与 SSE replay |

文件布局：

```text
$DATA_ROOT/
├── runtime.sqlite
├── runtime-owner.lock
├── sessions/{session-id}/
│   ├── workspace/
│   │   └── draft-{generation-key}-{output-index}/
│   │       ├── {project-id}.design
│   │       ├── assets/
│   │       └── pages/{slug}.html
│   └── canvas-revisions/
│       ├── blobs/{sha256}
│       ├── projects/{project-key}/{revision}.json
│       ├── pages/{page-key}/{revision}.json
│       ├── publications/{turn-id}.json
│       └── published/{project-key}/{revision}
├── design-skills/{skill-id}/
└── runtime-skill-contexts/{skill-id}-{sha256}/
```

SQLite 是 durable control plane；HTML、CSS、JS、图片、字体和 `.design` 仍是文件。不可变 snapshot bytes 由内容寻址文件仓保存，不能进入 event、SSE 或 message JSON。

## 4. Canvas 领域模型

### 4.1 Frame

`CanvasFrame` 是一张具体设计稿，不是“业务页面当前版本”。核心字段：

- `frameId`：Canvas 对象 UUID；
- `logicalPageId`：业务页面身份，例如 `home`；
- `parentFrameId` + `baseSnapshotRevision`：派生来源；
- `generationId`：所属生成批次；
- `projectId/path`：隔离 target 的内部文件位置；
- `x/y/width/height`：统一 Canvas 空间坐标；
- `status`：`generating | done | incomplete | error | archived`；
- done Frame 固定 `snapshotRevision + contentUrl`。

同一 `logicalPageId` 可以同时存在多个 Frame。UI 不维护隐藏的“当前版本”，也不通过下拉菜单切换 v1/v2/v3。

### 4.2 Section

`CanvasSection` 只保存空间边界和标题。成员关系由 Frame 的 `sectionId` 表达。Section attachment 在发送时冻结完整 done 成员的 `frameId + snapshotRevision`；平台同时验证成员数量、身份、revision 与 Section 归属，不能用同一 sectionId 替换为子集。

### 4.3 GenerationBatch

一次 design turn admission 会创建一个 `planning` GenerationBatch，但不会预猜输出数量或创建 Frame。Agent 调用 `declare_canvas_generation_intent` 后，平台才原子分配 targets、Frames 和 Sections。

状态：

```text
planning -> awaiting_confirmation -> accepted -> generating -> publishing
   |                                      |                         |
   +--------------------------------------+-------------------------+
                                          v
                         succeeded | failed | interrupted | blocked
```

技术重试复用原 `generationId`、target Frame ID、project path 和已有草稿。完整 target 保留，缺失 target 自动重建；符号链接、非普通目录或与 manifest 冲突的 target fail closed，平台不删除可疑路径。

## 5. 用户指令主链路

```text
Web sends { requestId, typed intent, Canvas attachments }
  -> RuntimeStore transaction persists turn + user message + planning batch + events
  -> RunCoordinator claims the FIFO turn
  -> dynamic Canvas context is appended to this user turn
  -> Agent declares CanvasGenerationIntent
  -> CanvasGenerationService validates scope and immutable source revisions
  -> ambiguous expansion opens a Host-generated confirmation question
  -> platform allocates isolated targets and materializes blank/basedOn drafts
  -> accepted target paths become the only Write/Edit roots
  -> Agent reads sources, edits targets, validates Host Contract
  -> scanner emits internal canvas.page_generated evidence
  -> Artifact Store captures immutable project bytes
  -> RuntimeStore maps the event only to an owned target Frame
  -> Frame becomes done with snapshot-pinned contentUrl
  -> turn finalization settles remaining targets and the GenerationBatch
  -> Web applies cursor-ordered Frame/Section/Generation events
```

`canvas.page_generating/generated` 只存在于 Agent scanner -> Server 内部边界。浏览器合同只包含：

- `canvas.frame.upsert/remove`；
- `canvas.section.upsert/remove`；
- `canvas.generation.upsert`。

## 6. Intent 与授权

`CanvasGenerationIntent` 描述期望结果，而不是文件操作命令：

```ts
interface CanvasGenerationIntent {
  references: Array<{ frameId: string; snapshotRevision: string }>
  outputs: Array<{
    key: string
    basedOn?: { frameId: string; snapshotRevision: string }
    logicalPageId: string
    title: string
    groupKey?: string
    deviceType?: 'desktop' | 'tablet' | 'mobile' | 'freeSize'
    previewFrame?: 'host' | 'none'
  }>
  groups?: Array<{
    key: string
    title: string
    basedOnSection?: { sectionId: string; members: FrameRef[] }
  }>
}
```

平台验证：

- key 唯一、group 引用有效；
- reference 与 basedOn 角色不重叠；
- Frame 必须 done，revision 必须精确匹配；
- Section derivation 必须完整且恰好覆盖每个冻结成员一次；
- selected attachment 是中性上下文，不自动变为 edit target；
- 未选择且无法从用户原文唯一定位的 source 需要确认；
- 多个内部隔离 project 可以在同一 batch 中派生，因为每个 output 有独立写根。

示例“参考 A 修改 C”：A 进入 `references`，C 进入 output 的 `basedOn`，平台只为 C 创建 child Frame。

## 7. Prompt、Skill 与 Provider Cache

稳定 system prompt 只包含跨任务不变的运行规则、工具顺序、权限和完成条件。它不包含：

- 当前 Skill 正文或安装路径；
- 当前设计库；
- Canvas Frame 列表；
- workspace 绝对路径；
- 要求 Agent 搜索仓库文档的指令。

Skill 主指令由 Host 直接加入当前用户轮次的 `<platform_task_context>`；Canvas selection 也作为当前轮次动态 context 注入。相同 Provider conversation 内使用内容 SHA-256 identity 去重 Skill context，切换 Skill 不改 system prompt。`design -> design` 继续 session；只有 `design <-> skill_authoring` 或明确 `restart_with_context` 才新建 Provider conversation。

## 8. 权限边界

工具暴露与每次调用授权是两个层次：

| 能力 | 当前策略 |
| --- | --- |
| Read/Grep/Glob | workspace、selected Skill view、显式设计库内自动批准，仍做 lexical/realpath/symlink 检查 |
| Write/Edit | intent 接受前无 workspace 写根；接受后只允许 target HTML 和 target `assets/` |
| source Frame | 可读，不可写；basedOn 从不可变 Artifact Store 物化 |
| `.design` / Host assets | Host-owned，Agent 不可修改 |
| Bash/进程执行 | 不暴露 |
| AskUserQuestion | 进入 durable Host question lifecycle |
| Host tools | design: intent + validation；skill authoring: install |

mandatory `PreToolUse` 对所有工具调用执行同一纯策略；`canUseTool` 复用该策略完成合法调用的无交互批准。不能用 SDK `allowedTools` 绕过这一授权路径。

## 9. 快照、预览与不可变性

项目 revision 是排序后的 `relativePath + fileDigest` 集合 SHA-256。Artifact Store 首次看到某项目 revision 时保存 project metadata 和去重 blobs；同 revision 的后续页面只补 page metadata。

成功 turn 使用 publication manifest 跨越 SQLite 与文件仓：

```text
capture immutable bytes
  -> prepare publications/{turn-id}.json
  -> commit succeeded turn in SQLite
  -> publish markers and GC
```

预览 route 必须同时匹配 `sessionId + frameId + snapshotRevision`，并确认 Frame 当前为 done 且拥有该 revision。浏览器不能用任意 project/revision 读取历史 bytes。iframe 使用 sandbox；Canvas thumbnail 不绘制设备壳，全屏预览按 `deviceType + previewFrame` 由 Host 绘制一次。

## 10. 会话、依赖与恢复

Frame/Section 选择在发送瞬间冻结为 user message attachment。输入框上方显示将要发送的选择，发送后 message projection 回显 attachment；不再把路径序列化进富文本 chip。

若用户选择仍在 generating 的 Frame，attachment 保存 `producingGenerationId`，后继 turn 排队。claim 前：

- producer 成功：替换为固定 `snapshotRevision`；
- producer 失败/中断：GenerationBatch 进入 `blocked`，不启动模型；
- 不允许读取前序 sandbox 的半成品作为隐式 source。

Provider failure 的 typed recover turn 复用原 GenerationBatch；新用户设计指令才创建新批次和新 Frame。

## 11. Web 投影

Bootstrap：

```text
GET /api/sessions/:id/bootstrap
  -> session, turns, messages, pendingQuestion,
     canvasFrames, canvasSections, canvasGenerations, cursor
```

Web 从 cursor 订阅 SSE，只应用当前 session 且连续的 event。cursor 过期、超前或非法时通过 `stream.reset` 完整 bootstrap，不合并猜测状态。

Canvas 当前支持：单选、Shift/Cmd/Ctrl 多选、移动端显式多选、框选、Section 选择、平移、2% 到 400% 缩放、fit/聚焦选择、Frame/Section 拖拽、键盘微调、复制、归档、编组/取消编组、Section 重命名、右键菜单和对象级 Undo/Redo。每个 Frame 使用实际设计尺寸和 live iframe；双击/Enter 打开的交互预览保留 desktop/tablet/mobile 切换、源码、下载、刷新与新窗口能力。

Canvas mutation 由 Server 拥有。Web 提交带 `updatedAt` 的对象引用和 UUID request ID；RuntimeStore 在同一事务中校验 session ownership、对象新鲜度和命令语义，保存 before/after patch 并发出 Frame/Section event。Undo/Redo 只有在当前投影仍匹配预期 patch 时才执行，避免覆盖后续 Agent 或浏览器操作。

## 12. 已知边界

已实现的第一阶段不等于完整 Figma。以下仍是后续工作：

- `PrototypeEdge` 和演示模式；
- 自动对齐/整理、Section 折叠和独立归档箱；
- 大规模 Canvas iframe 虚拟化或截图缩略图；
- 多 Server、多租户、远程对象存储；
- Artifact Store 文件名 `canvas-revisions.ts` 的纯命名迁移。

这些能力不能通过恢复旧 Page/version/restore 模型实现。
