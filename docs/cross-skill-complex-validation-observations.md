# 跨 Skill 复杂任务验证观察

## 1. 目标与边界

本轮验证同一项目在多个成功回合中切换 Design Skill 时，平台能否保持：

- turn 使用用户当次明确选择的 Skill，而不是会话旧值或默认值；
- `design` 内切换 Skill/设计库继续同一个 Provider conversation，不清空产品 session；
- selected Skill 不进入动态 system prompt，也不依赖 Skill 工具或 SDK plugin discovery；
- 多页项目只修改请求范围，未目标页面和共享资源不发生意外漂移；
- 同一页面连续换 Skill 后仍保留完整项目历史，可只读比较并整项目恢复；
- 移动页面的设备外壳只由 Host 或页面中的一方负责；
- Canvas、bootstrap、workspace 和 hard reload 最终一致；
- 工具失败、权限拒绝、重复调用和错误恢复可以从真实轨迹证明。

测试使用本地 active entrypoint 和隔离的新 session。模型长思考、审美判断和 Skill 自身流程问题
单独归类，不作为平台工具链故障。

## 2. 场景设计

| 场景 | 初始 Skill | 后续 Skill | 主要能力 | 状态 |
| --- | --- | --- | --- | --- |
| A：7 页移动 App | design-prompts | claude-design | 同一首页跨 Skill 编辑、单层手机外壳、项目历史 | 历史验证通过，不作为 Provider 复用证据 |
| B：9 页桌面运营 App | design-prompts | vercel-design | 同一 Provider 换 Skill、同 Skill小编辑、live/historical 预览 | 通过 |
| C：三方向流程 | huashu-design | claude-design | 方向选择后的跨 Skill 迭代、历史预览与整项目恢复 | 待执行 |

## 3. 判定方法

每个场景分别核对：

1. session、turn 与持久化 intent 中的 `skillId`；
2. 轨迹中的 Read/Grep/Glob、Write/Edit、Host validate 和失败重试；
3. 修改前后完整项目 revision 与逐文件 digest；
4. `.design` 的 page-level `deviceType/frame` 和 Chrome 实际 frame 数量；
5. bootstrap、SSE、Canvas 历史列表和 workspace 文件的一致性；
6. hard reload 后 Console error/warn 与 Network 4xx/5xx。

## 4. 运行记录

### CASE-A 7 页移动 App跨 Skill编辑

第一次运行 session `a1338608-3475-4ba1-b140-ef6ba2b81ae9` 在安全审计后人工停止：Host 已创建
7 个 `mobile + host` 页面，但首个大 `Write` 长时间停留在 partial input，尚未写入页面。该运行不计
业务结果，保留用于证明平台可以安全终止尚未完成的工具输入。

正式运行 session：`00a834bc-b801-40ce-8493-8511263543c8`。

**初始生成**

- turn `e7806b3a-7ad2-4016-b9c3-c430af068d2d` 持久化 `skillId=design-prompts`；
- 7 页全部为 `mobile + host`，成功 revision 为
  `c340c735bd92f574d6aa28af0d4a859a66a4b7e6e33e665090ee7168d57b05db`；
- 耗时 586125ms，24 步、8 次写入；轨迹含错误 Skill 名后自纠正、一次被拒绝的 Bash、7 次
  skeleton Read 和 8 个 TaskCreate/Update 任务；
- Chrome 7 页全部可见，Network 无 4xx/5xx；生成物有 4 个缺 label 和 3 个缺 id/name 的表单
  issue，归入输出质量；
- 源文件不存在 phone/device/iphone shell 结构，全屏 DOM 只有一层 Host `phone-device`。

**同页换 Skill 编辑**

- 用户在 UI 切换为 Claude Design，turn `cfa2e9e5-5b5c-4296-9a97-88bd6afcf906`
  持久化 `skillId=claude-design`，没有沿用上一轮 Skill；
- 轨迹为 Skill -> Read `today.html` -> Write `today.html` -> Host validate，没有读取其它 6 页；
- 耗时 218851ms，新 revision 为
  `0a00697a1a4a38f5298972c2c202daca8035f143dad05a5e2630756eb44e91d9`；
- 逐文件 SHA-256 只有 `pages/today.html` 变化，`.design` 和其它 6 页完全不变；
- 历史列表恰好包含两个成功 turn 对应的项目版本；选择旧版本只切换只读 iframe，workspace hash
  和 bootstrap current revision 均未变化。

这组运行发生在 Provider 生命周期策略最终调整前，只能证明 Skill 选择、文件隔离和版本语义，
不能作为“切 Skill 复用 Provider”或“prompt cache 前缀稳定”的证据。

### CASE-B 桌面运营 App同页连续换 Skill

正式 session：`6b9e2b18-da39-4ba9-ab51-5fbe31ff985d`。

**Provider 与 Skill 上下文**

- 三个连续 turn 的 Provider session ID 均为
  `b4f77471-f413-48b3-9e76-05c6ae44997d`；产品 session、workspace、历史和用户回答没有重建；
