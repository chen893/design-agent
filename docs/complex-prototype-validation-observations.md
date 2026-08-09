# 复杂原型验证与现场问题记录

> 状态：持续更新。本文只记录可复现证据、平台问题和验收结果；
> 模型长思考、审美选择和 Skill 内容质量单独标记，不冒充平台缺陷。

## 1. 验证范围

过去的单页落地页任务不足以证明产品可用。复杂任务至少覆盖：

| 层级 | 任务 | 页面规模 | 必验项 |
| --- | --- | ---: | --- |
| L1 | 明确单页 | 1 | 首次生成、Console/Network、响应式 |
| L2 | 三方向探索 | 1 对比板 + 1 成品 | 方向选择、设备语义、回答后续跑 |
| L3 | 中等 App 主流程 | 4-5 | 导航、状态、页间一致性、主任务闭环 |
| L4 | 复杂 App/Web 原型 | 8-9 | 全量页面投影、性能、多页导航、设计 token 一致性 |
| L5 | 生成后编辑 | 原版 + 2 次修改 | 历史预览、恢复、刷新、再编辑、目标页隔离 |

L4 的基准 App 使用 8 个产品页：Home / Search / Results / Detail / Saved /
Booking / Profile / Settings，外加 1 个 Directions 对比板。Web 基准使用等价的
Dashboard / List / Detail / Create / Edit / Activity / Members / Settings 主流程。

## 2. 已确认问题

### PLATFORM-CP-001 项目级设备类型污染方向对比板

**证据**

- 真实 Huashu session `d87b6ecf-c2ae-4212-95ac-d010d56b9f9e` 的
  `zheyetushu-app.design` 只有 `config.deviceType = mobile`。
- `directions.html` 实际是横向 A/B/C 并排板，Scanner 却把项目设备类型复制到该页，
  Canvas 因而用手机视口和手机外壳展示桌面对比板。

**根因**

`config.deviceType` 同时承担“产品目标设备”和“单页展示设备”，Host Contract
无法表达一个 mobile 项目内的 free-size 设计探索产物。

**修复状态：已修复并完成真实浏览器验收**

- page node 增加 `devMetadata.preview.deviceType/frame`；
- Host tool 使用通用的 `preview_device_type/preview_frame`，不识别 Skill ID 或
  `directions.html` 文件名；
- Scanner 按“页面声明 > 项目默认 > runtime fallback”解析；
- 9 页 mobile 项目合同测试已通过。
- Chrome 中 Directions 以 `1280 x 800` plain frame 展示，Host 手机壳节点数为 0；
  其余 8 页保持移动页面投影。

### PLATFORM-CP-002 产物设备外壳与 Host 外壳重复

**证据**

`claude-design/references/skills/make-a-prototype.md` 原要求根据 iOS/Android 使用
device frame；Canvas `DeviceFrame` 同时对 mobile 预览绘制 phone shell。两层同时执行必然得到
“手机框内又有手机框”。

**修复状态：已修复并完成真实浏览器验收**

- `preview.frame = host | none` 明确外壳所有权；
- 正常产品页使用 Host frame，生成 HTML 不再绘制外壳；
- 展示板或内容自带 mockup 时声明 `none`，全屏预览使用 plain frame；
- 平台规则直接进入 runtime system prompt，不要求模型额外读平台文档。
- Home 全屏的 iframe 为 `375 x 812`，Host `.phone-device` 节点恰好 1 个；页面文件
  未包含 `phone-shell`、`phone-frame` 或第二套设备 mockup。
- TikTok 设计库曾明确要求复制 `.phone-frame`，已改为只复用屏幕内部结构；
  物理设备壳统一归 Host。

### PLATFORM-CP-003 原地编辑使旧版本不可恢复

**证据**

Canvas 之前只保存最新 `CanvasPage` 投影；`contentUrl` 中的 revision 只用于缓存破除，
workspace HTTP route 始终读取当前文件。因此事件历史中即使保留旧 hash，打开仍是新 HTML。

**修复状态：已修复并完成真实浏览器编辑验收**

- Server 在 `canvas.page_generated` 持久化前校验 revision 与整个项目文件集，
  保存不可变 project checkpoint；
- HTML、CSS、JS、图片和 `.design` 按内容寻址去重，不在 SQLite/SSE 存产物 bytes；
- 全屏预览增加版本历史，先切换只读预览，再显式恢复；
- 恢复先物化 staging project，再原子交换整个项目并走正常 Canvas reconciliation；
  Agent 运行期间拒绝恢复。
