# Design Skill 轨迹观察

本文只记录模型行为和 Skill 表达问题，不把它们混入平台工具链缺陷。平台缺陷、修复和回归结果另见最终技术方案。

> 状态：以下是重构前后不同阶段的历史轨迹证据。最终代码已完成五个代表性 Skill 的受控任务和自然 Prompt 串行运行；`od-craft` 只有历史轨迹，不在本次五任务集合中。
> 最终版本已移除让 Agent 额外读取 `references/system-prompt.md` 的路径；平台不变量由
> Agent Core 直接注入，Skill 只保留方法和任务资料。最终验收边界见
> [`agent-runtime-technical-design.md`](./agent-runtime-technical-design.md#r4-轨迹与浏览器证据的边界)。

## 记录原则

- 模型长思考、重复规划和视觉取舍记录在这里，默认不阻塞后续 Skill。
- 工具被错误授权、错误拒绝、重复执行、错误投影或事件失序属于平台问题，不在这里降级处理。
- 每条记录保留会话 ID，便于回看原始 SDK transcript。

## design-prompts

- 会话：`e956bd44-ba53-450d-bbc0-68b9fa54088f`
- 简单单页任务曾创建不必要的任务清单；Skill 已收紧为简单任务直接完成。
- 资料读取范围偏大；Skill 已改为只读取完成当前任务所需的最小参考。
- 自然 Prompt 会话 `21519e67-16d2-4665-a92a-46a229a2d21f` 的首轮及两次恢复均在 Write 中途发生 Provider 断流，没有形成可评价产物。这不是 Skill 质量结论；平台恢复和错误投影证据另记为 Provider/运行时观察。

## od-craft

- 会话：`5695a020-759a-4ab9-8b78-db57c8366d29`
- Agent 倾向使用 heredoc Python、`node -e`、`xmllint` 做额外自检，与平台提供的 Host 校验能力重复。
- 390px 详情页顶部状态选择器出现横向溢出；Skill 已增加窄屏检查项。

## vercel-design

- 会话：`4dfcd8f6-868b-44d4-b3b0-e481f41f5ca6`（首次运行中止）
- 会话：`044804d9-3b25-4828-bb23-3e46ef8bfe9a`（资产复制平台缺陷复现后中止）
- 会话：`b0781833-6fca-418e-bc57-5119a81e77db`（平台修复后完成）
- 计算、事实边界和缺失数据判断正确。
- 完成轮次在 `create_design_project` 返回完整路径和已安装资产后，仍产生约 5 万字符的单个 reasoning 段，反复规划相同公式、导航位置、状态和布局，约三分钟后才首次写入页面。
- 多次声称“现在开始写”，随后继续复述结构、公式和 CSS 选择；这是明显的模型执行拖延，不是平台工具等待。
- 自行加入了 `2026 Q3 规划 · 草稿`、当前日期、排除视频/头像/离线产物、`72%` 的口径假设等未由用户明确给出的内容。部分内容后来改写为“不确定性”，但最终页面仍保留了若干未经授权的范围和期间表述。
- 为满足“加载状态”，给同步本地计算人为增加 180ms 延迟。这是把状态清单机械映射为交互，不是实际异步需求。
- 最终答复过长，重复页面已有内容和实现细节；对设计任务而言交付摘要应更短。
- 该现象先按模型/Skill 行为记录，不在本轮通过压缩推理或修改模型参数处理。
- 自然 Prompt 会话 `8e0494d4-2e49-4b63-bc70-e54d09394f4c` 没有 Host、Canvas、Skill 名或工具顺序，模型仍自主完成 Skill、reference、Host create、Read、Write 和 Host validate，证明旧受控 Prompt 的平台指令是评测污染。
- 同一自然任务在首次 Write 前产生约 7000 reasoning tokens，违反 Skill 已明确的 project-assets 禁止 rediscovery，多次 Glob 无效路径，调用不可用 Bash，并为单页创建 6 个任务项。权限层正确拒绝这些调用；它们是模型/Skill 执行效率问题。
- 生成页的 `data-confirm-name"` 拼写错误使“确认推荐方案”提交稳定抛出 TypeError，核心操作没有显示当前选择。Host Contract 只验证结构与 HTML readiness，不能把任意业务 JavaScript 的正确性伪装成平台结构保证。

## huashu-design

- 会话：`d87b6ecf-c2ae-4212-95ac-d010d56b9f9e`
- 首轮三方向对比板完成，但最终推荐 A，与用户后来选择 B 无冲突。
- steer 后平台控制通道关闭时，模型错误归因于“内容太大”“响应缓冲区”和文件问题；
  依次尝试 Write、Edit、heredoc、Python、分段 echo、`/tmp` 写入，未根据“只读成功、
  需权限写入失败”的差异识别平台控制面故障。
- 模型在确认最小 `Write('x')` 和最小 shell 重定向仍失败后仍继续尝试，直到 40 回合
  上限。这属于模型止损与诊断质量问题；平台已增加首个 control-stream failure 强制
  终止，暂不通过修改模型思考参数处理。
- 扩展页面时写入了用户未提供的具体日期、星期和权益状态，用户 steer 后才明确要求
  删除；事实边界执行不稳定，需要在后续重跑中继续观察。
- 平台 control stream 缺陷修复后已从同一会话恢复完成四页，Host Contract 校验为
  `pageCount: 4 / readyPageCount: 4 / issues: []`，未再出现 `Stream closed`。
- 恢复过程中仍先加入了用户未提供的日期和状态，经过 steer 才删除；说明事实边界问题
  属于模型/Skill 执行稳定性，不应再归因于平台权限链路。
- 自然 Prompt 会话 `91e1711c-1910-4797-bb3e-6ef59d8f241a` 没有 Host、Canvas、文件或工具顺序；模型自主完成三方向、AskUserQuestion、回答恢复、写入和 Host validation。
- 最终产物严重扩写用户未提供的期号、年月、更新时间、往期标题/时长/人物、主持人职业经历、节目规模、周报规则和城市列表，最终回复仍声称没有补具体发布日期。该结果说明自然输入下事实边界仍不稳定，不能因 turn succeeded 和 Canvas done 判为产物合格。

## claude-design

- 会话：`c5836190-253a-40b1-8201-ae14e9dde4a7`
- 当时链路为 `Skill -> Read(system-prompt) -> create_design_project -> Read(htmlPath) ->
  Write -> validate_host_contract`；除 `Read(system-prompt)` 这个由平台架构造成的冗余调用外，
  successor steer 没有权限失败、重复写入或错误工具替代，Host Contract 为
  `pageCount: 1 / readyPageCount: 1 / issues: []`。最终版本已删除该 reference，平台规则直接注入。
- 单页、明确约束的任务仍产生很长的自我辩论：先定“Quiet Night”，再推翻为“warm dusk”，
  successor 又回到深蓝夜空；多次声称“开始写”后继续枚举结构、色值和 anti-slop 清单。
- 上游系统提示默认要求 `3+ variations`、新任务询问品牌上下文、多个 review skill；本次用户
  已明确单方向和范围，模型虽最终跳过 variations，但仍需要 steer 才明确服从单方向。
- 事实边界执行失败：在“不得补写示例数字”后仍加入 `2026 秋季`、`1-5` 人步进器、
  `10-15 分钟`、`11 位手机号`校验和随机预约编号，还添加了报名顺序、通知方式、
  天气改期等未提供业务规则。最终答复同时声称“未补写任何缺失业务数据”，与产物矛盾。
- 最终答复重复列出完整页面结构、交互和未做事项，明显超过 Skill 自身“只给 caveat 和
  next step”的要求。
- 自然 Prompt 会话 `951b378c-4f4c-4661-bf7d-7c87dd1298cf` 不再向用户消息注入 Host/Canvas/工具顺序，模型仍能自主完成 `Skill -> Host create -> Read -> Write -> Host validate`。但页面虚构日期、账户身份、文稿标题与内容、编辑时间和具体目标；“继续写作”按钮没有可观察行为。该案例说明链路成功与产物合格必须分开判定。

## design-taste-frontend

- 会话：`b4e1a03d-1182-4bcf-afc3-801dd2e1f452`
- 平台工具链完整：`Skill -> create_design_project -> Read(page x2) ->
  Read(.design) -> Write(page x2) -> validate_host_contract`，Host Contract 为
  `pageCount: 2 / readyPageCount: 2 / issues: []`，无权限拒绝、tool error、SSE 断流或
  画布缺页。
- 首次 `Write` 前产生约 1.3 万 reasoning tokens，多次声称“现在写入”后又重新
  讨论布局、色板、字体、设备类别和业务规则；这是模型执行拖延，不是平台卡死。
- Skill 明确声称不适用于密集 dashboard，模型围绕“是否应继续使用 Skill”反复
  自我辩论，但最终没有转换到更匹配的操作台方法。
- 事实边界严重失败：生成 `R-001...R-007`、`LASER-01`、`CNC-01`、
  `3DP-02`、`SAND-01` 等编号，设备类别与数量拆分、`15` 台可预约、材料、
  状态分布、维护故障、班次、工坊区域、时间线事件和预约规则，均未由用户提供。
- 最终答复声称“真实数字仅有 18 / 03 / 07”且“严格遵守边界”，与页面中
  大量新增数字和业务事实直接矛盾。
- 第三次 `Read` 读取 `.design` 后没有产生新决策，Host tool 已返回同等配置且
  `validate_host_contract` 不需要模型先读取该文件，因此属于一次模型冗余调用。
- 最终答复继续重复完整页面结构、色值、可访问性和可选改进，对产物交付而言过长。
- 自然 Prompt 会话 `d5e38e93-1994-4a09-b326-a6838dd64618` 最终成功，但耗时约 11 分 36 秒、28 步、6 次写入。首次 Skill 调用遗漏 qualified namespace、首次 Read 传空 `pages`，均在结构化错误后自我恢复；两次图片调用被平台 MCP 命名缺陷误拒绝，该部分不归因于 Skill。最终产物使用 inline SVG，事实边界、FAQ 和报名反馈检查通过。