- 第二轮从 `design-prompts` 切到 `vercel-design`，轨迹没有调用 Skill 工具，也没有 SDK plugin
  discovery；新 Skill 正文由 Host 放在当前用户轮次，旧选择被显式覆盖；
- 第二轮只按 Skill 正文读取明确需要的 references，随后 Write 目标页并 Host validate；逐文件
  digest 只有 `alerts.html` 变化，其余 8 个 HTML 不变；
- 第三轮仍使用 `vercel-design` 做普通小编辑，轨迹只有 1 次 Edit 和 1 次
  `mcp__host__validate_host_contract`，没有重复读取 `SKILL.md` 或 references；
- 当前实现使用 SHA-256 context identity 避免向同一 Provider 重复发送未变化的 Skill/设计库上下文。
  Server 重启后首次 resume 会保守补发一次。当前没有持久化 SDK prompt-cache telemetry，
  因此不能把 Provider ID 不变表述成已测得 cache hit。

**Canvas 与全屏预览**

- 第三轮最新完整项目 revision 为
  `c8c2b6b530e776a61e3b98d8156158b7f3a5a665c751740e1557bc2a130d6ffd`；
- 保持打开的 live 全屏 iframe 自动推进到同一 revision，没有继续显示首次打开时的旧 checkpoint；
- iframe 内导航到工单详情后，Host 标题、路径、页码 `4/9` 与 revision 一致；
- historical preview 仍固定在旧 revision
  `5b4e47...`，live projection 更新没有覆盖用户主动选择的历史版本；
- Console 无 error/warn；Network 无 HTTP 4xx/5xx。iframe remount 时一条外部 Google Font
  `ERR_ABORTED` 是被替换请求，不是服务响应错误。

### CASE-C 三方向流程后换 Skill与恢复

待执行。

## 5. 问题清单

待运行后按以下分类记录：

- `PLATFORM-CS-*`：平台工具、事件、状态、权限、版本或 UI 故障；
- `SKILL-CS-*`：Skill 指令冲突、冗余流程或任务理解问题；
- `MODEL-CS-*`：长思考、断流或非确定性模型行为；
- `OUTPUT-CS-*`：最终 HTML 的视觉、响应式、可访问性或交互质量问题。

### PLATFORM-CS-001 Provider 凭据进入子进程命令行

**严重度：高；状态：已修复，待真实新进程复验。**

Agent 把 `.claude/settings.json` 中允许的 Provider 环境项继续放进 SDK `settings.env`。SDK 会把
inline settings 序列化为 CLI `--settings` 参数，因此本机进程列表能够读取认证信息。修复后
`settings` 只包含非敏感 SDK 设置；Provider URL、token、模型映射和 timeout 统一通过 SDK
`Options.env` 进入子进程环境。定向测试断言 inline settings 不含 `env`，timeout 仍位于 process env。

### PLATFORM-CS-002 live 全屏停留在旧项目 revision

**严重度：高；状态：已修复并完成真实浏览器复验。**

真实复现时 Canvas 最新投影已更新，全屏 iframe 仍指向首次打开时的旧 revision。根因不是某个 URL
缓存，而是组件分别维护 `activePage`、预览内容 URL 和 iframe entry URL；live projection 更新只推进
其中一部分。修复将 revision、content URL、iframe entry URL、device 和 frame 合并为一个
`PreviewDocument`：live 模式在最新 done projection 到达时整体替换，historical 和 generating 目标保持
不可变。导航解析允许有 path 的 generating 页面先成为目标，done projection 到达后再由 live 同步接管。

定向测试覆盖 live 同步两个 URL、historical 不被覆盖、generating 保持、跨项目/非法 path/revision 拒绝；
Chrome 再验证同一全屏实例自动更新到 `c8c2b6...`，跨页后 Host 和 iframe 状态一致。

## 6. 五维复核

1. **硬编码**：Provider 复用只比较 task kind；preview 同步只比较 typed state/revision。没有 Skill ID、
   session ID、页面名、固定 revision 或 localhost 分支。SDK 开关使用官方 option，运行限制仍来自配置。
2. **特例补丁**：不是为 Vercel 或 `alerts.html` 放行。任意 `design -> design` 选择变化复用 Provider；
   任意 done Canvas projection 都走同一 live 状态机。
3. **回归边界**：`design ↔ skill_authoring` 仍新建 Provider；restart 后保守补注入；historical 和
   generating 不被 live 更新覆盖；非法 revision/path/cross-project navigation fail closed。
4. **职责位置**：Provider 选择在 RuntimeStore claim，context 去重在 RunCoordinator，SDK prompt 组装和
   Skill snapshot 在 Agent Core，预览文档状态在 Web Canvas；没有把生命周期规则塞进 Skill。
5. **通用性**：context identity 由完整动态上下文 hash 生成；Skill context snapshot 按内容寻址；
   `PreviewDocument` 同时覆盖首次打开、live 更新、历史、源码切换、reload 和跨页导航。
