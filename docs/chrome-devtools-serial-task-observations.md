# Chrome DevTools 串行任务验收记录

> 状态：5/5 受控链路任务和 5/5 自然用户 Prompt 均已执行。自然任务的完全通过率为 0/5：问题分别来自生成产物、Provider 稳定性和一项已修复的平台权限缺陷，不能复用受控任务的 5/5 结论
>
> 开始日期：2026-08-03
>
> 范围：通过 Chrome DevTools 从 Web UI 串行执行 5 个设计任务；每个任务等待终态后检查 HTTP、SSE、工具轨迹、Canvas、Console 和 Server 日志。首轮 Prompt 含有 Host/Canvas/工具顺序等平台指令，因此只证明受控链路，不证明自然用户输入下的自主执行；该偏差在 EVAL-001 单独记录。
>
> 运行隔离：默认 `.data` 是不兼容的 schema v2，本轮没有删除或迁移它；Server 使用独立临时 data root 启动 schema v4。临时路径只是验收环境参数，不进入产品代码或配置默认值。

## 受控链路任务矩阵

| 序号 | Skill | 难度与覆盖面 | 状态 | Session / 证据 |
| --- | --- | --- | --- | --- |
| 1 | Claude Design | 单页桌面；prompt -> Skill -> Host -> Write -> validate -> Canvas -> terminal | 浏览器通过 | 成功 `6c5d8c0c-9d95-45ef-ad68-0abbc989730f` / turn `c9f98f94-8cf1-4c79-b743-8bb611764411` |
| 2 | 风格目录 | 单页数据工作台；Skill 选择、只读 discovery、交互状态 | 浏览器通过 | `5d724ea6-dcdc-434b-b26c-7c758941e13c` / turn `df787989-415f-4411-8cfe-0a030df986db` |
| 3 | Taste | 移动端单页；响应式、Canvas mobile、原生交互 | 浏览器通过 | `fe38c522-2b37-4b62-ae0a-1e5e5919ec2f` / turn `b41dd849-d297-4048-ba1d-5ba052ee2cc3` |
| 4 | 花叔三方向 | 方向选择；AskUserQuestion、回答身份和恢复 | 浏览器通过 | `28c5079e-f078-43c3-84e7-4a390b97bde1` / turn `b3be7d01-8bae-4a59-bca3-45f37e1de7eb` |
| 5 | Vercel Design | 多页决策报告；多 Canvas、资产、Host 完成门 | 浏览器通过 | `fc6a2d96-6eef-449d-8af1-67f54d5471c4` / turn `674bddbc-bbca-47a0-9b41-dc46d6d6751f` |

只有状态为“浏览器通过”的任务才计入 5 个受控链路任务。失败后重跑不会另占任务数。这组结果可以证明对应工具、事件和 UI 链路可工作，但不能用于宣称自然用户 Prompt 验收通过。

## 自然用户任务矩阵

| 序号 | Skill | 用户消息边界 | 运行时结果 | 真实验收结论 | Session |
| --- | --- | --- | --- | --- | --- |
| 1 | Claude Design | 只描述「墨刻」首页区域、主操作和禁止虚构的事实 | 首轮成功；`Skill -> Host create -> Read -> Write -> Host validate`，Canvas/刷新/Console/Network 正常 | 不通过：页面虚构日期、身份、文稿、编辑时间等事实，主操作点击无可观察反馈 | `951b378c-4f4c-4661-bf7d-7c87dd1298cf` |
| 2 | 风格目录 | 只提供「流萤」工作台的筛选项、四条活动事实和交互要求 | 首轮及两次“继续完成”均为 `provider_error`；每轮只有一个 pending Write，恢复与失败投影正确 | 不通过：Provider 在 Write 中途断流，没有可验收产物；不能用平台指令追加消息救场 | `21519e67-16d2-4665-a92a-46a229a2d21f` |
| 3 | Taste | 只提供「归屿」活动事实、FAQ/报名交互和未知信息边界 | 最终成功；28 步、6 次写入、约 11 分 36 秒；合法图片调用曾被平台误拒绝 | 原会话不通过；MCP identity 修复后另以自然香氛任务完成图片生成、Host、Canvas、Console/Network 闭环，但原场景未在修复后原样重跑 | `d5e38e93-1994-4a09-b326-a6838dd64618`；修复回归 `b3a164e1-933b-43d1-b47b-cd31a0ea2127` |
| 4 | 花叔三方向 | 只提供「镜海」节目事实、页面目标和禁止扩写项；方向通过真实 Question 选择 | `Skill -> Read -> Host create -> Read -> Write -> AskUserQuestion -> answer -> Write -> Host validate`，turn succeeded | 不通过：成品虚构期号、具体时间、主持人经历、往期内容、节目规模和地点等大量业务事实 | `91e1711c-1910-4797-bb3e-6ef59d8f241a` |
| 5 | Vercel Design | 只提供「北辰 API」Q2 指标、两个方案、报告顺序和确认交互 | 2 分 44 秒、14 步、1 次 Write；Host/Canvas/响应式/Network 正常，期间有冗余 Glob、Bash 失败和 6 个 TaskCreate | 不通过：核心确认操作因生成 HTML 的属性拼写错误抛出 TypeError，没有显示当前选择 | `8e0494d4-2e49-4b63-bc70-e54d09394f4c` |

这里的“运行时成功”不等于“真实验收通过”。只有平台链路、需求事实、核心交互和产物检查同时通过，才计为自然任务通过；Provider 失败、平台误拒绝和模型/Skill 产物缺陷分别归因，不互相抵消。

## 评测方法问题

### EVAL-001 用户 Prompt 混入平台执行指令

#### 现场证据

- 五个首轮 Prompt 全部显式要求“完成 Host 校验”；任务 5 进一步写入“使用 Host 创建三页项目”“校验 Host Contract”“在 Canvas 中分别可预览”。
- 任务 1 和任务 4 的恢复消息直接规定“写入 HTML 后立即调用 Host 校验”“不要再修改文件，只重新运行 Host 校验”。这些消息适合定向诊断 completion fence，不是正常用户对产品的表达。
- 部分 Prompt 还规定“使用当前 Skill”“原生 HTML/CSS/JS”“AskUserQuestion”“先制作 directions.html”等平台或实现机制。
- 运行时 system prompt 已经直接提供 selected Skill、Host 建项、read-before-write、最终校验和完成条件；`HostCompletionGate` 也会拒绝缺少最新校验证据的模型成功。因此把相同要求再写进用户消息既重复，也会掩盖 system prompt、Skill 路由和完成门是否独立有效。

#### 影响

- 当前 5/5 结果只能说明模型在强提示下能走通链路，不能回答“用户只描述业务需求时，平台是否仍会自动加载 Skill、创建项目、生成 Canvas 并完成校验”。
- Prompt 同时充当输入和测试脚本，产生验证污染：待验证行为已经被答案式地提示给模型。
- 恢复消息中的精确工具顺序会夸大平台恢复体验；真实用户更可能只说“继续完成”或补充业务方向。

#### 修正后的验收合同

