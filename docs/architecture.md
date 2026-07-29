# Design Agent 架构方案

> 历史重构方案：本文中 `solo-design` 目录与 vendoring 描述保留作为决策记录。当前 Skill 注册、活跃目录与归档布局以 [`docs/host-contract.md`](./host-contract.md) 为准。

> 状态：**M1–M3 已落地**（2026-07-10）；已知债：`App.tsx` 仍偏厚（编排壳未完全压到 250 行）  
> 产品：基于 Claude Agent SDK 的本地 Design Agent（编排 `solo-design` → 产出 `.design`/HTML → Web 预览）  
> 参考：kimi-code 的 `packages/agent-core` + 文件 SessionStore + **交互/错误完成度**；**不**照搬其多端 / 发版 / i18n 体量  
> 隐喻：当前 ≈ 毛坯房；目标 ≈ 精装公寓（结构 + 手感一起交房，见 §11）

---

## 1. 目标与非目标

### 目标

1. **可复现**：任意机器 `pnpm i && pnpm dev` 可跑（无本机绝对路径、无外部 symlink 硬依赖）。
2. **可恢复**：进程重启后 session / 消息 / workspace 仍在。
3. **可测试**：Agent 内核可脱离 HTTP 单测；前端按域改动互不拖死。
4. **可演进**：日后加 CLI / 桌面壳时，只接 `agent-core`，不复制 Express 逻辑。
5. **可上手（精装体验）**：结构重构的同时补齐交互、错误处理与空态——对标 kimi-code 的「精装公寓」完成度，而不是只把毛坯墙拆了重砌。

### 非目标（本阶段明确不做）

- 不上 Postgres / 多租户云端
- 不上 Turborepo / Changesets 发版流水线
- 不拆 Electron / Tauri
- 不重写 `solo-design` skill 语义
- **不做视觉大翻修**（换品牌色、重做整套视觉语言、上完整 i18n 框架）——但 **必须做** 交互与错误体验的精装（见 §11）
- 第一轮不上全套 DI 容器 / `session_index.jsonl`（session 量小，扫目录即可）
- 不照搬 kimi 的多语言包体量；文案先中文统一、友好即可
---

## 2. 目标架构

```text
trae-design-clone/
├── package.json                 # scripts / packageManager / engines
├── pnpm-workspace.yaml          # packages/*
├── tsconfig.base.json
├── .env.example                 # 图像 / 数据目录模板 → 复制为 .env
├── .claude/settings.json.example  # Agent 模型网关模板 → 复制为 settings.json
├── README.md
├── scripts/
│   └── sync-skill.sh            # 从 research 仓同步 solo-design
├── skills/
│   └── solo-design/             # vendor 进仓
├── docs/
│   └── architecture.md          # 本文件
└── packages/
    ├── shared/                  # 契约：zod + 类型
    │   └── src/
    │       ├── session.ts
    │       ├── message.ts
    │       ├── sse.ts
    │       ├── skills.ts
    │       └── settings.ts
    ├── agent-core/              # 无 Express：Agent / MCP / scanner / store / paths
    │   └── src/
    │       ├── paths.ts         # DATA_ROOT / SKILL_ROOT（import.meta.url）
    │       ├── session-store/   # meta.json + messages.jsonl
    │       ├── workspace.ts
    │       ├── agent.ts
    │       ├── agent-definitions.ts
    │       ├── mcp-tools.ts
    │       ├── sdk-message-handler.ts
    │       ├── workspace-scanner.ts
    │       ├── plan-builders.ts
    │       ├── host.ts          # AgentHost 抽象（emit / waitForUserAnswers）
    │       └── index.ts         # 对外 API
    ├── server/                  # 薄 HTTP 适配层
    │   └── src/
    │       ├── index.ts
    │       ├── agent-state.ts   # 进程内运行态（SSE 队列等）→ 实现 HttpAgentHost
    │       └── routes/
    │           ├── sessions.ts
    │           ├── files.ts
    │           ├── skills.ts
    │           └── settings.ts
    └── web/                     # Vite + React
        └── src/
            ├── app/             # App 壳、布局、主题
            ├── features/
            │   ├── canvas/
            │   ├── chat/
            │   ├── skills/
            │   └── settings/
            └── shared/          # api client、跨域 hooks、ui 碎片
```

