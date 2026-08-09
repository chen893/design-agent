# 未暂存改动专项 Review

> 审查日期：2026-08-03
>
> 审查边界：仅审查工作区未暂存改动，即 `git diff` 中的 18 个 tracked 文件；
> `packages/web/public/` 虽为 untracked，但被未暂存的 `packages/web/index.html` 直接引用，
> 因此只作为依赖完整性一并核对。已暂存内容仅用于理解 index 基线，不作为本轮发现。
>
> 修复边界：用户确认修复全部 finding 后，只修改对应未暂存代码、测试和跟随文档；
> 不执行 `git add`，不改变既有暂存区边界。

## 结论

原始审查共发现 6 项，现均已修复并完成定向回归：

| ID | 严重度 | 状态 | 结论 |
| --- | --- | --- | --- |
| UCR-001 | 高 | 已修复 | 普通文本不再猜测 POSIX 路径；typed path 与明确路径形式分别投影 |
| UCR-002 | 中 | 已修复 | `generating -> done` 保留稳定 `description` |
| UCR-003 | 中 | 已修复 | body 级背景隔离、Tab loop 和稳定焦点恢复形成完整 modal 边界 |
| UCR-004 | 中 | 已修复 | tool part 重绑定撤销旧 alias，stale result 投影为独立 part |
| UCR-005 | 低 | 已修复 | server/tool/qualified/registration identity 共用单一常量源 |
| UCR-006 | 低 | 已修复 | reconciliation 保留生命周期状态并独立刷新磁盘 metadata |

修复没有按 session ID、Skill ID、页面标题、错误文案或特定工具名在展示层增加分支。
六项分别落在拥有语义的 public projection、Canvas projection、modal lifecycle、SDK stream
projector 和 MCP registration 层。UCR-003 由于当前 Vitest 没有 DOM renderer，采用纯边界算法
单测加隔离 Chrome DevTools 键盘回归，而不是把 TypeScript 通过当作交互完成。

### 修复复核摘要

| ID | 最终策略 | 回归证据 |
| --- | --- | --- |
| UCR-001 | path schema 字段使用 `publicToolPath()`；prose 只处理 configured workspace root、`file://`、Windows drive 和 UNC，保留 `/api/health`、`/tmp` 与普通斜杠文本 | live projection + bootstrap persistence；Server 定向测试 |
| UCR-002 | 临时说明在 Scanner producer 不再产生；Store 不再根据 done 状态删除稳定 metadata | `generating -> done` description 合同测试 |
| UCR-003 | 共享 `modalFocus` 负责 body siblings inert、初始焦点与 Tab loop；Canvas 负责 trigger/fallback restore | 3 个算法测试；60 次 Tab、35 次 Shift+Tab；卡片和文件菜单两条关闭路径 |
| UCR-004 | 每次同 part 重绑定时删除旧 `toolUseId -> partId/input`；未知 stale result 分配独立 part | retried starts -> final -> stale result；Store pending rebind lock 测试 |
| UCR-005 | `IMAGE_MCP_SERVER_ID`、`IMAGE_MCP_TOOL_ID` 派生 `IMAGE_TOOL_NAME`，真实 `tool()` 注册消费同一 tool ID | Agent policy/MCP 定向测试与真实图片任务 |
| UCR-006 | reconciliation 分开合并 filesystem metadata 和 runtime status；error/error message 保留，其他 skeleton 为 incomplete | error 与 incomplete metadata refresh 回归测试 |

## Findings

### UCR-001：POSIX 路径启发式仍漏脱敏，并误伤 Web 路由（已修复）

**严重度：高；证据：已用改动后的同一正则规则直接运行确认。**

位置：

- `packages/server/src/runtime-store.ts:2083-2122`
- `packages/server/test/tool-error-runtime-projection.test.ts:244-258`
- `docs/chrome-devtools-serial-task-observations.md:390-410`

改动引入了“边界正则 + 非 ASCII 前缀 + 首段文件系统 token + 路径深度”的组合启发式。
它通过了新增的几个样例，但没有建立可证明的一般路径语义。实际结果：