1. 用户消息只包含业务目标、内容事实、业务约束和期望交互，不出现 Skill 名、Host、Host Contract、Canvas、工具名、文件路径、HTML/CSS/JS 或工具顺序。
2. Skill/设计库选择是 UI 会话前置条件，不伪装成用户文本。
3. `Skill -> Host create -> Read -> Write/Edit -> Host validate -> terminal`、Canvas 状态、SSE、Console、Network 和 bootstrap 一致性全部作为平台侧观察断言，不写入 Prompt。
4. 正常任务与故障恢复分开。只有专门的 recovery case 可以注入“继续完成”，且不指挥具体工具；completion fence 的定向诊断保留为独立工程测试，不计入自然任务通过率。
5. 只有自然 Prompt 在无额外 steer 下达到可验证终态，才计为真实用户验收通过；受控链路结果继续保留用于定位回归，不与自然任务合并计数。

Prompt 角色边界固定如下：

| 层级 | 应包含内容 | 不应包含内容 |
| --- | --- | --- |
| User prompt | 业务目标、已知事实、业务约束、期望交互 | Skill 名、Host、Canvas、工具名、文件路径和调用顺序 |
| System prompt | 平台权限、selected Skill、Host lifecycle、事实边界和完成不变量 | 某个验收任务的答案、业务事实或测试专用恢复步骤 |
| Skill | 设计判断、领域工作流、参考资料和 review 标准 | 平台目录、权限、Host tool sequencing 和运行时状态机 |
| Harness assertions | tool/event 顺序、Host 证据、Canvas、SSE、Console、Network 和刷新一致性 | 注入到 user prompt 的执行提示 |

因此，“Host 校验出现在 system prompt”是正确的平台职责；“Host 校验由测试者伪装成用户要求”才是本问题。若轨迹查看器展示组合后的模型上下文，必须保留 `system`、`user`、`skill` 标签，不能把拼接结果称为用户 Prompt。

#### 五维审查

1. **硬编码风险**：不按五个 Skill ID 或固定中文句式判断 Prompt 是否自然；污染词仅用于评测用例的静态审计，不进入产品运行时。平台断言读取结构化 tool/event/status，不匹配输出文案。
2. **特例/补丁风险**：不删除某一句“Host 校验”后继续沿用其余强提示。规则统一约束所有设计任务：用户意图和平台执行机制分层，恢复测试与正常任务分组。
3. **回归与边界**：自然 Prompt 可能暴露未建项、未校验、错误 Skill 路由或无 Canvas 等此前被强提示遮蔽的问题；这些应作为真实平台/Skill 结果记录，不能再用追加工具指令把任务“救过”。详细业务事实仍允许出现在 Prompt，它们不是平台指令。
4. **改动位置**：修复位于浏览器验收用例和结论口径，不在 Web 发送前改写用户文本，也不在 Agent Core 删除必要的 system prompt。Host 完成不变量继续由 `HostCompletionGate` 执行。
5. **通用性与抽象程度**：采用“自然输入 + 外部轨迹断言”的通用评测结构，无需为每个 Skill 写运行时策略。未来自动化时可复用同一用例 schema：`preconditions`、`userPrompt`、`traceAssertions`、`artifactAssertions`。

#### 验证状态

- [x] 审计 5 个成功 session 的全部 user message，确认不是单个 Prompt 特例。
- [x] 确认 selected Skill、Host lifecycle 和 completion gate 已由平台 system prompt/代码提供，不需要用户重复指挥。
- [x] 使用五条仅含业务意图的 Prompt 串行复验（已完成 5/5 执行，0/5 完全通过）。
- [x] 对自然会话 bootstrap 逐条核对：持久化 `message.role=user` 文本与 UI 提交内容一致，不含 Host、Canvas、工具名、文件路径或调用顺序；这些内容只出现在 system prompt 或外部轨迹断言中。
- [x] 将自然 Prompt 的通过率、失败轨迹和新问题独立记录，不复用受控任务的 5/5 结论。

## 环境观察

### ENV-001 默认数据目录仍是旧 schema

- 现象：Server 使用默认 `.data` 启动时拒绝 schema v2，要求 schema v4。
- 结论：符合本次明确的非兼容策略，不是运行时缺陷；旧数据没有被删除或自动迁移。
- 处理：本轮使用 `DESIGN_AGENT_DATA_ROOT` 指向 `mktemp -d` 创建的独立目录。
- 硬编码审计：临时绝对路径只存在于当前进程启动参数，不写入源码、文档合同或默认配置；正式配置入口仍是环境变量。
- 遗留：README 已说明 schema 不匹配时拒绝启动，但开发者首次运行旧工作区时仍需要主动选择新 data root。

## 平台问题

### E2E-001 reasoning/text 共用 part ID 导致首轮失败

#### 现场证据

- Session：`de82bd38-bca9-4c77-9dbe-a92981fb0ac5`。
- 用户可见结果：任务运行约 29 秒后显示“Agent 执行失败”，没有 Canvas。
- Server 错误：`Part <id> cannot change type from reasoning to text`。
- 触发序列：网关在同一个 content block index 上先发送 `thinking_delta`，随后发送 `text_delta`，中间没有新的 `content_block_start`。
- RuntimeStore 拒绝类型漂移是正确防线；错误发生在 Agent Core 的 SDK event projection。

#### 根因与修复

旧映射只使用 `content block index -> partId`。index 是单条 Provider stream 的位置提示，不是跨语义类型、父工具调用和消息阶段的稳定 identity。

最终修复使用仅存活于当前完整 assistant 消息之前的 typed binding：

```text
{ parentToolUseId, streamContentBlockIndex, semanticKind, partId }
```

其中 `semanticKind` 只允许 `reasoning | text | tool`。流式 start/delta 先按 parent、index、kind 精确复用；完整 assistant 优先精确认领，在兼容网关改变最终 content index 时，再回退认领同 parent、同 kind 的尚未认领 binding。完整 assistant 处理结束后清空 binding，下一条 assistant 不能复用上一条消息的 part ID。RuntimeStore 的 part 类型不可变约束保持不变。

第一阶段只增加 typed index，虽然消除了 reasoning/text 类型冲突，但浏览器恢复轮次暴露出第二个边界：流式 text 使用 index 0，而完整 assistant 中 text 位于 index 1，finalization 因而生成重复 text part。这个现场反例说明 Provider index 只能用于消息内优先匹配，不能当稳定 identity。

#### 1. 硬编码风险

- 没有针对失败 session ID、模型名、中文文案或某个固定 index 写分支。
- `reasoning | text | tool` 来自平台公开的 `AgentPart` 判别联合，不是随意写死的 Provider 字符串列表。
- binding 使用结构化字段比较，没有分隔字符串或 JSON key 约定；它只存在当前 run 的内存中，不成为持久协议。
- 没有新增超时、路径、端口、密钥或环境变量。

#### 2. 特例/补丁式修复

- 没有匹配 MiniMax、特定错误文本或 `index === 0`。
- 规则表达的是一般不变量：不同语义类型不能共享 part identity；父工具调用也必须隔离。
- 未放宽 RuntimeStore 来吞掉错误，因为那会让刷新后的 part 类型和 live UI 不一致。

