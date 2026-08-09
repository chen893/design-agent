# Host Contract：Canvas 生成与项目交付合同

> 状态：当前合同，2026-08-05
>
> Canvas 方案：[`canvas-frame-editing-refactor-plan.md`](./canvas-frame-editing-refactor-plan.md)

## 1. 责任边界

| 层 | 拥有 | 不拥有 |
| --- | --- | --- |
| Server / Runtime | intent admission、scope policy、target 分配、快照物化、GenerationBatch | 视觉判断、页面内容 |
| Host | `.design`、项目骨架、Skill project assets、结构校验 | 用户语义、风格选择 |
| Agent | references/basedOn/output 语义，授权 target 内 HTML/CSS/JS | target ID、复制命令、源 Frame 写入 |
| Design Skill | 设计方法、references、质量标准、声明式 project assets | 平台目录、权限、事件和版本策略 |

项目创建和源稿复制是平台行为。Agent 不调用 Bash，不调用 `create_design_project`，也不通过整文件 Write 自行模拟复制。

## 2. Host Tools

| 工具 | task kind | 作用 |
| --- | --- | --- |
| `mcp__host__declare_canvas_generation_intent` | `design` | 声明 references/outputs/groups；平台校验并返回唯一可写 manifest |
| `mcp__host__validate_host_contract` | `design` | 校验 target project、`.design`、页面登记和 HTML readiness |
| `mcp__host__install_design_skill` | `skill_authoring` | 原子安装声明式用户 Skill bundle |

Host tools 使用 Claude Agent SDK `tool()` 与进程内 `createSdkMcpServer()` 注册。task kind 决定工具是否存在，未知或越权工具由统一权限策略拒绝。

## 3. Intent 协议

Agent 在任何 design Write/Edit 前调用一次 intent tool：

```json
{
  "references": [
    { "frameId": "...", "snapshotRevision": "sha256" }
  ],
  "outputs": [
    {
      "key": "search-variant",
      "basedOn": { "frameId": "...", "snapshotRevision": "sha256" },
      "logicalPageId": "search",
      "title": "搜索页新版",
      "deviceType": "mobile",
      "previewFrame": "host"
    }
  ],
  "groups": []
}
```

Agent 声明期望结果，不提交：

- workspace 绝对路径；
- target project/frame ID；
- `duplicate/copy/move/delete` 操作符；
- shell 命令；
- 模型自评 confidence 或“已获授权”布尔值。

返回值：

```ts
type Result =
  | { status: 'accepted'; manifest: { generationId: string; targets: Target[] } }
  | { status: 'confirmation_required'; reason: string }
  | { status: 'rejected'; reason: string }
```

`confirmation_required` 由 RunCoordinator 打开 Host 生成的范围问题。用户确认后，Server 以内部参数重放同一 intent；Agent 不能自行伪造 approval。

## 4. Target 分配与物化

intent 接受时，RuntimeStore 在一个 SQLite transaction 中：

1. 固定 intent digest；
2. 分配 target Frame UUID 和隔离 project ID；
3. 创建 `generating` Frame；
4. 计算新 Frame/Section 坐标；
5. 保存 manifest 并发出 Frame/Section/Generation events。

每个 output 当前分配独立 target project：

```text
workspace/
└── draft-{generation-key}-{index}/
    ├── draft-{generation-key}-{index}.design
    ├── assets/
    └── pages/{logical-page-slug}.html
```

该 project 是内部写隔离单元，不是用户版本或 Canvas 页面身份。同一 GenerationBatch 可以包含来自不同内部 project 的 source Frame；各 output 的写根互不重叠。

### Blank output

平台通过 `createDesignProject()` 内部 API 原子创建 `.design`、空 HTML skeleton 和当前 Skill 声明的 project assets。Agent 只收到生成后的 target path，并遵守 read-before-write。

### basedOn output

平台从 `sourcePageId + sourceRevision` 指向的 Artifact Store snapshot 创建 staging：

1. 验证 revision、project/page metadata 和 blob digest；
2. 复制该页面与非页面依赖，不复制其它 HTML 页面；
3. 重写 target `.design` 的 project name、page node title 与 basename；
4. 原子 rename 为 target project；
5. 安装当前 Skill 的 Host-owned project assets；
6. 验证 materialized path 与 manifest 完全一致。

源 workspace 不参与复制，源 Frame bytes 和 projection 始终不变。

## 5. `.design` 合同

`.design` 由 Host 创建和维护，Agent Write/Edit 永远拒绝。最小 schema：

| 字段 | 规则 |
| --- | --- |
| `config.deviceType` | `desktop | tablet | mobile | freeSize` |
| `config.projectName` | target 显示标题 |
| `data[]` node | `type === "page"` |
| page.`id` | 等于 `pageIdFromSlug(slug)` |
| page.`devMetadata.htmlSrc` | `pages/{slug}.html` |
| page.`devMetadata.preview.deviceType` | 可覆盖项目设备 |
| page.`devMetadata.preview.frame` | `host | none` |

示例：

```json
{
  "data": [{
    "id": "page-home",
    "type": "page",
    "title": "首页",
    "devMetadata": {
      "htmlSrc": "pages/home.html",
      "preview": { "deviceType": "mobile", "frame": "host" },
      "interactions": []
    }
  }],
  "config": {
    "autoLayout": true,
    "deviceType": "mobile",
    "projectName": "首页"
  }
}
```