```text
failed /tmp                    -> failed [path]
读取路径/tmp                   -> 读取路径/tmp
读取路径/mnt/secrets/a.txt     -> 读取路径[path]
endpoint /api/health           -> endpoint [path]
KPI: 99.95% / 240ms / 3 / 48  -> 原样保留
filter: 全部/有事故             -> 原样保留
```

`/tmp` 在空格后会脱敏，紧跟中文标签时却因没有 `/` 深度或 `.` 而泄漏；反过来，常见的
HTTP root-relative route `/api/health` 被当成本地文件路径删除。因此文档中“普通斜杠是文本，
只有具备本地路径形态时才脱敏”的结论不成立。

五维审查：

1. **硬编码风险**：没有写死 session ID，但把 ASCII/非 ASCII、首段字符集、是否含 `/` 或
   `.` 写成了魔法语法规则。这些规则并不等价于“本地绝对路径”，只是对当前中文样例的拟合。
2. **特例/补丁风险**：新增测试恰好覆盖现场出现的 KPI、中文筛选项、事故 ID 和几种路径；
   `/tmp` 的两个上下文产生相反结果，说明修复仍是样例驱动补丁。
3. **回归与边界**：会泄漏单段绝对目录，也会误伤 API route、Unix socket 名称或用户确实要
   展示的根相对 URL。继续堆正则会扩大 false positive/false negative 组合空间。
4. **改动位置**：浏览器公开投影边界是正确层级，但 `sanitizePublicToolText()` 同时处理
   Task 描述、错误文案、命令片段和路径，输入语义已经丢失；在这一层只看裸字符串无法可靠判别。
5. **通用性与抽象程度**：不建议再增加中文、路由或目录特例。应优先按工具 schema/字段建立
   typed projection：明确 path 字段走 `publicToolPath()`，普通文本只替换已知 workspace root、
   `file://` 和结构化错误携带的 path；确需扫描任意诊断文本时，应把“可能路径”与“必须脱敏路径”
   分级，并用跨语言、路由、命令、URL、单段/多段目录的性质测试验证。

建议补测：

- 中文/英文标签后单段目录：`读取路径/tmp`、`path/tmp`；
- 根相对 Web route：`GET /api/health`、`redirect /settings/profile`；
- 文件与非文件歧义：`/dev/null`、`/v1/users`、`全部/有事故`；
- 空串、超长文本、多路径、控制字符及 Unicode 标点。

### UCR-002：完成页无条件丢弃合法 Canvas 描述（已修复）

**严重度：中；证据：代码与新增测试均明确确认该语义。**

位置：

- `packages/server/src/runtime-store.ts:1536-1564`
- `packages/agent-core/src/workspace-scanner.ts:89-108`
- `packages/server/test/runtime-store.test.ts:1198-1233`

`PageGeneratingDataSchema` 明确允许稳定的 `description`，旧投影会把它保留到 `done` 页面。
本次 Scanner 已在正确的生产源头删除
`"{path} - waiting for page content"` 占位描述，但 RuntimeStore 又全局删除
`current.description`，导致任何合法业务描述在 `canvas.page_generated` 后消失。新增测试使用
`Temporary generation status` 并断言最终不存在 `description`，把一个临时文案问题扩大为字段级
数据丢失合同。

五维审查：

1. **硬编码风险**：没有硬编码具体文案，但硬编码了“done 状态永远没有 description”的隐式规则；
   该规则与 shared `CanvasPageDoneSchema` 允许 `description` 的公开合同冲突。
2. **特例/补丁风险**：根因是 Scanner 生成临时占位符。Scanner 已删除占位符后，再在 Store 清空
   所有描述属于重复且更宽的补丁。
3. **回归与边界**：生成中展示的页面摘要会在完成瞬间消失；bootstrap、SSE replay 和全屏标题
   tooltip 都会看到语义变化。未来新增第二个 Canvas producer 时会静默丢数据。