#### 3. 回归与边界

- 正常流：`content_block_start -> delta -> assistant final` 仍按同一 typed binding 复用。
- 索引漂移：final index 与 stream index 不同，仍可按同 parent、同 kind、未认领状态复用；不会产生重复 text。
- 消息边界：完整 assistant 后立即释放 bindings；下一条 assistant 的相同 parent/index/kind 会获得新 ID。
- UUID 抖动：同 kind、同 parent、同 index 仍合并，不会恢复“一词一行”。
- 同 index 类型切换：reasoning/text/tool 分离，不再产生类型漂移。
- Sub-Agent/父工具：parent ID 已进入 key，避免主 Agent 与嵌套调用碰撞。
- 空值：主 Agent 的 parent 使用 JSON `null`，不会和字符串 ID 冲突。
- 数据量：数组生命周期限制在单条 in-flight assistant message；元素数量与该消息实际 content blocks 成正比，完整消息后释放，没有跨 turn 增长。
- 接口语义：只改变 Agent Core 内部 `SdkMessageContext.streamParts` 的表示；shared DTO、HTTP、SSE 和 RuntimeStore schema 均未改变。
- 需同步复测：SDK stream dedupe、tool input finalization、Agent terminal、真实浏览器原场景。

#### 4. 改动位置

- 修复位于 `packages/agent-core/src/sdk-message-handler.ts`，这里拥有 Provider event 到平台 part 的 identity 解释权。
- 未在 Web reducer 按错误字符串去重，也未在 Server Repository 层改写类型，避免跨层补丁。
- RuntimeStore 继续只执行通用持久化不变量，不理解 Provider 的 block index。

#### 5. 通用性与抽象程度

- `findStreamPart()`、`bindStreamPart()`、`claimStreamPart()` 和 `streamPartKind()` 是 SDK 投影模块内的最小复用抽象，start、delta 和 final 三条路径共享。
- 没有引入通用 event framework或策略注册表；当前语义类型是封闭联合，额外抽象不会减少复杂度。
- 若未来增加 image/document 等 AgentPart 类型，应扩展判别联合和映射函数，并由 TypeScript/回归测试共同约束。

#### 验证状态

- [x] 真实浏览器复现原错误。
- [x] 修复前新增测试稳定失败。
- [x] 修复后 `sdk-stream-dedupe`、`sdk-tool-input`、`agent-stream-terminal` 的定向测试通过（2026-08-03 当前运行：3 files / 32 tests）。
- [x] Agent Core typecheck 通过。
- [x] 任务 1 成功 turn 为 `succeeded`，Host `issues: []`，Canvas done 且 iframe 非空。
- [x] 刷新后 bootstrap 与 live projection 一致；最终 assistant 无重复 text/reasoning part。
- [x] 全屏 Canvas 打开成功，生成页交互能更新 pressed、CTA 和 live status。
- [x] 修复后刷新 Console 无消息，Network 无 4xx/5xx。
- [x] 五任务完成后全仓 typecheck、test、build 与 `git diff --check` 通过。

### E2E-002 Canvas 完成后仍显示等待文案

#### 现场证据

- 任务 1 成功 turn 已是 `succeeded`，Host 校验 `issues: []`，Canvas `status: done`，iframe 实际渲染非空。
- 但 bootstrap 中 `description` 仍为 `moke/pages/home.html — waiting for page content`，完成后的全屏预览按钮 tooltip 因而继续宣称正在等待。
- 根因链路：Scanner 在 `canvas.page_generating` 中把临时状态写入 `description`；Server 创建 `done` projection 时又继承旧 description。

#### 修复与五维审查

1. **硬编码风险**：移除 Scanner 中写死的英文等待模板。生成态已有结构化 `status: generating`，Web 也已有中文生成态，不需要第二份字符串状态。没有新增端口、路径、超时或配置。
2. **特例风险**：没有匹配任务 1 的 page ID、路径或旧文案。规则是 `canvas.page_generated` 产生完整 done projection，不继承上一个生命周期状态的临时字段。
3. **回归与边界**：generating/error/incomplete 的展示不变；done 仍保留 title、path、revision、contentUrl、deviceType。若未来需要持久的页面业务描述，应把 `description` 明确加入 `PageGeneratedDataSchema` 并由生成事件提供，不能隐式继承旧状态。
4. **改动位置**：Scanner 停止制造冗余状态文案；RuntimeStore 在 AgentEvent -> 公共 CanvasPage 的投影边界清理旧字段。没有让 Web 根据英文文案猜状态，也没有修改 reducer 的完整 projection 语义。
5. **通用性与抽象**：直接使用现有 discriminated status，不增加状态文案策略或 Canvas framework。该规则覆盖所有项目、页面和恢复轮次。

#### 验证状态

- [x] 浏览器与 bootstrap 复现 `done + waiting description` 的矛盾。
- [x] Agent Core Scanner 定向测试通过（包含在当前 3 files / 32 tests 运行中）。
- [x] Server RuntimeStore generating -> done 投影回归测试通过（当前 1 file / 44 tests）。
- [x] Server 启动 reconciliation 后任务 1 Canvas done projection 不再含 description，tooltip 为“点击全屏预览”。

### WEB-001 AskUserQuestion 自定义答案缺少表单身份

#### 现场证据

- Chrome Console issue：`A form field element should have an id or name attribute`。
- 定位到 `Workspace.tsx` 的“其他答案”文本框；它有 `aria-label`，但缺少浏览器表单身份。

#### 修复与五维审查

1. **硬编码风险**：`name="ask-user-other"` 是字段语义，不包含 session/question 特例；`id` 由当前问题索引派生，在单个面板中唯一。输入长度继续使用已有 `CUSTOM_MAX_LEN`。
2. **特例风险**：没有屏蔽 Console 文案或只对某个问题 ID 生效，所有 AskUserQuestion 自定义答案共用同一结构。
3. **回归与边界**：不改变 value、选中、键盘、提交或多题切换逻辑；当前只渲染一个问题页，因此索引 ID 不会冲突。
4. **改动位置**：属性位于实际 input 组件，不在全局事件层或浏览器脚本中补丁处理。
5. **通用性与抽象**：单个字段不需要表单 ID helper；若未来同屏渲染多个问题，再把 question occurrence identity 作为组件参数纳入 ID。

#### 验证状态

- [x] 浏览器复现 Console issue。
- [x] Web typecheck 通过。
- [x] 任务 4 真实问题面板中确认字段 identity，刷新后 Console 不再出现该 issue。

### WEB-002 Web shell 缺少 favicon 导致刷新必现 404

#### 现场证据

- 任务 1 修复后刷新，业务 HTTP、Canvas 和字体请求均成功，Console 仍有一个资源 404。
- Network 精确定位为 `GET /favicon.ico`，与 session、Provider 或生成页面无关。

#### 修复与五维审查