产品页 HTML 只实现视口内容。`preview.frame=host` 时设备壳只由 Host 绘制一次；方向板、展示板或自带 mockup 的内容使用 `freeSize + none`。

## 6. Agent 写权限

intent 接受前，design task 对 workspace 没有 Write/Edit 根。接受后，权限层只打开：

```text
{target.path}
{target.projectId}/assets/
```

对所有 source project、其它 target、`.design`、Host-owned project assets、runtime metadata 和仓库文件的写入均拒绝。Read/Grep/Glob 仍可在授权 read roots 内无人工确认执行，但每次调用都检查真实路径、符号链接和 containment。

## 7. HTML readiness 与完成证据

注册页面必须是 bounded regular file。空文件、空 `<main>` 和明显 skeleton 不能作为最终交付。

`validate_host_contract` 一次接收本轮全部 target `projectId`：

- 结构错误：`ok=false`，MCP tool `isError=true`；
- 迭代中的 `HTML_NOT_READY` 可作为 warning；
- target path、page node、device/frame metadata 与资源路径必须一致。

HostCompletionGate 记录：

- accepted intent 后的平台 project mutation；
- Agent 的最新 workspace mutation；
- 每个 target project 的最新 Host validation；
- scanner 提供的 ready HTML evidence。

SDK 返回 success 但最新 mutation 后没有有效交付证据时，平台将本轮归为 `completion_incomplete`，不能仅凭 Agent 文本宣布成功。

## 8. Scanner 与内部事件

Workspace scanner 只读取 `.design` 注册页面，并受项目数、文件数、单文件 bytes、总 bytes、路径与 symlink 限制。它发出内部事件：

```text
canvas.page_generating
canvas.page_generated { pageId, path, title, revision, deviceType, previewFrame }
```

Server 只接受命中本轮 manifest target path 的事件，并映射到对应 Frame。未分配页面不会凭 scanner discovery 创建 Canvas 对象。迟到事件必须同时通过 session、turn、generation、frame/path ownership。

## 9. Artifact Store

Artifact Store 使用完整项目 SHA-256 snapshot 与内容寻址 blobs：

```text
blobs/{digest}
projects/{project}/{revision}.json
pages/{page}/{revision}.json
publications/{turn}.json
published/{project}/{revision}
```

Frame `contentUrl` 绑定 `frameId + snapshotRevision + project-relative path`。HTTP route 先读取 RuntimeStore 中的 done Frame，再访问 Artifact Store；任意 revision 枚举、历史列表和 restore API 均不存在。

## 10. 重试与故障

- Provider/工具技术失败：typed recover turn 复用原 GenerationBatch 与 targets；
- 已存在且结构完整的 target project 保留，不覆盖草稿；
- 缺失 target project 从 manifest 重新物化；
- project 为 symlink、普通文件、缺 `.design` 或缺 manifest HTML 时拒绝，不自动删除；
- 物化失败时内部日志记录具体原因，用户只看到“设计稿准备失败，请重试当前任务”；
- 新用户设计指令始终创建新的 GenerationBatch 和 Frame。

## 11. Canvas 对象命令

Frame/Section 的空间和组织操作不经过 Agent，也不伪造成 user message。Web 只提交结构化 `move | duplicate | archive | group | ungroup | rename_section` command；Server 校验 session ownership、对象 `updatedAt` 与命令范围，再原子写入 Canvas projection 和 durable before/after patch。

每个 mutation 和 undo/redo request 使用 UUID request ID 幂等。Undo/Redo 在应用前比较当前对象与历史 patch 的 expected projection；若对象已被后续操作或 Agent event 更新，返回冲突，不覆盖新状态。Section move 同步移动成员，Section duplicate 保留成员相对布局，archive 保留 snapshot bytes 并可由 undo 恢复。

## 12. 预览内页面导航

多 Frame 原型可以继续使用普通相对 `<a href>`。Server 只在 `Sec-Fetch-Dest: iframe` 的 HTML
响应中注入导航桥接，源码查看、下载和普通 document 请求保持作者原文。桥接只拦截未被处理的主键、
无修饰键、`target=_self` 的 workspace-relative link；hash、query-only、download、外部 scheme 和
新窗口链接保留浏览器默认语义。

iframe 向父窗口发送 bounded message：

```json
{
  "type": "design-agent.preview-navigation",
  "requestId": "...",
  "frameId": "...",
  "revision": "sha256",
  "href": "../../draft-target/pages/detail.html"
}
```

Web 必须同时验证 `event.source`、strict schema、当前 source Frame ID 和 snapshot revision；随后用
synthetic workspace origin 解析路径，只在当前 session 的 done Frames 中选择目标。若存在相同 path，
选择最新 projection。Host 返回带同一 request ID 的 ACK；未找到目标或 ACK 超时，iframe 恢复原生
navigation。协议超时使用 shared 命名常量，不从页面、Skill 或文件名推导。

这个桥接解决“作者 HTML 相对链接如何切换 Canvas Frame”，不等于 durable PrototypeEdge。
PrototypeEdge 仍负责未来的可视化连线、复制重映射和演示流程编辑。

## 13. 当前非目标

- Agent 可调用的 copy/duplicate 文件工具；
- 项目级破坏性 restore；
- PrototypeEdge 写入 `.design`；
- 自动对齐、Section 折叠与独立归档箱；
- 多 Server 共享 workspace。