### 现状 → 目标（简表）

| 现状 | 目标 |
| --- | --- |
| `packages/web` + `packages/server` 两包 | 增加 `shared` + `agent-core`；暂不改名为 `apps/` |
| 内存 `Map` session | `$DATA_ROOT/sessions/<id>/` 文件存储 |
| 绝对路径 / 外仓 symlink skill | 仓内 `skills/solo-design` + 相对路径 |
| 前后端各写一份 types | `packages/shared` 单源 |
| Agent 逻辑耦在 Express 旁 | `agent-core` + `AgentHost` |
| 前端扁平 `components/` 大文件 | `features/{canvas,chat,skills,settings}` |

---

## 3. 运行时数据布局

学 kimi：**文件系统即持久化**，不上 SQL。设计产物本身是文件，与 session 元数据同目录共存。

```text
$DATA_ROOT/                          # 默认：<repo>/.data（gitignore）
└── sessions/<sessionId>/
    ├── meta.json                    # title, status, claudeSessionId, ended*, library…
    └── workspace/                   # .design / pages / assets（Agent cwd）
```

**消息权威源**是 Claude Agent SDK transcript（`CLAUDE_CONFIG_DIR` → `<repo>/.claude/projects/<cwd编码>/`），通过 `claudeSessionId` + 多轮 `resume` 对齐；`GET /messages` 用 `getSessionMessages` 投影为 Message/Part。**不再**使用 `messages.jsonl`。

### 约定

| 项 | 决策 |
| --- | --- |
| `DATA_ROOT` 默认 | `<repo>/.data`（方便清；可用 `DESIGN_AGENT_DATA_ROOT` 覆盖） |
| 索引 | P1 **不做** `session_index.jsonl`；list 时扫 `sessions/*/meta.json` |
| 聊天消息 | Claude transcript；UI 投影为 Message + Part |
| meta 写 | 原子写（tmp + rename） |
| 并发 | 同 session 同时只跑一个 agent（保持现有假设）；跨进程不保证 |
| 删除 session | 删整个目录 |
| 旧 `messages.jsonl` / PlanItem | **不迁移**；开发数据可重置 |

环境变量：`DESIGN_AGENT_DATA_ROOT`、`ANTHROPIC_*`（沿用现有 `.claude/settings.json` 读取逻辑）。

---

## 4. 依赖方向（硬约束）

```text
web ──HTTP──► server ──► agent-core ──► shared
                │              │
                └──────────────┴──► shared

禁止：agent-core → server / express
禁止：web → agent-core（浏览器不碰 Node SDK）
```

### `agent-core` 对外契约（示意）

```ts
createSession / getSession / listSessions / deleteSession
appendMessage / listMessages
runDesignAgent(opts) → AsyncIterable<SSEEvent>  // 经 AgentHost 推事件
stopAgent(sessionId)
scanWorkspace(path) → pages…
resolvePaths() / ensureSessionWorkspace(id)
```

### `AgentHost`（避免假剥离）

`sdk-message-handler` 与 SSE / AskUserQuestion 耦合紧。core **允许**依赖抽象接口，而不是假装「零 IO 概念」：

```ts
interface AgentHost {
  emit(event: SSEEvent): void
  waitForUserAnswers(id: string): Promise<Answers>
}
```

- `server` 实现 `HttpAgentHost`（现有 `agent-state` 可先留在 server，作为 Host 实现细节）
- 单测用 `MemoryAgentHost`
- 第一轮**不**上 kimi 全套 DI；简单接口即可

`server` 只做：JSON 解析、SSE 推流、AskUserQuestion HTTP 回写、把 core 事件映射到响应。

---

## 5. 里程碑（收敛为 3 个）

对外只认三个里程碑；内部可再拆 PR。

### M1 — 可复现 + 可恢复 + 契约

对应原 P0 + P1 + P2。体验底线见 §11.4。

| 工作 | 完成标准 |
| --- | --- |
| 路径统一（`import.meta.url`） | 无 `/Users/...` 硬编码 |
| vendor `solo-design` + `scripts/sync-skill.sh` | 新机器可不依赖外仓 symlink 启动 |
| 文件 SessionStore；workspace → `sessions/<id>/workspace` | 杀进程再开，会话与画布还在 |
| `packages/shared`（zod + 类型 + `AppErrorBody`）；SSE 带 `v: 1` | 改一处类型两端同步；错误可映射人话 |
| 主路径不再吞错（list/send/stop/delete） | 失败可见、可理解；加载中有态 |
| README + `.env.example`；gitignore 对齐 `.data` | clone 有文档可跟 |