1. **硬编码风险**：favicon 路径是 Web root 的标准资产合同；SVG 与 ICO 都派生自现有 `BrandMark` 几何。资产中的中性色属于静态品牌资产，不是运行时主题或错误分支。
2. **特例风险**：不屏蔽 Console 404，也不针对 Chrome；HTML 用标准 `rel="icon"` 明确声明所有浏览器共用的资源。
3. **回归与边界**：只影响文档头部资源发现；不改变 SPA route、API proxy、缓存或运行时状态。构建需确认 public asset 被复制。
4. **改动位置**：favicon 位于 `packages/web/public`，引用位于 Web HTML shell；没有放入 React 组件或 Server 静态路由特判。
5. **通用性与抽象**：单个品牌资产不需要 asset registry。未来换品牌只替换该文件和现有 BrandMark 即可。

#### 验证状态

- [x] Network 定位原始 404。
- [x] Web build 成功且 `dist/favicon.svg`、`dist/favicon.ico` 存在。
- [x] 主 SPA 刷新后 Console 无消息，Network 无 4xx/5xx。
- [x] 未声明 favicon 的生成页面直接打开后 `/favicon.ico` 返回 200，Console 无消息。

### BUILD-001 生产构建未产出 Inter 字体文件

#### 现场证据

- Web build 成功但报告七个 `./files/inter-*.woff2 didn't resolve at build time`。
- `dist` CSS 保留七个相对 `./files/...` URL，`dist` 中没有对应字体文件；生产部署会请求不存在的资产。
- 字体源文件实际存在于 `@fontsource-variable/inter` 包内，问题不是依赖缺失，而是包 CSS 没有进入 Vite 的模块资产解析路径。

#### 修复与五维审查

1. **硬编码风险**：不复制固定版本的 node_modules 路径，也不枚举七个字体文件；继续使用 package export `@fontsource-variable/inter`。
2. **特例风险**：不忽略 build warning。由 JS 应用入口导入字体 CSS，所有 package CSS 内的 URL 统一交给 Vite 解析，适用于包升级后的字体集合变化。
3. **回归与边界**：字体声明内容、family 和 unicode-range 不变；只改变构建归属。需验证 dev 字体仍加载、build 无 unresolved warning、dist 包含 hash 字体文件。
4. **改动位置**：外部资源依赖放在 `main.tsx` 应用入口；`index.css` 保留 Tailwind 和项目样式，不承担第三方资产打包副作用。
5. **通用性与抽象**：无需字体复制脚本或 Vite alias。包入口已经是最小稳定抽象。

#### 验证状态

- [x] build warning 与缺失 dist 文件已复现。
- [x] Web build 无字体 unresolved warning，dist 产出七个带 hash 的 woff2。
- [x] 浏览器刷新字体请求成功，Console/Network 无错误。

### BUILD-002 主 JS chunk 超过默认 500 kB 提示线

- 当前生产构建主 JS 约 610 kB（minified），Vite 给出 chunk size warning。
- 现场没有首屏性能、网络条件或模块归因基线，不能据此判断是用户可感知回归，也不应通过提高 `chunkSizeWarningLimit` 掩盖。
- 暂只记录。五任务完成后若做性能优化，应先用 bundle analyzer 和浏览器 trace 划分 Skills/Settings/Markdown/Canvas 等候选边界，再决定 route/modal lazy loading；不能写死 manualChunks 包名清单作为补丁。

## 模型/Skill 观察

模型长 reasoning、重复规划、虚构业务事实等只记录，不作为平台修复条件。只有权限、事件、工具调用、持久化、恢复、Canvas 或错误投影出现错误时才修改运行时。

### MODEL-001 Provider 在 Write JSON 流中多次断开

- 任务 1 的初始 turn 和两次 recover 都在 `Write` 的 `input_json_delta` 阶段返回 `Connection closed mid-response`。
- 平台均持久化为 `provider_error`，Canvas 从 generating 正确收敛为 error，“继续完成”可创建新的恢复 turn；没有出现工具假成功或 Host 门放宽。
- 紧凑 steer 后同一 session 成功完成 Write、Host 校验和 terminal，说明平台恢复链路可用。
- 分类：Provider/模型稳定性观察，暂不修改 timeout、Write、Host completion 或权限策略。

### SKILL-001 模型输出包含明确占位数据

- 用户要求不增加统计和收费事实，最终页面没有这两类信息，但模型自行生成四条明确标注的占位文稿和相对时间。
- 这是 Skill/模型对“最近文稿列表但无数据”约束的取舍，页面已标注“占位内容 · 未接入真实文稿”；记录但不作为平台运行时修复。

### TASK-002 风格目录轨迹与权限确认

- 真实工具序列：`Skill -> Read x3 -> create_design_project -> Read scaffold -> Write -> validate_host_contract`。
- 前三个 Read 分别用于 Skill 路由/风格映射和选中风格文档；建项后的 Read 是 SDK Write 前置已读约束。未观察到重复读取同一路径、permission denial、权限弹窗或失败重试。
- Skill 内部绝对路径在公共 tool projection 中被清空；workspace Read/Write 显示为 `/workspace/...`。这符合内部路径不进入浏览器 DTO 的边界，不是 tool input 丢失。
- 新 Canvas 在 generating 阶段无 waiting description；Write 成功后直接转为 done，Host 校验完成后 turn succeeded。
- 全屏预览组合筛选实测：`官网 + 全部` 得到 2 条；再选 `待发布` 得到 0 条及 `role=status` 空状态。Console 无消息，Network 无 4xx/5xx。

### SKILL-002 风格目录违反“只使用四条事实”的内容约束

- 模型规划阶段主动加入日期、在线状态、问候、副标题和进度列；最终页面实际出现固定日期、三个活动进度百分比、四条活动说明等输入外事实。
- 最终回复仍声称活动表“严格使用四条事实”，与实际 Canvas 不一致。
- 分类：Skill/模型指令遵循问题，不是工具权限、事件、持久化或 Canvas 平台缺陷。本轮记录，不修改运行时，也不以错误字符串或 Skill ID 添加平台拦截。

### TASK-003 Taste 移动端轨迹确认

- 真实工具序列：`Skill -> Read checklist -> create_design_project(mobile) -> Read scaffold -> Write -> validate_host_contract`。
- Canvas 从 generating 转为 done，bootstrap 的 `deviceType` 为 `mobile`；Host 校验无 issue，turn succeeded。
- 以 Chrome DevTools 模拟 `390x844x1,mobile,touch` 直接打开页面，完整截图非空；Console 无消息，Network 无 4xx/5xx。
- FAQ 的原生 `<details>` 展开成功；固定底部报名按钮点击后变为 disabled，`role=status` 同步播报结果。

### SKILL-003 Taste 自行扩展路线和报名业务语义

- Prompt 明确“只使用这些活动事实”，模型仍新增刊号、年份/星期、路线地标、分段距离、结束时间、耳麦/路线单、天气/取消规则和出行建议。
- CTA 点击后宣称“已预留名额，工作人员会通过短信确认”，平台并没有真实报名后端；这是高风险的虚假业务成功反馈。
- 模型在最终回复承认路线和距离是“合理外推”，说明不是平台数据污染，而是 Skill/模型主动扩写。
- 分类：Skill/模型问题。本轮只记录；不能在 Web/Server 根据“短信确认”文案做特例过滤。更通用的后续方向是给设计任务增加事实保真评估或由 Skill 明确区分 `provided fact / placeholder / inferred copy`。

