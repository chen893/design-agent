# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 这是什么

基于 `@anthropic-ai/claude-agent-sdk` 构建的本地 Design Agent：编排 vendored 进仓的 `solo-design` skill，产出 `.design` / HTML 项目，在 Web 画布预览。pnpm monorepo；快速上手见 `README.md`，设计动机与里程碑见 `docs/architecture.md`，会话状态模型见 `docs/session-lifecycle.md`。

## 常用命令

```bash
# 全部跑起来（web 5180 + server 5181）
pnpm dev

# 单边启动
pnpm --filter @design-agent/web dev
pnpm --filter @design-agent/server dev

# 全仓库类型检查
pnpm typecheck
# 单包：
pnpm --filter @design-agent/agent-core typecheck

# 测试（只有 agent-core 有测试，vitest）
pnpm test
pnpm --filter @design-agent/agent-core test           # 同上
pnpm --filter @design-agent/agent-core test:watch

# 全量构建（server tsc，web tsc + vite）
pnpm build

# 从相邻 checkout 同步 vendored 的 solo-design skill
./scripts/sync-skill.sh
SOLO_DESIGN_SRC=/path/to/base-skill-local ./scripts/sync-skill.sh

# 把某会话的 messages.jsonl 折叠成单行轨迹便于审阅
python3 scripts/trajectory.py .data/sessions/<id>/messages.jsonl
```

工具链：Node ≥22、pnpm 10、TypeScript 5.6。根目录 `pnpm dev` 通过 `pnpm -r --parallel --filter` 并行拉起 web + server。

## 架构（动手前必读）

强制的依赖方向，见 `docs/architecture.md` §4：

```
web ──HTTP──► server ──► agent-core ──► shared
              │              │
              └──────────────┴──► shared
```

`agent-core` **禁止**引入 express。`web` **禁止**直接 import agent-core（浏览器不接触 SDK）。

### 包结构

| 包 | 职责 |
|---|---|
| `packages/shared` | zod schema + 类型，前后端共用：`session.ts`、`sse.ts`、`skills.ts`、`errors.ts`、`html-content.ts`。`ChatSession`、`SSEEvent`、`AppErrorBody` 的单一来源。 |
| `packages/agent-core` | 不含 Express。Agent 主循环（`agent.ts`）、SDK 消息处理、MCP 工具（`designServer`）、bash 策略、skill / 文件 / 工作空间扫描、文件 SessionStore。对外暴露 `runDesignAgent(opts)`、`createSession`/`listSessions`/`getSession`/`deleteSession`、`addMessage`/`getMessages`。**唯一带测试的包。** |
| `packages/server` | 薄薄的 Express HTTP/SSE 适配层。把 agent-core 接到路由，并通过 `agent-state.ts` 实现 `AgentHost`。路由按域拆分：`sessions.ts`（CRUD + SSE + AskUserQuestion）、`files.ts`（工作空间浏览，带路径遍历防护）、`skills.ts`、`settings.ts`。 |
| `packages/web` | Vite + React 19 + Tailwind v4。入口 `src/main.tsx` → `src/app/App.tsx`。业务域放在 `src/features/{canvas,chat,skills,settings}`；跨域共享代码在 `src/shared/{api,hooks,lib,ui}`。 |

### `AgentHost`（agent-core 与传输层的接缝）

`packages/agent-core/src/host.ts` 定义：

```ts
interface AgentHost {
  emit(event: SSEEvent): void
  waitForUserAnswers(questions: AskUserQuestionItem[], timeoutMs?: number): Promise<AskUserAnswers>
}
```

`server` 实现它（`agent-state.ts` 维护 `runningAgents`、`pendingQuestions`、`sseQueues`）。测试用 `MemoryAgentHost`。**绝不让 agent-core 引入 express**，所有传输侧的状态都通过这个接口传递。

### 数据布局（文件系统即持久化）

默认根目录：`<repo>/.data`（gitignore）。可用 `DESIGN_AGENT_DATA_ROOT` 覆盖。

```
.data/sessions/<sessionId>/
  meta.json        # ChatSession（含 claudeSessionId；原子写：tmp + rename）
  workspace/       # .design / pages / assets（Agent cwd）
```

- `meta.json` 写盘走 `atomicWriteJson`（tmp + rename）—— 严禁直接写。
- **消息权威源**为 Claude SDK transcript（`.claude/projects/…`）；多轮 `resume` 同一 `claudeSessionId`；`GET /messages` 投影为 Message/Part。无 `messages.jsonl`。
- `createSession` / `updateSession` 在 `packages/agent-core/src/session-store/index.ts`。
- 路径工具在 `packages/agent-core/src/paths.ts`，按文件自身的 `import.meta.url` 解析 —— **任何地方都不允许 `process.cwd()` 或绝对路径 `/Users/...`**。
- Skill 位置：`<repo>/skills/solo-design`（`skills-cn/solo-design` 是中文镜像）；见 `sync-skill.sh`。

### 会话状态 —— 双层模型（见 `docs/session-lifecycle.md`）

| 层 | 存储 | 内容 | UI 用途 |
|---|---|---|---|
| 占用（Occupancy） | `agent-state.ts` 进程内存 | `idle` \| `{type:'busy'}` \| `{type:'retry',...}` | 停止按钮、执行中旋转 |
| 持久结果 | `meta.json` | `status` + `endedReason` + `endedAt` + `endedMessage` | 侧栏徽章、banner，重启后仍可见 |