4. **改动位置**：临时进度文案应在 producer 不再写入，或使用独立 `progress` 字段；RuntimeStore
   应维护稳定 Canvas metadata，而不是猜测 description 是否临时。
5. **通用性与抽象程度**：不需要新策略框架。保留 stable description 即可；若确有进度文本需求，
   应在 shared schema 中把 `description` 与 ephemeral `progress` 分开，而不是根据状态清字段。

建议：保留 Scanner 删除占位描述的改动，撤销 Store 对 `current.description` 的无条件删除，并把
测试改成“Scanner 不产生占位描述”和“合法 description 在 generating -> done 后仍保留”两类合同。

### UCR-003：Fullscreen dialog 没有封闭后台焦点（已修复）

**严重度：中；证据：DOM 结构可直接确认；现有浏览器验证只检查初始/关闭焦点。**

位置：

- `packages/web/src/features/canvas/PreviewCanvas.tsx:80-103`
- `packages/web/src/features/canvas/PreviewCanvas.tsx:268-272`
- `packages/web/src/features/canvas/PreviewCanvas.tsx:790-805`
- `packages/web/src/features/canvas/PreviewCanvas.tsx:847-854`
- `packages/web/src/features/canvas/PreviewCanvas.tsx:619-622`
- `docs/chrome-devtools-serial-task-observations.md:413-435`

新代码让 portal dialog 获得初始焦点，并只对 `GalleryCanvas` 根节点设置 `inert`。Canvas 顶栏、
聊天区、侧栏和 TopBar 仍属于可访问树且可聚焦；dialog 也没有 Tab/Shift+Tab focus trap。
因此用户连续按 Tab 可以离开 `aria-modal="true"` 的全屏预览，进入视觉上被遮住的后台控件。
这解决了原始 `aria-hidden` Console 警告，却没有完成 modal 合同。

另一个确定边界是文件菜单：`handleFileClick()` 先打开全屏，再关闭文件菜单。记录的 trigger 是
即将卸载的文件行按钮；关闭全屏时 `trigger.isConnected` 为 false，当前实现没有退回文件菜单
按钮或 Canvas 根节点，焦点会丢失。

五维审查：

1. **硬编码风险**：`requestAnimationFrame` 比固定延时合理；问题不是数字硬编码，而是把 modal
   background 错定为 Gallery 这个局部组件。
2. **特例/补丁风险**：当前修改精准消除了“Gallery descendant retained focus”这一条 Chrome
   警告，但没有覆盖同一页面上的其他后台交互区，属于针对现场祖先节点的局部补丁。
3. **回归与边界**：Tab 逃逸、文件菜单触发器卸载、移动端 Canvas、session 切换、嵌套 custom
   popover 都缺少测试。仅验证 `activeElement` 初始是 dialog、关闭回原卡片不足以证明 modal 正确。
4. **改动位置**：焦点管理应由拥有 portal 生命周期的 modal 层统一处理。由于 portal 挂在
   `document.body`，可在打开时 inert `#root` 并在关闭时恢复，或使用项目统一的 focus-trap/dialog
   primitive；不应由 Gallery 子树承担全应用背景隔离。
5. **通用性与抽象程度**：仓库已有 Settings dialog 的焦点循环逻辑。应提取一个小型、可复用的
   modal focus primitive，至少统一 initial focus、Tab loop、background inert、Escape、原 trigger
   及 fallback focus；继续为每个 dialog 单独加 refs 会重复产生边界缺陷。

建议补测：首/末 focusable 的 Tab 循环、后台按钮不可聚焦、文件菜单打开 ad-hoc 页后关闭、
trigger 被删除、session 切换、dialog 卸载时恢复 body/root 属性。

### UCR-004：工具重绑定保留旧 attempt alias，延迟结果可能击穿 Store identity（已修复）

**严重度：中；状态：结构性风险，现有真实轨迹未出现旧 attempt 的 `tool_result`。**

位置：