### E2E-003 SDK 重连把一个未完成工具块投影成多个 pending 工具

#### 现场证据

- 任务 4 第三次恢复在同一 assistant 消息、同一 stream index 上约每 53 秒收到一次新的 `tool_use` ID；前一个 Write 从未得到完整 input 或 tool result。
- 浏览器的活动摘要从 `写入 ×2` 增长到 `写入 ×5`；bootstrap 确认 Server 真实持久化了 5 个不同 part ID 的 pending Write，不是 Web 重复渲染。
- SQLite 事件序列显示五次 `part.upsert` 均属于同一 message，时间依次为 1785728833531、1785728887048、1785728940871、1785728995966、1785729053739；Provider 最后整体断流。
- 新轮次修复后，同类 Provider 断流全过程只保留一个 pending Write，UI 不再增长。

#### 修复与五维审查

1. **硬编码风险**：没有识别 `Write`、53 秒、Provider 名、错误文案或重试次数。identity 只由公开 stream 结构的 `parentToolUseId + content block index + semantic kind` 决定。
2. **特例/补丁风险**：同一未闭合 assistant 消息内，重复 `content_block_start` 复用 part ID；不同 index 的真实并行工具仍保持独立。完整 assistant 到达后清空 binding，下一条消息重新分配 ID。
3. **回归与边界**：覆盖 UUID 抖动、重复 text start、重复 tool start、final index 漂移、不同 kind 共用 index、父工具隔离和消息边界。Server 只允许尚未执行的 `pending -> pending` tool identity 重绑定；进入 running/terminal 后仍禁止修改身份。
4. **改动位置**：SDK 重连语义在 Agent Core stream projector 处理；pending identity 的持久化不变量在 RuntimeStore 处理。没有在 Web 按工具名去重，也没有删除历史事件。
5. **通用性与抽象**：复用现有 typed `StreamPartBinding`，没有增加 Provider adapter、重试策略表或全局去重框架。该规则同时适用于 Read、Write、Bash、MCP 和未来工具。

#### 验证状态

- [x] 真实浏览器和 SQLite 事件稳定复现同一消息 5 个 pending Write。
- [x] 回归测试修复前稳定失败：重复 text start 与重复 tool start 分别产生 2/3 个 part ID。
- [x] 修复后 Agent Core 3 files / 33 tests 通过，Agent Core typecheck 通过。
- [x] RuntimeStore 47 tests 通过，Server typecheck 通过。
- [x] 真实失败轮次只持久化一个 pending Write。

### E2E-004 Server 启动扫描把失败 Canvas 复活为 generating

#### 现场证据

- 任务 4 的 session 和最新 turn 都已是 `provider_error/failed`，两个 Canvas 也已由终态收敛为 error。
- Server 重启后，startup workspace scanner 看到两个 skeleton HTML，bootstrap 变为 `session idle + lastResult error + Canvas generating`，UI 同时显示“执行失败”和“页面生成中”。
- 根因不是 Scanner 对文件内容判断错误，而是 `RuntimeStore.reconcileCanvas()` 把无 owner 的 filesystem skeleton event 当作 active run 的 generating event 应用。

#### 修复与五维审查

1. **硬编码风险**：没有检查 session ID、错误码、HTML 字节数、文件名或启动时间。状态转换只依据结构化 filesystem readiness 与现有 Canvas terminal status。
2. **特例/补丁风险**：filesystem reconciliation 的 skeleton 统一投影为 `incomplete`；已有 error/incomplete 保留，ready HTML 仍可升级为 done。只有 active turn 的 Agent event 可以产生 generating。
3. **回归与边界**：新发现 skeleton、done 文件退化为 skeleton、已有 error/incomplete、ready revision 更新和 inventory 删除仍有明确语义；reconciliation 继续幂等。不会让错误页指向已失效的 done revision。
4. **改动位置**：Scanner 只报告磁盘事实，不理解 session 生命周期；Server RuntimeStore 在持久化 reconciliation 边界决定无 owner 状态。没有让 Web 根据 session error 猜 Canvas 状态。
5. **通用性与抽象**：新增的是 RuntimeStore 私有 reconciliation projection，不改变 AgentEvent/SSE/shared schema，也不增加 startup flag 到通用 Scanner API。

#### 验证状态

- [x] 真实重启复现 `idle/error + generating` 矛盾。
- [x] 新增“failed Canvas 不被复活”和“新 skeleton 为 incomplete”回归用例。
- [x] RuntimeStore 47 tests 与 Server typecheck 通过。
- [x] 修复热重启后浏览器不再显示 generating；此前已被旧代码覆盖的数据按磁盘事实收敛为 incomplete。

### TASK-004 花叔三方向轨迹与交互确认

- Session：`28c5079e-f078-43c3-84e7-4a390b97bde1`；最终成功 turn：`b3be7d01-8bae-4a59-bca3-45f37e1de7eb`。
- 初始/恢复轨迹多次在 Write input JSON 中断；压缩 steer 后轨迹为 `Write directions -> AskUserQuestion -> answer B -> Write home -> Host validate -> Edit directions -> completion fence failure -> Host validate only -> succeeded`。
- directions Canvas 实际渲染 A 潮线、B 夜航、C 切片三种明显不同的真实初稿，不是文本选项占位；选择 B 后 home Canvas 为 done，最终 Host 为 2/2 ready、0 issues。
- AskUserQuestion pending UUID 可在 bootstrap 恢复；其他答案字段实测为 `id="ask-user-other-0"`、`name="ask-user-other"`，刷新后的 Console 不再出现 form field id/name issue。
- 全屏桌面预览为 1280x800，首屏非空；点击“收听最新一期”从 hero 平滑定位到 listen 区，周三状态高亮可见。
- 成功后 hard reload 的 bootstrap 保持两页 done；Console 仅 Vite/React dev 信息，Network 120 个请求均为 200/304，无 4xx/5xx。

### MODEL-002 Provider 对较大 Write input 持续断流

- 任务 4 初始轮、两次 resume 和一次普通 steer 均在 Write JSON 阶段返回 `Connection closed mid-response`；其中一次 SDK 内部重连持续约 4 分 35 秒。
- 将方向板约束为小于 8KB 后，6007-byte Write 成功，之后 11303-byte home Write 也成功，说明平台权限、Write 执行和 Host 通道可用；连接稳定性与单次生成形态相关。
- 平台正确持久化 provider_error、允许 recovery，并通过 E2E-003 修复避免把重连尝试伪装成多次工具调用。本轮不增加自动重试、超时或按 HTML 大小切换工具的隐式策略。

### SKILL-004 Host 校验后继续修改导致 completion fence 拒绝成功

- 模型先获得 Host `ok: true`，随后为清理 directions CSS 又执行 Edit，最终仍声称 Host 已通过。
- completion gate 检测到 latest workspace mutation 晚于 latest validation，把 turn 标记为 `completion_incomplete`；再次明确要求“只校验、不修改”后成功。
- 分类：Skill/模型工具顺序问题。平台 fence 行为正确，不能因为页面已能渲染就放宽为 success。
- 同一回复还声称“我没有浏览器渲染能力”，与宿主 Canvas 能力不一致；以及主动提出生成肖像/接入链接，属于回复质量问题，不作为平台修复。

