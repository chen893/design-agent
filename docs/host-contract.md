# Host Contract：Canvas 生成与项目交付

本文定义平台、Agent、Design Skill 和产物之间的当前合同。公开 schema 以 `packages/shared/src/host-contract.ts` 与 `canvas.ts` 为准；确定性校验和物化实现位于 `packages/agent-core` 与 `packages/server`。

## 1. 责任边界

| 层 | 拥有 | 不拥有 |
| --- | --- | --- |
| Server Runtime | intent admission、scope policy、target/Frame/Section 分配、snapshot 物化、GenerationBatch | 视觉判断、页面内容 |
| Host | `.design`、project scaffold、Skill project assets、结构校验、completion evidence | 用户语义、风格选择 |
| Agent | references/basedOn/output 语义、授权 target 中的 HTML 和 assets | target ID、源稿复制、`.design`、权限策略 |
| Design Skill | 设计方法、领域资料、质量标准、声明式 project assets | 平台目录、工具协议、事件和恢复 |

项目创建和 basedOn 复制是平台内部能力，不是 Agent tool。Agent 不调用 Bash，也不通过整文件 Write 模拟复制或修改源 Frame。

## 2. Host Tools

| Agent task kind | 工具 | 作用 |
| --- | --- | --- |
| `design` | `mcp__host__declare_canvas_generation_intent` | 声明 references、outputs 和 groups；平台校验并返回唯一可写 manifest |
| `design` | `mcp__host__validate_host_contract` | 一次校验本轮全部 target project 的结构和 readiness |
| `skill_authoring` | `mcp__host__install_design_skill` | 原子安装声明式用户 Skill bundle |

工具通过进程内 SDK MCP server 注册，但仍受统一 tool allowlist、`PreToolUse` 和 `canUseTool` 策略约束。task kind 未暴露的工具、未知工具和越权调用必须拒绝。

## 3. CanvasGenerationIntent

Agent 在任何 design Write/Edit 或生图前声明一次 intent：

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
    title?: string
    basedOnSection?: {
      sectionId: string
      members: Array<{ frameId: string; snapshotRevision: string }>
    }
    targetSectionId?: string
  }>
}
```

角色语义：

- `references`：只读灵感或内容参考，不产生 child Frame。
- `outputs[].basedOn`：必须派生的源 snapshot；修改、优化、变体和新版本都使用它，并保留源 `logicalPageId`。
- 无 `basedOn` output：真正新增的业务页面。
- `basedOnSection`：冻结完整 Section 并为每个 member 生成对应 child。
- `targetSectionId`：仅把新 outputs 加入现有 Section，不复制或移动已有成员，且不能与 `basedOnSection` 同时使用。
- `group.title`：创建新 Section 时必需；写入现有 target Section 时省略。

Agent 不提交 workspace 绝对路径、target project/frame ID、复制/移动操作、shell 命令或 approval 布尔值。

## 4. Intent 校验与确认

平台在 accepted 前验证：

- output/group key 唯一，groupKey 引用有效，空 group 不允许；
- Frame 属于当前 session、状态为 done，revision 精确匹配；
- basedOn 的 `logicalPageId` 与 source 一致；
- Section snapshot 完整覆盖全部未归档 done members，且每个成员恰好派生一次；
- `targetSectionId` 属于当前 session，且用户已选择该 Section 或原文能唯一表达范围；
- selected Canvas attachment 只是中性上下文，不自动升级为 edit target；
- 未选择且无法从用户原文唯一定位的 source/scope 进入确认，而不是猜测扩大授权。

Agent 重复把 byte-identical basedOn source 放入 references 时，Server 会移除该冗余 reference；revision 冲突仍拒绝。

结果联合：

```ts
type CanvasGenerationDeclarationResult =
  | { status: 'accepted'; manifest: CanvasGenerationManifest }
  | { status: 'confirmation_required'; reason: string }
  | { status: 'rejected'; reason: string }
```

`confirmation_required` 由 RunCoordinator 打开 Host 生成的问题。用户确认后，Server 以内部 approval 重放同一 intent；该能力不出现在 Agent schema。首个 accepted intent 的 digest 和 identities 不可替换。

## 5. Target 分配与物化

intent accepted 的 transaction 固定 generation、targets、新 Frame、新 Section 和公开事件。每个 output 当前使用独立 target project：

```text
workspace/
└── draft-{generation-key}-{output-index}/
    ├── draft-{generation-key}-{output-index}.design
    ├── assets/
    └── pages/{logical-page-slug}.html
```

这个 project 是内部写隔离单元，不是用户版本概念。

### Blank output

Host 在 staging 中创建 `.design`、HTML skeleton、assets 目录和当前 Skill 声明的 project assets，再原子 rename 到 manifest target。

### basedOn output

Host 从 Artifact Store 的 `frameId + snapshotRevision` 物化：

1. 验证 source Frame、page/project metadata 和 blob digest。
2. 复制该页面和项目非页面依赖，不复制其它 HTML 页面。
3. 重写 target project name、page ID/title/htmlSrc 与 basename。
4. 原子 rename 为 target project。
5. 安装当前 Skill 的 Host-owned project assets。
6. 确认实际目录、`.design` 和 HTML 与 manifest 完全一致。

源 workspace 不参与复制；源 Frame projection 和 snapshot bytes 始终不变。

## 6. `.design` 最小合同

一个 target project 必须满足：

```text
{projectId}/
├── {projectId}.design
├── assets/
└── pages/
    └── {slug}.html