**Skill 策略（默认 B）**：仓内 vendor + 同步脚本。若每周高频改 skill，再升为 git submodule。

### M2 — `agent-core` 剥离

对应原 P3。体验底线见 §11.4。

| 迁入 core | 留在 server |
| --- | --- |
| `agent` / `agent-definitions` / `mcp-tools` / `sdk-message-handler` / `workspace-scanner` / `plan-builders` | `index.ts` Express 启动 |
| `workspace` + `paths` + `session-store` | `routes/*` |
| `skills-catalog` 纯逻辑（先整文件搬） | skills / settings 的 HTTP 包装 |
| `host.ts` 抽象 | `agent-state` → `HttpAgentHost` 实现 |

完成标准：

- `agent-core` 的 `package.json` **无** `express` 依赖
- `pnpm --filter @design-agent/agent-core test` 不启 HTTP 可过
- 最低单测：session-store 读写、path 解析、scanner 对 fixture 目录
- **同 PR 只搬不拆**：`agent.ts` 等大文件禁止顺手重构，保证 diff 可审
- Agent 失败 / 停止 / SSE 断线有稳定事件 + 用户向文案映射

### M3 — 前端按域 + 最小工程治理 + 精装收口

对应原 P4 + P5。空态 / 确认 / 按钮态见 §11。


#### 前端 `features/*`

| Feature | 迁入 | 拥有的状态 |
| --- | --- | --- |
| `canvas` | `PreviewCanvas`、`usePanZoom`、`useFitToWidth`、highlight | 页列表、缩放、选中页 |
| `chat` | `Workspace`、`AgentTimeline`、`useAgentEvents`、prompt | messages、sending、AskUser 卡片 |
| `skills` | `SkillsMarket` | 市场 / 已装列表 |
| `settings` | `SettingsPage` | 设置表单 |
| `app` | `App`、`Sidebar`、`Toast`、主题、三栏布局 | session 列表、当前 session、panel 开关 |

**完成标准（防假拆分）**：

1. 目录按 feature 落位
2. **至少一个** feature 自包含主要状态（优先 `canvas` 或 `skills`）
3. `App.tsx` 行数降到约 250 以下

状态策略：第一轮允许 App 仍持有 session 列表与「当前 session」，props 下传；第二轮再视痛点引入轻量 store。**禁止**一上来上 Redux。  
`index.css` 暂不按 feature 拆。  
`?demo` / `mock-data` 保留，fixture 放到 `features/chat/fixtures`。

#### 工程治理（最小集）

- `packageManager: pnpm@…`、`engines.node: >=22`
- 根脚本：`dev` / `build` / `typecheck` / `test`
- 一个 linter（oxlint 或 eslint）+ vitest
- 根 `puppeteer-core`：确认使用方后下沉或删除
- Tailwind：升到稳定 v4（可放本里程碑）

不上：sherif / attw / changesets（发 npm 前再加）。

**并行**：M3 前端与 M2 后半可并行；M1 必须串行完成后再开 M2。

---

## 6. 路径与 Skill 细则（M1）

| 现状 | 目标 |
| --- | --- |
| `SOLO_DESIGN_SKILL_DIR = /Users/chen/...` | `skills/solo-design`（相对 repo / agent-core） |
| `WORKSPACE_ROOT = cwd/../.workspaces` | `$DATA_ROOT/sessions/<id>/workspace` |
| `.claude/skills` 外仓 symlink | 仓内 skill；`.claude` 仅作 SDK 运行时（仍 gitignore） |
| `assets/design-libraries`（bundled，git 共享） | 默认；env `DESIGN_LIBRARIES_ROOT` 可覆盖到任意路径 |

---

## 7. 整体 Done 标准

### 结构

1. 干净 clone + 配置 token → 能完成一次 create-project 并预览
2. 重启 server → 侧边栏会话与消息仍在，画布能打开已有 HTML
3. `pnpm --filter @design-agent/agent-core test` 不启 HTTP 可过
4. 改 canvas 缩放逻辑无需改 `AgentTimeline.tsx`
5. 仓库内无 `/Users/chen/...` 硬编码