### TASK-005 Vercel 三页报告轨迹与交互确认

- Session：`fc6a2d96-6eef-449d-8af1-67f54d5471c4`；turn：`674bddbc-bbca-47a0-9b41-dc46d6d6751f`；终态 `succeeded`，UI 显示 `已完成 5m 18s · 12 步 · 3 写入`。
- 真实工具序列：`Skill -> Read brand guide -> Glob project-assets(error) -> Glob fallback -> create_design_project -> Read x3 -> TaskCreate x4 / TaskUpdate -> Write overview -> Write incidents -> Write decision -> validate_host_contract -> terminal`。
- Host 把 Skill manifest 声明的 `assets/vercel-brand.css` 复制到项目；三个 Canvas 均为 done，Host 返回 3/3 ready、`issues: []`。
- 概览页成功率/p95 延迟 tab 实测切换，ARIA selected、折线标签和说明文字同步更新；事故页“全部/有事故”筛选后只保留 W1、W3；概览、事故、决策导航与“返回概览”均实际跳转成功。
- 全屏预览从 1/3 连续切换到 3/3，三个 iframe 都非空；决策页截图显示真实 Vercel 品牌资源，未出现空白画布或宿主遮挡。
- 直接页面 Console 无消息；19 个页面/字体/CSS/Logo 请求全部 200。Host hard reload 后最终回答、3 个 Canvas、revision 和 terminal projection 与刷新前一致。

### E2E-005 公共工具文本把普通斜杠误脱敏为路径

#### 现场证据

- TaskCreate 原始描述中的 `99.95% / 240ms / 3 / 48` 被公开投影成 `99.95% [path] 240ms [path] 3 [path] 48`。
- `全部/有事故` 被投影成 `全部[path]`；同类风险也覆盖导航标签、比率、复合名词和紧凑指标。
- RuntimeStore 单函数反馈环稳定复现，排除 Web 二次替换、SDK 原事件改写和重复序列化；根因是 POSIX 正则允许 `/` 后零字符，并把非 ASCII 文字视为路径边界。

#### 修复与五维审查

1. **硬编码风险**：没有匹配 TaskCreate、Vercel、当前指标、中文短语或 session ID，也没有把 `/tmp`、`/api` 等首段做 allow/deny list。路径字段由 schema key 决定，prose 只识别 configured workspace root 和无歧义路径形式。
2. **特例/补丁风险**：`file_path/path/output_path` 统一走 `publicToolPath()`；普通文本不再猜测任意 POSIX token 是文件路径，只替换已知 workspace root、`file://`、Windows drive 和 UNC。`/api/health`、`/tmp` 与自然斜杠因此都按文本保留。
3. **回归与边界**：新增空格/紧凑指标、中文复合词、导航标签、事故 ID、root-relative route 和单段 POSIX prose 对照；typed path 继续做 workspace containment，Windows drive、UNC 和 file URI 继续脱敏。旧运行记录已在写入时丢失原斜杠，无法安全反推；当前无兼容要求，因此不按文案猜测回填历史数据。
4. **改动位置**：修复位于 RuntimeStore 的 AgentPart -> browser-safe Part 投影边界，该层同时拥有公开字段白名单和本地路径脱敏职责；未在 Web 展示层替换 `[path]`，也未修改 Agent 内部诊断。
5. **通用性与抽象程度**：只增加 workspace-root 边界替换 helper，没有引入工具名策略表或通用规则引擎。若将来需要更多公开文本实体脱敏，应扩展 typed projection，而不是恢复任意 POSIX 猜测正则。

#### 验证状态

- [x] 修复前 4 个普通斜杠用例稳定失败，且错误输出与真实浏览器一致。
- [x] 修复后定向测试通过；RuntimeStore live event 与 bootstrap 持久化集成用例均保留原始普通斜杠。
- [x] Server typecheck 通过。
- 历史说明：旧 E2E session 保留写入时已经误脱敏的值；原文不可逆，不把该测试数据作为修复后新事件结果。

### WEB-003 全屏预览隐藏背景时仍保留背景焦点

#### 现场证据

- 打开 Canvas 全屏后 Chrome 报错：`Blocked aria-hidden on an element because its descendant retained focus`。
- 被隐藏祖先是 GalleryCanvas，仍持有焦点的元素是触发全屏的 `role=button` 页面卡片。
- 同时 Fullscreen dialog 没有初始焦点；键盘和辅助技术面对的是“背景被隐藏、焦点仍在背景”的矛盾状态。

#### 修复与五维审查

1. **硬编码风险**：使用浏览器标准 `inert`、`requestAnimationFrame` 提交后恢复焦点和 DOM `isConnected` 检查；没有固定毫秒延时、页面序号、标题或 viewport 特判。
2. **特例/补丁风险**：任何 done Canvas、文件菜单打开的注册页和 ad-hoc 文件页都走同一 `openFullscreen/closeFullscreen` 生命周期；不是只修 overview 卡片。
3. **回归与边界**：打开时记录真实 trigger，dialog 挂载后获得焦点；所有 body sibling 由共享 primitive 设置 inert 并恢复原值；首末 focusable 做 Tab loop。关闭时优先恢复原 trigger，文件列表使用不会随菜单卸载的 toolbar trigger，其他失效 trigger 回退 Canvas 根；翻页不覆盖原 trigger，session 切换和组件卸载会清理引用与 animation frame。
4. **改动位置**：焦点与 modal 背景管理属于 Web Canvas 交互层；未在 Server event、Canvas reducer 或生成 HTML 中添加属性。
5. **通用性与抽象程度**：`modalFocus.ts` 只封装 DOM 层的 focusable discovery、Tab 边界和 body inert 生命周期，不耦合 Canvas、页面标题或业务状态；trigger/fallback 仍由调用方持有。它可被其他 portal dialog 复用，但没有引入全局 modal store。

#### 验证状态

- [x] 修复前真实 Chrome Console 稳定出现警告。
- [x] 修复后打开全屏，activeElement 为 `role=dialog`，Console error/warn 为 0。
- [x] 隔离浏览器 context 中连续 60 次 Tab 和 35 次 Shift+Tab，稳定采样均未离开 dialog，包含 sandbox iframe 进入/退出边界。
- [x] 从画布卡片关闭后恢复原 `全屏预览 ...` 卡片；从文件列表打开后恢复仍连接的“查看生成文件”按钮。
- [x] 关闭后 body siblings 的原 inert 值和原 `body.style.overflow` 均恢复。
- [x] 平台自定义视口宽高输入增加语义 `name`；剩余 form-field issue 来自生成 HTML，归入 artifact 质量而非 modal runtime。
- [x] Web typecheck 通过。
- [x] `modalTabTargetIndex()` 的首尾/外部/内部边界共 3 个 Vitest 用例通过；DOM 生命周期由上述 Chrome 回归闭环。

### SKILL-005 Vercel Skill 轨迹包含无效 project-assets discovery