- `packages/agent-core/src/sdk-message-handler.ts:201-230`
- `packages/agent-core/src/sdk-message-handler.ts:292-329`
- `packages/agent-core/src/sdk-message-handler.ts:458-478`
- `packages/agent-core/src/sdk-message-handler.ts:485-510`
- `packages/server/src/runtime-store.ts:1600-1617`
- `packages/agent-core/test/sdk-stream-dedupe.test.ts:451-508`

同一 stream slot 重连时，多个 `toolUseId` 共用一个稳定 `part.id`。每次 `emitPartUpsert()` 都执行
`toolPartIds.set(newToolUseId, samePartId)`，但没有删除旧 ID。完整 assistant 再次绑定 final ID 后，
Context 内形成多对一别名：

```text
write-attempt-1 -> stream-tool-slot
write-attempt-2 -> stream-tool-slot
write-attempt-3 -> stream-tool-slot
write-final     -> stream-tool-slot
```

若旧 attempt 的延迟/重放 `tool_result` 到达，handler 会用旧 identity 和同一 part ID 发 completed/error
upsert；RuntimeStore 此时看到“当前 final pending -> 旧 ID terminal”，会抛出
`Tool part identity cannot change`。现有测试只验证 final result，不覆盖 stale result、乱序 result
或重连后不同 tool name。

五维审查：

1. **硬编码风险**：typed slot 没有工具名或 Provider 特例，这是正确方向；风险来自缺少明确的 attempt
   生命周期，而不是魔法字符串。
2. **特例/补丁风险**：修复针对现场“同 index 多个 pending Write”去重，但把 UI identity 合并与
   Provider tool identity 合并成同一个 Map。前者可以稳定，后者必须保持唯一。
3. **回归与边界**：延迟 result、重复 user message、不同 name 重绑定、父工具交错、final ID 与最后
   stream ID 不同都可能触发 Store 抛错或错误归属。并发虽非当前主路径，也应 fail closed 而不是
   依赖消息恰好按理想顺序到达。
4. **改动位置**：stream attempt -> stable UI part 的映射属于 SDK projector；Store 保持 running/
   terminal 后 identity 不可变是正确防线，不应继续放宽 Store 来容忍别名。
5. **通用性与抽象程度**：`StreamPartBinding` 对 tool kind 应携带当前 authoritative `toolUseId`，
   重绑定时撤销旧 alias，或把 `toolPartIds` 改为一对一的 finalized tool identity 映射。旧 attempt 的
   result 应有明确策略（忽略并记录、投影为独立 part，或终止 protocol），不能靠随机 UUID 兜底。

建议先新增失败测试再定策略：重复 starts -> final -> stale result、stale error -> final result、
不同 tool name、不同 parentToolUseId 和 bootstrap/replay 一致性。

### UCR-005：图片 MCP identity 的单一事实源仍不完整（已修复）

**严重度：低；证据：同一工具 ID 在模块内仍出现两份。**

位置：

- `packages/agent-core/src/mcp-tools.ts:19-20`
- `packages/agent-core/src/mcp-tools.ts:45-48`
- `packages/agent-core/test/agent-policy.test.ts:209-215`
- `docs/chrome-devtools-serial-task-observations.md:451-483`

本次把 server ID 提取为 `IMAGE_MCP_SERVER_ID`，并由它生成 qualified name，解决了连字符/下划线
漂移。但 qualified name 的末段仍手写为 `generate_image`，实际 `tool()` 注册处又手写一次
`generate_image`。以后只修改其中一处，会原样复发“SDK 暴露名与权限能力名不一致”。当前测试
断言的是派生字符串和 mcpServers key，没有从实际注册工具元数据验证两者耦合。

五维审查：

1. **硬编码风险**：稳定协议 ID 必须是常量，但应只有一份；当前仍有第二个未来很可能修改的字符串。
2. **特例/补丁风险**：修复收敛了 server 名，却没有收敛 tool 名，属于只修本次漂移的半闭环。
3. **回归与边界**：工具重命名、同一 MCP server 增加第二个工具时，capability matrix、日志和
   `allowedTools` 仍可能再次分叉。