- 真实会话中已生成 5 个可读项目版本；切换历史只改变只读预览，恢复旧版本后
  workspace、Canvas bootstrap 和刷新结果一致，恢复后仍可继续自然语言编辑。

### PLATFORM-CP-004 Scanner 把完整运行配置误当 revision limits

**证据**

第一次自然编辑实际写入成功，但轨迹出现：

```text
[agent] skipped canvas project atlas-mobile: toolFailureGuard must be positive
```

**根因**

Scanner 接收结构上兼容的完整 `AgentExecutionConfig`；revision 校验却遍历对象全部字段，
把新增的 `toolFailureGuard` 对象也当成正整数限制。Agent 与 workspace 已成功，Canvas
却没有发布新 revision，形成最危险的“模型说完成、页面仍是旧版”。

**修复状态：已修复并回归**

- `computeWorkspaceProjectRevision()` 只读取和校验自己声明的三个限制字段；
- 回归测试直接传入真实完整 execution config，防止未来增加配置字段再次污染；
- 修复后的两次普通编辑分别在 18 秒和 10 秒完成并实时更新 9 页项目 revision。

### PLATFORM-CP-005 SDK Read 空 `pages` 触发无意义失败

**证据**

轨迹中模型读取 Skill 时传入 `pages: ""`，SDK 将空字符串当成非法 PDF page range，
导致一次失败和重试。它不改变业务结果，但污染工具失败计数并延长回合。

**修复状态：已修复并回归**

统一工具策略在 `PreToolUse` 将 Read 的空 `pages` 删除，非空值原样保留；最新自然编辑
没有再出现该失败。

### PLATFORM-CP-006 `allowedTools` 与 `canUseTool` 权限语义重叠

**证据**

SDK 持续输出 `CLAUDE_SDK_CAN_USE_TOOL_SHADOWED`。官方文档明确说明：
`allowedTools` 是自动批准规则，命中后不会调用 `canUseTool`；它不是工具 allowlist。
旧配置还把 Host mutation 和生图 MCP 一起放入自动批准列表，虽然 mandatory
`PreToolUse` 能兜底，但策略表达重复且难审计。

**修复状态：已修复并完成真实轨迹验收**

- `tools` 和 `mcpServers` 只负责暴露能力；
- 不再显式设置 `allowedTools`；
- `PreToolUse` 对每次调用执行 task capability、路径和 Host-owned asset 策略；
- `canUseTool` 复用同一纯策略并承接 AskUserQuestion，Read/Grep/Glob 在授权根内由平台
  无交互批准，不向用户弹权限框；
- 修复后普通用户 prompt 的轨迹为 1 次 Edit + 1 次 Host 校验，warning 消失。

### PLATFORM-CP-007 多页事件重复物化同一个项目 checkpoint

**证据**

项目 revision 是完整项目 hash，所以首页变化会为全部 9 个页面发出新投影。旧
`capture()` 在每个 page event 上重新扫描、hash、读取并写入整个项目，9 页就重复 9 次。

**修复状态：已修复并回归**

- checkpoint 先按 `projectId + revision` 查不可变 metadata；首次事件物化完整项目，
  后续页面只登记 page projection；
- page path 必须存在于该项目快照；同 revision 的标题、设备、frame 或 path 冲突直接拒绝；
- restore 在交换前重新计算 staging SHA-256，防止 metadata/blob 不一致；
- metadata 大小按 JSON 最坏字节数、文件数和协议路径上限推导，固定结构 overhead 使用命名常量。

### PLATFORM-CP-008 轨迹日志把已跟踪页面称为 generated files

**结论：已修复。**

最终日志列出的是 Scanner baseline 中的全部 Canvas 文件，不代表 Agent 本轮写了全部页面。
文案已改为 `tracked canvas files`，避免与 UI 的“1 写入”互相矛盾。

### PLATFORM-CP-009 Scanner 默认值和运行配置存在两套来源

**结论：已修复并回归。**

Scanner 曾复制项目/HTML bytes 与文件数默认值，启动 reconciliation 和恢复后扫描还没有传入
runtime config。环境变量覆盖后，正常生成、重启和恢复可能使用三套不同上限。现在 Scanner
默认值从 `DEFAULT_AGENT_EXECUTION_CONFIG` 派生，Server 的启动与恢复路径显式传入同一个
`runtimeConfig.agentExecution`，历史数量也必须由构造参数提供，不再在 artifact store 隐式回退
到第二个 `100`。

### PLATFORM-CP-010 revision 和快照并发边界过宽

**结论：已修复并回归。**