- 模型在读完 Vercel brand guide 后调用 Glob 查找 `project-assets`，得到 `TOOL_RESOURCE_NOT_FOUND`，随后又执行一次 fallback Glob。
- runtime plugin 按设计排除 Host-owned project assets；Skill 也明确要求模型不要读取它们。Host 已依据 manifest 在 create project 时复制资源，因此这两次 discovery 对任务没有贡献。
- 分类：Skill/模型工具顺序问题，不是权限平台缺陷。不能开放 runtime plugin 的 project-assets，也不能按 Glob 错误自动伪造成功；更通用的改进点是缩短 Skill 指令并在轨迹评估中加入“Host manifest asset 不应由 Agent discovery”的断言。

### SKILL-006 生成页排版和外部资源可移植性问题

- 全屏 1280x800 截图中，决策页大号日期 `2026-08-28` 与小号“执行截止”视觉粘连；导航文字间距也偏紧。这是生成 HTML/CSS 的排版质量问题，不是 Host frame 缩放或 Canvas 空白。
- `vercel-brand.css` 继续请求 Google Fonts 与 Vercel Blob Logo；本轮网络全部 200，但离线环境会退化。Host 正确复制了声明资产，远程依赖来自 Skill 资产本身。
- 分类：Skill/设计资产问题，只记录。平台不应重写第三方 CSS URL 或按 Vercel 特例抓取远程资源；若要求离线产物，应把“project-assets 必须闭包其依赖”升级为通用 Skill packaging contract 和安装时校验。

## 自然 Prompt 复验新问题

### E2E-006 图片 MCP 注册名与权限能力名不一致

#### 现场证据

- Taste 自然任务中，SDK 实际发出两次 `mcp__design-agent__generate_image`，均被平台拒绝：`tool is not available for this task kind`。
- `mcpServers` 的注册 key 与 server name 是 `design-agent`，SDK 因而公开带连字符的工具名；权限能力集、`allowedTools` 和日志却写成 `mcp__design_agent__generate_image`。
- `strictMcpConfig: true` 且 `settingSources: []`，可排除外部 MCP 配置或旧用户设置注入；调用名与平台实际注册 key 一致，也不是模型凭空捏造。

#### 根因与修复

同一个 MCP identity 在注册层和授权层有两份手写字符串，分隔符漂移后，合法工具先被 SDK 暴露，再被平台自己的 `PreToolUse` 能力检查拒绝。修复由图片 MCP 模块导出：

```text
IMAGE_MCP_SERVER_ID = design_agent
IMAGE_MCP_TOOL_ID = generate_image
IMAGE_TOOL_NAME = mcp__${IMAGE_MCP_SERVER_ID}__${IMAGE_MCP_TOOL_ID}
```

SDK server name、真实 `tool()` 注册、`mcpServers` key、task capability 和日志统一引用这组 identity。

#### 五维审查

1. **硬编码风险**：工具协议必然需要稳定 server/tool ID，但各只保留一个权威常量；完整工具名由二者派生，实际注册也消费同一 tool ID。没有引入 session ID、Skill ID、路径、端口、超时或错误文案匹配。
2. **特例/补丁风险**：没有同时允许连字符和下划线两个别名，也没有只对 Taste 放行。所有 design task 通过同一 capability matrix 获得实际注册的图片工具；skill authoring 仍不暴露图片工具。
3. **回归与边界**：MCP tool 名会从旧的连字符形式变为下划线形式；当前无用户和兼容要求，可以直接收敛。Host MCP 不受影响；未知工具仍 fail closed；恢复旧 Provider 会话时模型若重放旧工具名会被拒绝，因此浏览器复验使用新 session。
4. **改动位置**：identity 由拥有 `createSdkMcpServer` 的 `mcp-tools.ts` 定义，Agent 只消费；没有在 Web 隐藏权限错误，也没有在 permission hook 做字符串替换。
5. **通用性与抽象程度**：当前只有一个图片 server，不引入 MCP registry framework。若增加第二个自定义 server，应复用“server ID + 派生 SDK tool name”的同一模块级模式，而不是建立与 SDK 重复的动态规则引擎。

#### 验证状态

- [x] 真实自然任务稳定复现两次合法图片调用被平台误拒绝。
- [x] 回归断言 `mcpServers` keys 为 `host, design_agent`，task capability 使用下划线工具名且排除连字符工具名。后续权限收口已取消显式 `allowedTools`，所有调用由 mandatory `PreToolUse` 检查。
- [x] Agent Core 定向 2 files / 13 tests 通过，typecheck 通过。
- [x] 重启服务后以新 session `b3a164e1-933b-43d1-b47b-cd31a0ea2127` 重跑自然香氛任务；模型第一次使用非法比例被 schema 拒绝，第二次以 `3:4` 成功调用 `mcp__design_agent__generate_image`，生成 184093-byte JPEG，随后 Host、Canvas、Console/Network 和主 CTA 均完成浏览器闭环。

### SDK-001 `Read.pages = ""` 在 hook 前被内建 schema 拒绝

#### 现场证据

- Taste 首次 Read 调用传入 `pages: ""`，Claude Agent SDK 返回参数校验错误；第二次不带该字段的 Read 成功。
- Agent Core 曾在 `PreToolUse` 中删除空 `pages`，并用直接调用 hook 的单测宣称输入会被修正；真实 SDK 运行证明内建 Read schema 校验发生在该 hook 之前。

#### 处理与五维审查

1. **硬编码风险**：删除只匹配空字符串的 input rewrite，不增加 `"" -> undefined`、特定工具错误文案或模型版本判断。
2. **特例/补丁风险**：不自建一个 Read wrapper 只为容忍 schema-invalid 输入，也不向 system prompt 追加冗长的参数说明。模型已在结构化错误后用合法输入恢复。
3. **回归与边界**：合法 Read/Grep/Glob 仍由统一路径策略规范化和授权；非法 built-in 参数继续由 SDK schema 拒绝。平台无法在 hook 前补写输入，这个边界必须在文档与测试中真实表达。
4. **改动位置**：删除 Agent Core permission policy 中无效的输入修复和误导测试；不在 Web、Server 或 ToolFailureGuard 重试工具。
5. **通用性与抽象程度**：维持 SDK schema 为 built-in tool 参数权威。只有多个模型持续高频产生同类无效输入且 SDK 提供 schema 前 normalization seam 时，才值得增加通用 adapter。

#### 验证状态

- [x] 真实 SDK 轨迹证明原 hook rewrite 没有生效。
- [x] 已删除无效 rewrite 与直接调用 hook 的误导测试。
- [x] 其余 Agent Core 定向测试与 typecheck 通过。

### MODEL-003 Claude Design 自然任务虚构事实并生成伪主操作