### 体验（精装门槛，与结构同等重要）

6. 主路径无「吞错」：列表/发送/停止/删除失败都有可见反馈 + 可重试或明确下一步
7. 空态齐全：无会话、无消息、无画布页、无 skill、加载中 —— 各有一句说明 + 主操作
8. Agent 失败 / SSE 断线：用户看到的是人话 + 动作（重试 / 刷新会话），不是 raw stack 或只 `console.error`
9. 危险操作有确认；运行中按钮态正确（发送禁用、停止可用、重复提交被拒时有说明）
10. AskUserQuestion：超时、取消、提交失败均有明确 UI，不卡死输入框

---

## 8. 评审记录（自我 Review 结论）

| ID | 问题 | 决策 |
| --- | --- | --- |
| R1 | core 与 SSE / AskUser 假剥离 | 引入 `AgentHost`；`agent-state` 可暂留 server |
| R2 | 前端只挪文件算拆分 | M3 要求状态下沉 + App 行数门槛 |
| R3 | skill 双份维护 | 默认 vendor + `scripts/sync-skill.sh` |
| R4 | 6 个 PR 易烂尾 | 收敛为 M1 / M2 / M3 |
| R5 | 旧 workspace、SSE 版本、大文件同 PR 乱拆 | 不迁移旧数据；SSE 带 `v`；搬迁 PR 禁止顺手重构 |
| R6 | 过度设计 | 不做 index jsonl；不做全套 DI；工程治理最小集 |
| R7 | 产品拍板项 | 见下节默认值 |
| R8 | 只砌结构、体验仍毛坯 | 增加目标 5 + §11 精装标准；质量工作嵌入 M1–M3，禁止「以后再补交互」 |

### 默认拍板（未另指定时按此执行）

1. `DATA_ROOT` = `<repo>/.data`（gitignore）
2. skill = vendor + `scripts/sync-skill.sh`
3. 旧 workspace **不保证迁移**
4. 体验对标 kimi 的 **交互完成度**，不对标其视觉/i18n 体量

---

## 9. 与 kimi-code 的对齐关系

| kimi-code | design-agent |
| --- | --- |
| `packages/agent-core` + `packages/server` | M2 同构 |
| 文件 `SessionStore`（非 SQL） | M1 同构 |
| `apps/kimi-web` 多端 | 不照搬；维持 `packages/web` |
| oxlint / changesets / sherif / desktop | 仅吸收最小子集（M3） |
| 错误码 + 用户向文案 + 空态/加载态 | **必须对齐精神**（§11）；不搬整套 i18n |
| 确认对话框、undo 文案、断线提示 | 对齐关键交互模式；文案可更短 |

比喻：当前仓库是「毛坯房」（能住、管路在），kimi-code 是「精装公寓」（开关有手感、故障有说明、空房间有指引）。重构目标是 **结构升级的同时交房精装**，不是先裸装再无限期延期软装。

---

## 10. 建议执行顺序

```text
M1  路径 + vendor skill + 文件持久化 + shared
    + 错误契约与主路径反馈（不再吞错）
M2  agent-core 剥离（Host 接口）
    + 失败/停止/断线的稳定事件与人话映射
M3  features/* 真拆分 + 最小工程治理
    + 空态/加载态/确认框/按钮态收口到各 feature
```

每条结构 PR 的自检：**用户是否比改前更容易理解发生了什么、下一步点哪里？** 若答案是否，补体验再合。

下一步：从 **M1** 开干。

---

## 11. 精装标准（UI / 错误 / 交互）

> 结构重构时 **默认遵守**；不是 M3 才想起的「美化任务」。

### 11.1 现状（毛坯）vs 目标（精装）