- shared contract 只接受完整 64 位小写 SHA-256，不再兼容旧 16 位 cache key 或任意 URL-safe ID；
- hash 时核对 `stat` bytes 与实际读取长度，捕获并发 truncate/growth；capture 再次读取时核对 digest；
- project metadata 在写 blob 前先过 schema；metadata 预算按 JSON 字符最坏 6 bytes/code unit、
  协议路径上限和文件数推导，并拒绝超过 safe integer 的配置；
- current revision 在历史列表固定置顶，UI 不再用会随 GC 重新编号的数组下标冒充版本号；
- 跨页/会话或关闭菜单会使旧异步请求失效，迟到响应不能覆盖当前页面历史。

### PLATFORM-CP-011 两次 rename 之间退出会留下无正式项目的窗口

**结论：已修复并回归。**

restore 的 staging 与 backup 原先使用不同 UUID，进程若在 `project -> backup` 后退出，启动时
无法证明两者属于同一操作。现在两者共享 operation ID；启动和下一次恢复前执行恢复协议：
正式目录存在则清理内部残留，正式目录缺失且 staging+backup 齐全则完成交换，只有 backup
则回滚，无法证明完整性的 staging-only 状态 fail closed。恢复交换前仍重算完整项目 SHA-256。

### PLATFORM-CP-012 文件 marker 与 SQLite turn 终态不是同一事务

**结论：已修复并回归。**

旧顺序先写 published marker、再提交 SQLite turn；若恰在两者之间退出，未成功 turn 也可能留下
可见历史。现在成功候选先写不可见、不可变的 publication manifest，随后提交 turn，最后把 manifest
提升为 published marker。启动时依据持久化 turn state 提交 succeeded manifest、丢弃其它 manifest；
pending revision 在 GC 中保持可达。定向测试覆盖 prepared 不可见、成功恢复发布、失败恢复丢弃，
以及 `prepare -> SQLite finish -> commit` 调用顺序。

### PLATFORM-CP-013 live 全屏预览与最新 Canvas projection 失步

**证据**

真实 9 页 session 中，Canvas 最新 revision 已更新为 `98942f...`，保持打开的全屏 iframe 仍停在
`5b4e47...`。关闭再打开能够看到新版本，说明 checkpoint、HTTP route 和浏览器缓存都不是根因。

**根因**

组件分别维护 active page、用于源码/下载的 content URL 和 iframe entry URL。SSE 投影更新了页面，
但 iframe 仍读取初次打开时捕获的 URL；内部导航又只更新部分状态。这个分散状态会在任何 live 编辑、
跨页导航或 generating -> done 转换中复发，不能靠给 iframe key 拼 revision 修补。

**修复状态：已修复并完成真实浏览器回归**

- 抽出 `PreviewDocument`，统一保存 revision、content URL、iframe entry URL、device 和 frame；
- live 模式收到 active page 的最新 done projection 时整体推进两个 URL 和 presentation metadata；
- 用户选择的 historical revision 保持不可变，generating 目标在完成前保留当前文档；
- 带 path 的 generating 页面可以成为导航目标，完成后由 live projection 接管；
- 纯函数测试覆盖 live/historical/generating、revision/path 和跨项目边界；
- Chrome 中保持打开的全屏实例自动更新到最新 `c8c2b6...`，导航后标题、路径、`4/9` 和
  revision 一致，旧 `5b4e47...` 历史仍固定。

修复没有包含 session ID、Skill ID、页面文件名或 revision 常量；状态转换位于 Web Canvas 层，
checkpoint 和 RuntimeStore 不承担 UI 模式判断。

### ENV-CP-001 旧 SQLite schema 阻止无兼容要求的开发启动

**结论：已处理，不实现旧数据迁移。**

旧开发库 schema 2 与当前 schema 4 不兼容。当前产品无用户且用户明确不要求兼容，
因此保留可恢复备份 `.data/runtime.sqlite.schema-2.backup-20260803`，重新初始化 schema 4。
SQLite 继续只保存 session/turn/event/question/canvas projection 等 durable runtime state；
HTML/CSS/JS/图片版本 bytes 存在内容寻址文件仓，不进入数据库。

### OUTPUT-CP-001 生成物搜索输入缺少 `id/name`

**结论：已确认，仅记录，属于 Skill/产物质量，不是平台工具链故障。**

hard reload 后 Chrome Console 无 error/warn，仅有一条 issue：Search 页输入框没有
`id` 或 `name`，可能影响自动填充。该问题应进入复杂原型可访问性 evaluator；不在 Host
运行时按文件名或 DOM 文案打补丁。

### RUN-CP-001 已有 Section 定向追加成功

**结论：平台合同与真实浏览器均已确认。**