- 用户只要求顶部导航、今日写作目标、最近文稿和“继续写作”，并明确禁止补写统计数字、收费信息和运营承诺。
- 成品仍虚构 `2026年8月3日`、`09:42`、账户首字“苏”、多篇文稿标题/正文/编辑日期、具体今日目标和写作时段等业务事实。
- “继续写作”是无事件处理器的 button；浏览器可以聚焦和点击，但没有导航、状态变化或 aria-live 反馈。该结果违反自然任务的事实边界和核心操作要求，所以不能因 Host/Canvas/Console 均成功而判为真实验收通过。
- 分类：模型/Skill 产物问题。平台不应删除日期或按按钮文案自动补事件；应在离线 artifact verifier 中分别检查 supplied-fact closure 和指定核心交互的可观察状态。

### PROVIDER-001 Design Prompts 三轮均在 Write 中途断流

- 首轮和两次 UI“继续完成”都以 `API Error: Connection closed mid-response` 结束，没有可验收 Canvas。
- 每次恢复都创建新 turn；同一轮只持久化一个 pending Write，没有重复 part、重复工具执行、假 success 或错误 Canvas 复活。hard reload 保留失败和恢复状态。
- 分类：Provider/model transport 稳定性。平台恢复链路本轮表现正确；不引入按错误字符串自动重试、固定次数重试或增大 timeout 的补丁。Provider 稳定性应作为独立发布指标。

### MODEL-004 Taste 自然任务轨迹冗长且出现可恢复参数错误

- 最终耗时约 11 分 36 秒、28 步、6 次写入。第一次 Skill 调用缺少 namespace suffix 后失败，第二次使用正确 qualified name 成功；第一次 Read 带无效空 `pages` 后失败，第二次成功。
- 两次图片调用因 E2E-006 被平台误拒绝；模型随后改用大型 inline SVG。产物最终正确保留用户事实和“待确认”边界，FAQ 与报名按钮均有可观察反馈。
- 分类：Skill 名和 Read 参数属于模型输入质量；图片误拒绝属于平台；长推理和多次写入属于模型/Skill 效率。三者必须分别统计，不能用一个“最终 succeeded”掩盖。

### MODEL-005 Huashu 自然任务大规模扩写事实

- 用户只提供节目定位、更新星期、主持人姓名、最新一期标题/主题/时长，并明确禁止平台链接、订阅量、评价、奖项、嘉宾身份和具体发布日期。
- 方向板和最终页仍新增 `2026.08`、`EP 14`、`22:00`、往期 07–13 的标题/时长/人物、主持人职业经历、节目累计时长/城市数、周报发送规则和城市列表；最终回复反而声称“未给具体发布日期”。
- 平台链路正确完成 Question occurrence、回答恢复、路径越界拒绝后的自我修正、Write、Host validation、Canvas 和 terminal；事实扩写不能归因于权限、持久化或事件层。

五维判断：

1. **硬编码风险**：不能在平台按日期、期号、城市名或该 Skill 的文案黑名单删除字符串，合法任务也可能真实提供这些事实。
2. **特例/补丁风险**：不按 `huashu-design`、本 session 或“播客”类别加拦截；同类问题会出现在任何生成任务。
3. **回归与边界**：运行时改写 HTML 会破坏作者意图、脚本和用户真实素材，也无法判断推导、占位与事实之间的语义。
4. **改动位置**：当前只记录在模型/Skill 质量层；后续应在离线 artifact evaluator 比较 supplied facts、derived facts 和 unsupported claims，而不是侵入 Host/Server。
5. **通用性与抽象**：若实现事实闭包检查，应消费结构化任务事实与 artifact 文本，输出证据位置和置信度；不建立按 Skill/业务类别增长的规则表。

### MODEL-006 Vercel 自然任务冗余调用且核心交互失败

- 纯业务 Prompt 自主走通 `Skill -> Read(reference) -> Host create -> Read -> Write -> Host validate -> terminal`，说明用户无需指挥 Host、Canvas 或工具顺序。
- Skill 已明确 `project-assets` 由 Host 安装且不得 rediscover，模型仍多次 Glob 运行时 Skill 路径和 workspace 上级目录；system prompt 已明确 Bash 不可用，模型仍调用 Bash；单页任务还创建 6 个任务项。权限层正确拒绝越界和不可用工具，没有扩大读写能力。
- 页面桌面/390px 布局和 6 个 Network 请求正常，但生成源码把 `data-confirm-name` 写成 `data-confirm-name"`。`fillState()` 查不到节点，点击“确认推荐方案”稳定产生 `TypeError`，没有显示当前选择；Console 精确定位到生成页 `fillState`。

五维判断：

1. **硬编码风险**：不在 Host validator 中匹配 `data-confirm-name"`、按钮文案或这一段 JavaScript；这些都是一次生成中的具体表现。
2. **特例/补丁风险**：不为 Vercel Skill 开放 project-assets 读取、Bash 或 workspace 上级目录，也不让平台自动修补畸形属性。权限拒绝是正确结果。
3. **回归与边界**：Host Contract 保证项目、页面登记、路径和 HTML readiness，不可能证明任意业务 JavaScript 正确；把浏览器行为塞入结构 validator 会产生大量假通过和假失败。
4. **改动位置**：冗余调用归入 Skill/模型轨迹评估；核心操作归入浏览器 artifact QA。该任务不触发运行时代码修复。
5. **通用性与抽象**：未来可让评测用例声明 `artifactAssertions`（操作、预期可观察状态、Console/Network），由隔离浏览器执行；不按页面实现细节写 selector 补丁。

### HARNESS-001 Chrome DevTools 操作出现不可复现的会话偏移

- 在草稿页用 accessibility `click` 选择 Huashu 时曾跳到旧 Taste session；改用页面内原生 `button.click()` 后选择稳定。
- 第 5 个任务从直接生成页切回 Host 后首次 hard reload 曾落到第 4 个 session 并显示其全屏 Canvas；随后显式导航第 5 个 URL，并连续两次 ignore-cache hard reload，hash、会话、Canvas 均保持正确，无法复现。
- 目前按测试 Harness 偏差记录，不修改产品路由。若再次出现，应捕获操作前后的 `location.href`、history length、当前元素、DevTools page ID 和 `popstate/hashchange` 序列，再决定是否存在产品竞态。

五维判断：

1. **硬编码风险**：不按两个 session ID、DevTools page ID 或固定等待时间规避。
2. **特例/补丁风险**：不在产品中忽略某次 hashchange，也不为自动化点击增加隐藏分支。
3. **回归与边界**：路由层补丁若缺少稳定复现，可能破坏真实浏览器的 back/forward 和手工 hash 导航。
4. **改动位置**：现阶段属于 Harness 观测；产品 route hook 只有在原生浏览器操作可复现时才进入修复范围。
5. **通用性与抽象**：自动化应以 URL、session identity 和 DOM 状态作后置断言，失败时保留事件序列，而不是假定工具返回“clicked/reloaded”就代表目标状态成立。

## 后续复杂 Frame 工作流验收

Frame/Section 重构后的 17 Frame、2 Section 自然任务、对象操作、移动 App、hard reload 与预览内
导航证据统一记录在 [`complex-prototype-validation-observations.md`](./complex-prototype-validation-observations.md)。
该轮进一步确认了一个 Harness 限制：缩放 iframe 上的 accessibility-node click 可能落到错误 DOM；
必须用 event target 与键盘激活复核，不能据此删除正常的输入过滤或修改 Host 路由。