4. **改动位置**：identity 放在 `mcp-tools.ts` 是正确层级；只需让注册和派生名共享同一 tool ID。
5. **通用性与抽象程度**：增加 `IMAGE_MCP_TOOL_ID = 'generate_image'` 并让 `tool()` 与
   `IMAGE_TOOL_NAME` 共同消费即可，不需要引入 MCP registry 框架。测试应读取真实构建后的 SDK
   options/工具清单，而不是重复实现期望字符串。

### UCR-006：reconciliation 对 error/incomplete 页直接短路，合法元数据无法更新（已修复）

**严重度：低；证据：状态分支可直接确认。**

位置：

- `packages/server/src/runtime-store.ts:1570-1597`
- `packages/server/test/runtime-store.test.ts:1467-1525`
- `docs/chrome-devtools-serial-task-observations.md:336-357`

`applyReconciledCanvasEvent()` 为避免重启后把 error Canvas 复活为 generating，遇到
`current.status === 'error' || 'incomplete'` 就完全返回。保留 terminal status 是正确目标，但
title、path、deviceType、description 等磁盘事实也被一起冻结。例如 `.design` 标题或设备类型修改后，
只要 HTML 仍是 skeleton，重启扫描永远不会更新已有 incomplete 页的元数据。

五维审查：

1. **硬编码风险**：两个状态值是领域枚举，不是魔法字符串；硬编码问题不突出。
2. **特例/补丁风险**：为阻止 `error -> generating`，直接忽略整条 event，扩大了本应只约束 status
   transition 的规则。
3. **回归与边界**：metadata 更新、文件改名后同 pageId、device 变化和 error 页路径修正都没有覆盖。
   ready event 仍可升级 done，但用户会在此之前看到过期信息。
4. **改动位置**：Server reconciliation projection 是正确位置，但应分别合并“磁盘元数据”和
   “生命周期状态”，而不是把二者作为一个对象整体放弃。
5. **通用性与抽象程度**：可保留 current terminal status/error，同时用 event 的 title/path/device
   构造候选 projection 并做 `sameCanvasProjection()`；无需新增状态机框架。

## 逐文件审查结果

| 文件 | 结论 | 说明 |
| --- | --- | --- |
| `docs/agent-runtime-technical-design.md` | 已同步 | R2/R4 明确 stream alias、typed/prose 脱敏与 modal 浏览器证据 |
| `docs/chrome-devtools-serial-task-observations.md` | 已同步 | E2E-005、WEB-003、E2E-006 使用最终实现与复验结论 |
| `docs/skill-trajectory-observations.md` | 未发现阻断项 | 模型/Skill 与平台归因边界基本清晰 |
| `packages/agent-core/src/agent.ts` | 基本合理 | 删除无效 `Read.pages` hook rewrite 合理；stream context 改动受 UCR-004 影响 |
| `packages/agent-core/src/mcp-tools.ts` | 已修复 | UCR-005 的四处 identity 使用同一事实源 |
| `packages/agent-core/src/sdk-message-handler.ts` | 已修复 | 重绑定撤销旧 alias；stale result 不复用 authoritative part |
| `packages/agent-core/src/workspace-scanner.ts` | 合理 | 在 producer 删除临时 description 是最佳位置，应保留 |
| `packages/agent-core/test/agent-policy.test.ts` | 合理 | 验证 capability/mcpServers 下游合同；实际 `tool()` 注册直接消费同一常量并已有真实图片任务证据 |
| `packages/agent-core/test/sdk-stream-dedupe.test.ts` | 已补覆盖 | 覆盖重复 start、final binding 和 stale result |
| `packages/agent-core/test/sdk-tool-input.test.ts` | 基本合理 | Scanner 不再产生占位 description 的断言合理 |
| `packages/server/src/runtime-store.ts` | 已修复 | UCR-001、002、004、006 均在 projection/invariant 层闭环 |
| `packages/server/test/runtime-store.test.ts` | 已修正合同 | 保留稳定 description，并覆盖 error/incomplete metadata refresh |
| `packages/server/test/tool-error-runtime-projection.test.ts` | 已补边界 | 覆盖 route、单段 POSIX prose、指标、自然斜杠、typed path forms |
| `packages/web/index.html` | 合理但依赖 untracked | `/favicon.svg` 与 public 资产存在；最终提交必须包含引用资产 |
| `packages/web/src/features/canvas/PreviewCanvas.tsx` | 已修复 | UCR-003 使用共享 modal primitive 和稳定 restore target |
| `packages/web/src/features/chat/Workspace.tsx` | 合理 | input 增加稳定 id/name，未引入 session/question 特例 |
| `packages/web/src/index.css` | 合理 | 移除 CSS 内 fontsource import，与 main 入口单一加载配套 |
| `packages/web/src/main.tsx` | 合理 | 字体作为模块资产进入 Vite 构建，不依赖固定文件路径 |
| `packages/web/public/favicon.svg/.ico` | 合理，当前 untracked | 资产可由 Vite public 机制输出；未发现密钥、外链或动态内容 |