Agent 通过 `groups[].targetSectionId` 把新输出加入已有 Section。Server 保留原 Section identity，
只为新 Frame 分配位置并扩展 Section 包围盒，没有复制、移动原成员或创建同名 Section。该能力由
shared schema、scope policy 和 target layout 共同实现，不识别标题、Skill 或 session 特例。

夜班转诊页的 Agent intent 没有声明 `basedOn`，并使用新的 `logicalPageId=referral-night-shift`，
所以 Canvas 正确显示 V1，而不是预期中的既有转诊页 V2。这是 Agent intent 规划错误；平台不能
仅凭标题含“夜班”或用户说“调整”就在后端猜测 lineage，否则会破坏新页面与派生版本的边界。

### OUTPUT-CP-002 夜班转诊页上传状态自相矛盾

**结论：已复现，仅记录为生成物交互状态问题。**

上传两份文件后，页面显示 `MISSING 0`，但进度仍为 `4/6`，同时保留“材料不全”。工具、事件、
Canvas publication 和 Host validation 均正常，矛盾来自生成 HTML 内部状态更新不完整。后续应由
交互 evaluator 检查同一业务状态的计数、标签、进度和 CTA 是否一致，不在 Web 运行时匹配这些文案。

### RUN-CP-002 “参考 A，修改 C”的混合意图成功

**结论：Agent 规划、平台授权与 Canvas 结果一致。**

选择“运营总览”和“异常事件中心”后，自然语言指令得到一项 read-only reference 和一项
`basedOn=异常事件中心` output；新 Frame 继承 `logicalPageId=anomaly-center`，Canvas 显示 V2，
没有复制 A。生成页的严重级筛选、处理人选择、处置备注、提交和关闭均在 iframe 中实际操作通过。

这证明 selection 只是中性上下文，reference/basedOn 仍由 Agent 按语境声明，Server 再以精确
Frame revision 和 scope policy 授权；前端不需要让用户预先切换“参考/修改”模式。

### RUN-CP-003 Canvas 对象操作与刷新持久化通过

**结论：已完成真实浏览器回归。**

- 多选、编组、取消编组、复制、归档确认、归档、Undo 和 Redo 均正常；
- 复制产生新 Frame/V3，不修改 source，随后可独立归档；
- 归档 lineage 的 V1 后，可见 child 仍保持 V2；Undo 恢复后仍为 V1 + V2，不因过滤 archived 重编号；
- 键盘微移持久化坐标 `13984 -> 13992 -> 13984`；
- Chrome DevTools 的 drag helper 没有产生 move command，因此没有把该次操作计为拖拽通过；
- hard reload 后最终 17 个 done Frame、2 个 Section、位置和选择所属 session 均保持一致。

这里不按 Frame 数量设置分支；17 只是本轮验收规模。布局、命令幂等和持久化仍由通用
CanvasOperation、expected projection 和 Server-owned coordinates 约束。

### RUN-CP-004 五页移动 App 自然生成与页间导航通过

**结论：平台主链路通过，输出质量仍有问题。**

普通用户 Prompt 一次生成“今日概览、患者列表、患者详情、巡诊记录、消息中心”五个
`390x844 + mobile + previewFrame=host` Frame。Prompt 不包含 Host 校验、工具名、路径、调用顺序
或测试指令；五页全部完成并在 hard reload 后恢复。消息页“全部已读”可把未读数更新为 0。

Server 只对 iframe HTML 响应注入相对链接桥接。正文“查看全部”实际把全屏预览从第 13 个 Frame
切到第 14 个，底部“消息”把第 14 个切到第 17 个。消息带 source `frameId + revision + requestId`；
Web 校验来源窗口和 schema，再按 workspace-relative path 选择当前 session 中的 done Frame。
未处理链接由 ACK 超时回退为原生 iframe navigation，外部、download、hash、修饰键和非主键点击不拦截。

### OUTPUT-CP-003 移动页固定内部画布，未形成双外壳但违反响应式所有权

**结论：已检查 DOM 与截图，属于 Skill/生成物策略缺陷。**

五个 HTML 都生成 `.phone { width: 390px; min-height: 844px }`，并给 body 设置深色背景。当前
`mobile + host` 全屏截图只看到一层 Host 圆角外壳，没有第二套边框、刘海或物理设备壳，因此不能
表述成“已复现双手机壳”。但固定宽高仍重复承担视口职责：切换 tablet/desktop、自定义尺寸或较窄
容器时会出现居中底色、裁切或错误缩放。正确输出应使用流式 viewport content，让 Host 拥有设备尺寸
和外壳；展示板或真正自带 mockup 的页面应显式使用 `freeSize + previewFrame=none`。