所有占用 / 结果变更都走 `packages/server/src/session-lifecycle.ts`（`setBusy`、`markSuccess`、`markUserStop`、`markShutdown`、`markWatchdog`、`markApiError`、`markAgentError`、`markStartFailed`、`markZombieHealed`）。每次变更推一帧 `session_status` SSE；SSE 重连时再补一帧快照，客户端通过 `GET /sessions/:id` 对账（`session-hygiene.ts` 在启动时愈合僵尸会话）。

**停止 ≠ 失败。** `user_stop` 结束时 `outcome: aborted`，不发错误 toast，banner 显示「已停止」。失败只属于 `watchdog | api_error | agent_error | start_failed`。

### 错误契约（`packages/shared/src/errors.ts`）

API + SSE + UI 全部统一到 `AppErrorBody`（`{v: 1, code, message, detail?}`）。稳定 code 是 enum：`SESSION_BUSY | SESSION_NOT_FOUND | VALIDATION | AGENT_FAILED | AGENT_STOPPED | AGENT_WATCHDOG | NETWORK | SSE_DISCONNECTED | SSE_RECONNECT | ASK_USER_TIMEOUT | ASK_USER_CANCELLED | INTERNAL | NOT_FOUND`。服务端通过 `appError(code, msg?, detail?)` 产出；客户端用 `fromHttpFailure(status, bodyText)` 把 HTTP 失败映射过来；面向用户的文案来自 `messageForCode(code)`（已是中文）。前端 `packages/web/src/shared/lib/errors.ts`（`errorToastMessage`、`codeToastMessage`）把 `ApiError`（定义在 `packages/web/src/shared/api/client.ts`）包成 toast 文案。**按 `code` 分支，不要正则啃英文堆栈。**

### 图像生成 —— 独立的密钥面

Agent SDK 的 auth（`ANTHROPIC_*`）按 `docs/architecture.md` §1 的约定写在 `.claude/settings.json`（gitignore）。图像生成是**另一套** provider，密钥走仓库根 `.env`：

| `IMAGE_PROVIDER` | 行为 |
|---|---|
| 未设置（`auto`） | 有 `MINIMAX_API_KEY` 则 `minimax`，否则 `placeholder` |
| `placeholder` | 写一张 ≥1 KB 的 JPEG/PNG，扩展名与 magic bytes 匹配 —— 满足 solo-design `create-project.md` Step 2.5c-1 Asset Integrity，零配置下 `create-project` 也能跑通。 |
| `minimax` | 调 MiniMax `image-01`（同官方 MCP `text_to_image`）；需要 `MINIMAX_API_KEY`。失败时降级到 placeholder 并附 `note`。 |

实现：`packages/agent-core/src/image-provider.ts`（facade）→ `minimax-image.ts`。placeholder 资源在 `packages/agent-core/assets/`。

### Skill vendoring

`skills/solo-design/` 入仓，`skills-cn/solo-design/` 是中文镜像。`scripts/sync-skill.sh` 从 `../trae-design-research/base-skill-local` rsync（用 `SOLO_DESIGN_SRC` 覆盖）。Agent 通过 `paths.ts` 解析出的 `SOLO_DESIGN_SKILL_DIR` 读 skill —— 绝不硬编码绝对路径。

### SSE 事件面

`packages/shared/src/sse.ts` 里的判别联合就是线上契约。重点：`message.upsert`、`part.upsert`、`part.delta`、`turn.finish`、`ask_user_question`、`canvas.page_generating`、`canvas.page_generated`、`session_status`、`error`（`AppErrorBody`）、`heartbeat`。联合封闭，无 `unknown` 兜底。

## 测试

只有 `packages/agent-core` 有 vitest（`test/core.test.ts`、`test/session-lifecycle.test.ts`、`test/minimax-e2e.test.ts`）。测试用 `mkdtempSync` + 覆盖 `DESIGN_AGENT_DATA_ROOT`，不会污染真实 `.data`。**仓库内没有** `web` 或 `server` 的测试套件 —— 产品级覆盖用 `.cursor/skills/product-journey-audit` skill，在真实浏览器里走 UI。

加单测时放到 `packages/agent-core/test/`。server / web 的改动需要手动验证（跑 `pnpm dev`，覆盖受影响的路由 / 功能）。

## 约定

- **禁止 `process.cwd()` 或 `/Users/...` 硬编码。** 路径解析锚定 `import.meta.url`（`packages/agent-core/src/paths.ts`）。
- **主路径禁止静默 catch。** 空 `.catch(() => {})` 只允许出现在：主题 localStorage、非关键埋点、已展示 toast 的去重。其余场景必须通过 `errorToastMessage` / `messageForCode` 暴露给用户。
- **`agent-core` 不能依赖 `express`。** 所有传输侧的东西都通过 `AgentHost`（或同形态的新接口）传递。
- **`meta.json` 走原子写。** 严禁直接写 `meta.json`。
- **`stopped` ≠ `error`。** 用 `MessageOutcome`（`ok | aborted | error`）和 `endedReason` 集合区分，不要混为一谈。
- **中文优先的 UI 文案。** `packages/shared/src/errors.ts` 的默认就是中文；feature 文案保持中文友好即可。不上 i18n 框架。
- **`?demo` / `?empty` 路由参数要保持可用。** `?demo` 走 fixture（`packages/web/src/features/chat/fixtures`），`?empty` 用来演示空态。改前端时不要顺手搞掉。