| 维度 | 当前常见问题 | 精装要求 |
| --- | --- | --- |
| 错误 | 多处 `.catch(() => {})` 静默失败；toast 直接拼 `err.message` | 统一错误码 → 用户向文案；技术细节可展开，默认不吓用户 |
| 加载 | 列表/消息/画布缺少明确 loading | 有加载态（骨架或文案），避免空白闪烁被当成「坏了」 |
| 空态 | `?empty` 偏 demo；真实空会话/空画布指引弱 | 每个主表面有空态：说明 + 一个主 CTA（如「新建设计」） |
| 连接 | SSE 断线偏「请刷新」一刀切 | 可区分：可自动重连 / 需手动重试 / 会话已失效 |
| 操作态 | 部分按钮有 disabled，但忙碌/停止/重复提交体验不完整 | 运行中：发送禁用、停止可用、侧栏切换不丢状态；结束有结果或失败态 |
| 危险操作 | 删除等反馈弱或过快 | 删除会话等需确认；成功/失败都有反馈 |
| AskUser | 有卡片，但超时/取消/失败边界毛糙 | 提问期间输入策略明确；提交失败可重试；取消不卡死 |
| 无障碍 | 少量 `aria-label` | 图标按钮必有可访问名；焦点不被模态吞掉；不依赖纯颜色表达错误 |

### 11.2 错误处理契约（前后端共用）

在 `packages/shared`（M1）落地：

```ts
// 示意：稳定错误码 + 可选 detail（日志/展开用）
type AppErrorBody = {
  v: 1
  code: 'SESSION_BUSY' | 'SESSION_NOT_FOUND' | 'VALIDATION' | 'AGENT_FAILED' | 'NETWORK' | …
  message: string       // 用户向短句（中文）
  detail?: string       // 可选技术细节
}
```

规则：

1. **API / SSE 失败优先返回 `code + message`**，前端按 `code` 分支，不靠正则啃英文堆栈。
2. **禁止**业务主路径空 `catch`；允许的静默仅限：主题 localStorage、非关键埋点、已展示过的重复 toast 去重。
3. Toast / 行内错误：**先人话，后详情**（详情默认折叠或仅 console）。
4. Agent 失败：时间线内保留失败节点 + 顶部/行内可「重试本轮」或「新建会话」——与 kimi「失败可感知、可继续」一致。

### 11.3 用户交互清单（重构时逐项勾）

**会话与聊天**

- [ ] 无会话空态 → CTA「新建设计」
- [ ] 创建/删除/重命名（若有）有成功与失败反馈；删除需确认
- [ ] 发送中不可重复提交；Stop 明确可用且失败有提示
- [ ] 历史消息加载失败可重试，不留永久空白

**Agent 执行**

- [ ] 运行中时间线有进行态；完成/失败/取消三态可区分
- [ ] 工具失败不整页崩（ErrorBoundary 已有则保持；feature 内错误就地展示）
- [ ] AskUserQuestion：提交中 loading；失败可再提交；关闭/跳过策略写清

**画布**

- [ ] 无页面：空态说明「生成后将显示在这里」而非死白
- [ ] 页面加载/渲染失败：单页错误态，不影响其它页
- [ ] 缩放/平移操作可恢复（如 fit）；极端缩放下不卡死

**Skills / 设置**

- [ ] 安装/卸载中有 pending 态；失败可重试
- [ ] 设置保存成功/失败明确；非法配置拦在提交前

**全局**

- [ ] 网络断开或 server 未起：首屏可读提示（如何启动 `pnpm dev`），不是无限转圈
- [ ] 移动端侧栏/画布开关不丢当前会话上下文

### 11.4 嵌入里程碑（避免「以后再补」）

| 里程碑 | 必须顺带交付的体验 |
| --- | --- |
| **M1** | `AppErrorBody` 契约；消灭主路径吞错；list/send/stop/delete 用户向 toast；持久化恢复后的「加载中」 |
| **M2** | Agent 失败 / 停止 / SSE 断线事件稳定；`code → 文案` 映射集中一处（shared 或 web/shared） |
| **M3** | 各 feature 空态 + 加载态 + 危险确认；按钮态收口；ErrorBoundary 按域保留 |

### 11.5 明确不做（防范围膨胀）

- 不上完整设计系统 / 组件库重写
- 不上多语言框架（可硬编码中文友好文案）
- 不追求与 kimi 像素级 UI 一致
- 不做复杂 undo 栈（除非产品后续单独立项）；删除确认足够

### 11.6 实施口令（给执行重构的 Agent / 人）

> 每改一个接口或界面：**错误谁看见、空的时候看什么、忙的时候能不能点、坏的时候怎么恢复。**  
> 四问都有答案再合入；只改目录结构不算完成。