不能在 Server 用 `.phone` 类名、中文标题或 Skill ID 自动改写 HTML。该规则应进入通用 Skill 输出合同
和视觉/响应式 evaluator。

### OUTPUT-CP-004 五页移动 App 的表单可访问性缺陷

干净 hard reload 后 Chrome 报告 62 个表单控件缺少 label、61 个控件缺少 `id/name`；Network
没有 4xx/5xx，17 个 iframe 均已加载。这些是实际 HTML 质量问题，不属于宿主表单组件；后续复杂
原型验收必须扫描每个 Frame，而不是只检查首页或只统计 Console error。

### HARNESS-CP-001 缩放 iframe 的语义点击坐标会误导诊断

Chrome DevTools 对缩放后的 iframe 执行 accessibility-node `click` 时，两次把“查看全部”落到无关
`DIV`。临时桥接探针证明脚本已 ready、事件 `button=0`，但 target 不是 anchor；键盘把焦点落到真实
链接后按 Enter，Host 立即导航。底部导航用相同键盘路径再次通过。

因此“移除 `event.button!==0`”不是有效修复，已撤销。浏览器 harness 后续必须同时核对真实 event
target、键盘激活和 Host 状态，不能把 CDP 坐标误差记录成产品缺陷。临时 debug message 和页面探针
不进入源码或公共协议。

### PROVIDER-CP-001 大型 Write 多次耗时数分钟

复杂多页生成的 Write input 长时间处于流式构造，单次常达到数分钟。平台没有出现权限弹窗、重复
target、错误 publication 或固定超时；完成后 Frame 正常收敛，断流时也按 typed Provider failure
处理。当前归为模型/Provider 性能观察。只有建立首 token、tool input delta、完整 tool call 和写入完成
的分段基线后，才讨论 timeout 或拆页策略，不能因为本轮慢就写死更长超时。

## 3. 五维审查

1. **硬编码**：设备和 frame 是 schema enum，版本上限是环境配置；没有按 session ID、
   Skill ID、页面文件名或文案分支。
2. **特例补丁**：对比板只是第一个使用者，同一 page-level presentation 契约也适用于
   deck overview、desktop mockup 和内容自带设备壳的产物。
3. **回归与边界**：未声明页继承项目设备；快照受单文件/项目总 bytes、文件数、每页保留上限、
   regular-file 和 workspace containment 约束；恢复与正在运行的 Agent 互斥；publication 和 restore
   均有进程重启恢复协议。
4. **位置**：预览语义在 Host Contract，投影在 Scanner，外壳选择在 Canvas，
   快照在 Server artifact store；没有把这些放进某个 Skill 的私有脚本。
5. **通用性**：每页可独立选设备/frame，任意已注册 HTML 都自动版本化；
   新模块不需重复实现复制、hash、列表或恢复；相对链接按 source identity 与路径解析，
   不依赖页面标题、版本号或 Skill。

## 4. 浏览器验收清单

真实 Chrome 验收结果：

- [x] 9 页 App 全部为 done，hard reload 后页数、顺序和设备不变；
- [x] Directions 使用 plain/free-size，8 个 screen 使用 mobile/phone；
- [x] 产品 HTML 内无第二层手机外壳，全屏预览仅一层 Host shell；
- [x] 首页清单交互可用，勾选后进度从 `0 / 4` 更新为 `1 / 4`；
- [x] hard reload 后 Console 无 error/warn，Network 无 4xx/5xx，所有 iframe 首屏非空；
- [x] 可预览 5 个项目版本，切换历史不改 workspace；
- [x] 恢复版本 1 后 Canvas 和刷新 bootstrap 均指向版本 1；
- [x] 恢复后再编辑生成新 revision，原有快照仍可读；
- [x] 只修改目标页时，其他 7 页文件 digest 和视觉结果不变；
  项目 checkpoint revision 正常更新。

验收 session：`c1459b81-10c3-4947-8835-b81122f52044`。最后一次普通用户式编辑为：

> 请只修改首页，把离线提示改成“无网络时也能查看这份清单”，其他内容和页面都保持不变。

该 prompt 不包含 Host 校验、轨迹检查或平台测试指令，10 秒完成，1 次 Edit、1 次 Host 校验。

最终复核后的稳定态 hard reload 再次确认 Canvas 和 workspace 一致。2026-08-05 当前全量自动化为
382 passed、1 个 live image E2E skipped；typecheck 和 build 均通过。生产构建主 JS 为 630.07 kB，
保留 Vite 的 500 kB chunk warning，没有通过提高阈值掩盖。