## 已确认的正确决策

- 删除 `Read.pages === ""` 的 PreToolUse 修正是正确的。真实 SDK schema 在 hook 前拒绝非法输入，
  保留该 rewrite 只会制造虚假测试信心。
- `IMAGE_MCP_SERVER_ID` 放在拥有 server registration 的 `mcp-tools.ts` 是正确 ownership；问题只是
  tool ID 尚未共同收敛。
- Stream identity 加入 `kind` 与 `parentToolUseId`，并在 complete assistant 后清理 binding，解决
  reasoning/text 类型冲突和跨消息 ID 复用的方向正确。
- startup filesystem skeleton 投影为 `incomplete`，而不是无 owner 的 `generating`，属于正确的
  Server lifecycle 语义；UCR-006 只要求 metadata merge，不要求恢复 generating。
- 临时 Canvas 描述在 Scanner producer 删除、Inter 字体从 JS 入口打包、favicon 放 public、
  Question input 增加 id/name，均位于合理层级，未发现端口、路径、Skill ID 或 session ID 特例。

## 验证记录

修复后定向执行：

```text
Agent Core: sdk-stream-dedupe + mcp-tools
结果: passed

Server: runtime-store + tool-error-runtime-projection
结果: 2 files / 66 tests passed

Web: modal-focus
结果: 1 file / 3 tests passed；typecheck passed

Chrome DevTools（isolated context）
结果: 60 次 Tab、35 次 Shift+Tab 均未离开 dialog；body siblings inert；
卡片关闭恢复原卡片；文件菜单关闭恢复“查看生成文件”按钮；Console error/warn 为 0
平台自定义视口输入无 form-field issue；生成 HTML 的同类 issue 不归入 runtime 修复

pnpm typecheck
结果: Shared、Agent Core、Web、Server 全部 passed

pnpm test
结果: Web 32、Agent Core 109、Server 159，共 300 tests passed；1 个显式 live 图片 E2E skipped

pnpm build
结果: 四包全部 passed；本轮最终 Web 构建为 619.66 kB，仅有既有非阻断 warning

git diff --check + untracked 文件 whitespace check
结果: passed
```

浏览器验证使用独立 context，避免人工操作其他开发页改变选中 tab。iframe 退出焦点时父文档会有
亚毫秒级的 `BODY` 过渡，等待一个 task 后焦点仍在 dialog；连续稳定采样未观察到背景控件获得焦点。
iframe 未授予 `allow-same-origin`，因此父页面不会为了捕获其内部 Escape 而降低不可信 HTML 隔离。

## 已完成修复顺序

1. 重建 UCR-001 typed/prose public projection，并补歧义边界测试。
2. 恢复 stable Canvas description，并让 reconciliation 只保持状态、不冻结 metadata。
3. 明确 tool attempt/final identity，补 stale result 后再放宽 pending rebind。
4. 提取 `IMAGE_MCP_TOOL_ID`，让注册名和 qualified name 共用同一常量。
5. 完成 body 级 modal background inert、focus trap 与 fallback focus，并进行真实键盘回归。
6. 同步观察/技术文档，执行定向及全仓验证。