```

`.design` 是 JSON，Host 消费的最小字段：

| 字段 | 规则 |
| --- | --- |
| `data[]` | 至少包含一个 `type: page` 节点 |
| page.`id` | 等于 `page-{slug}` |
| page.`devMetadata.htmlSrc` | `pages/{slug}.html` |
| page.`devMetadata.preview.deviceType` | 可覆盖 project device |
| page.`devMetadata.preview.frame` | `host` 或 `none` |
| `config.deviceType` | `desktop | tablet | mobile | freeSize` |
| `config.projectName` | 可选显示名 |

Host schema 对 Skill 扩展字段 passthrough，但要求项目目录、`.design` 和 htmlSrc 都是 project 内的普通文件；绝对路径、遍历和 symlink escape 必须拒绝。

`.design` 由 Host 拥有。Agent 在首次修改前读取精确 target HTML，且只能修改 manifest 授权的 HTML 与 `assets/`；不能修改 `.design`、源 project 或 project assets。

## 7. Readiness 与 Completion Gate

`validate_host_contract` 对本轮全部 projects 检查：

- project、`pages/` 和正确 basename 的 `.design` 存在；
- `.design` JSON 和最小 Host shape 有效；
- page ID、htmlSrc 和文件 containment 一致；
- page ID 无重复；
- HTML 有可展示正文或有效内容/交互节点。

结构错误使 tool 失败；empty/skeleton HTML 在 report 中是 warning，便于 Agent 继续修改。但 SDK 报告成功前，`HostCompletionGate` 要求最新 workspace mutation 之后的每个 target 都已通过结构校验，且所有 page 都 ready。否则平台把 run 终止为 `completion_incomplete`，不能接受模型的口头“完成”。

Skill authoring 的 completion gate 则要求安装工具实际成功。

## 8. Scanner 与生成证据

Workspace scanner 只扫描 Host 可发现的 project 和当前 manifest 的 publishable paths，并应用文件数量、单文件、项目和 HTML 总量限制。

它根据落盘 bytes 产生内部 Agent event：

- `canvas.page_generating`：结构存在但 HTML 尚未 ready。
- `canvas.page_generated`：HTML ready，携带 project content revision。

basedOn target 的初始物化 revision 会被记录为 baseline，不算 Agent 新输出。只有后续 project revision 才能产生完成证据。

这些事件只存在于 Agent Core 到 Server 的内部边界。Server 只把事件映射到当前 generation manifest 中拥有的 Frame；未分配 discovery 不得创建公开 Canvas 对象。

## 9. Artifact Store 与预览

Project revision 是有界、排序后的项目文件及 digest 计算出的 SHA-256。Artifact Store 保存内容寻址 blobs、project/page metadata 和 publication marker，并在读取时重新校验 digest。

成功 turn 的跨存储顺序：

```text
capture immutable bytes
  -> prepare publication manifest
  -> finalize SQLite turn/generation/Frame
  -> commit published markers
```

启动 reconciliation 根据 turn 是否 succeeded 决定提交或丢弃遗留 publication。预览 route 只允许读取当前 session 中 `done` Frame 精确匹配的 `snapshotRevision`，并继续应用 path、文件类型和 HTML navigation policy。

`previewFrame: host` 表示 Host 绘制设备/浏览器外壳，页面 HTML 只实现 viewport 内容；`none` 表示页面自己拥有展示外壳。两者不能重复绘制。

## 10. 技术恢复与失败

同一 generation 的 recover 会复用 intent digest、manifest、Frame IDs 和 paths：

- 完整 target 保留。
- 缺失 target 可按原 manifest 重建。
- symlink、非目录、合同文件缺失或 manifest 冲突时失败关闭并保留现场。
- 未完成 Frame 重新进入 generating；done Frame 不回退。

用户提出新的设计修改不是技术恢复，必须创建新 GenerationBatch 和新 Frame。

## 11. Canvas 对象操作不属于 Host 生成

移动、复制、归档、编组、取消编组、Section 重命名和 undo/redo 是 Server 拥有的 `CanvasOperation`。它们不调用 Agent、不修改 HTML、不创建 GenerationBatch，也不改变 Provider continuation。其并发与历史语义见 [`session-lifecycle.md`](./session-lifecycle.md)。

## 12. 必须保持的不变量

1. intent accepted 前不存在 design 写根。
2. Agent 只修改平台分配的新 target，不原地覆盖 source Frame。
3. source revision 在 intent、物化、capture 和预览中完全一致。
4. `.design`、project assets、target identity 和复制流程由 Host 拥有。
5. Scanner evidence 不能越过 generation/target ownership 创建 Frame。
6. 模型成功文本不能替代 deterministic Host validation。
7. 所有路径在词法和 realpath 层都必须 containment，symlink 视为逃逸边界。
