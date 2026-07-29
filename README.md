# Design Agent (local)

基于 Claude Agent SDK 的本地 Design Agent：编排可插拔 Design Skill，产出 `.design` / HTML，并在 Web 画布预览。

架构说明见 [docs/architecture.md](./docs/architecture.md)。

## 要求

- Node.js >= 22
- pnpm 10+

## 快速开始

```bash
pnpm install

# 1) Agent 模型网关（必填，才能对话 / 编排）
cp .claude/settings.json.example .claude/settings.json
# 编辑 .claude/settings.json → 填入 ANTHROPIC_AUTH_TOKEN 等

# 2) 图像生成等应用配置（可选；不配则用 placeholder 占位图）
cp .env.example .env
# 编辑 .env → 填入 MINIMAX_API_KEY 等

pnpm dev
```

- Web: http://localhost:5180
- API: http://localhost:5181

## 环境配置（模板 → 本地副本）

仓库只提交**模板**；含密钥的本地文件已 gitignore，请从模板复制后再改。

| 用途 | 模板（可提交） | 本地副本（gitignore） | 说明 |
| --- | --- | --- | --- |
| Agent SDK 模型 / 网关 | [`.claude/settings.json.example`](./.claude/settings.json.example) | `.claude/settings.json` | `env.ANTHROPIC_*`、`model`、`effortLevel` 等 |
| 图像生成 / 数据目录 | [`.env.example`](./.env.example) | `.env` | `IMAGE_PROVIDER`、`MINIMAX_*`、`DESIGN_AGENT_DATA_ROOT` 等 |

两套密钥**不要混写**：模型走 `settings.json`，图像走 `.env`。

### Agent 模型（对话 / 编排）

`agent-core` 优先读项目 `.claude/settings.json`，没有则回退 `~/.claude/settings.json`。

模板默认按 MiniMax Anthropic-compatible 网关填写；换成其他兼容网关时改 `ANTHROPIC_BASE_URL` 与各 `ANTHROPIC_*_MODEL` 即可。必填：

- `env.ANTHROPIC_AUTH_TOKEN`
- `env.ANTHROPIC_BASE_URL`（若不用官方 Anthropic）

其余见模板内注释字段（超时、默认模型名、`model` / `effortLevel` 等）。

### Image generation（产品图 / `generate_image`）

与 Agent 密钥分开，只读仓库根 **`.env`**。

| `IMAGE_PROVIDER` | 行为 |
| --- | --- |
| 未设置（auto） | 有 `MINIMAX_API_KEY` → MiniMax；否则 **placeholder** |
| `placeholder` | 写合规占位图（≥1KB、扩展名与 magic bytes 一致），工作流不中断 |
| `minimax` | [MiniMax image-01](https://platform.minimax.io/docs/api-reference/image-generation-t2i)（同[官方 MCP `text_to_image`](https://platform.minimax.io/docs/guides/mcp-guide)） |

未配置时 Agent 仍会调用 `generate_image` 并落盘 placeholder，create-project 可继续；需要真图时再补 `MINIMAX_API_KEY` 即可。

其他厂商（OpenAI / fal / 自建）可后续以同样的 `IMAGE_PROVIDER=…` + `.env` 密钥扩展；当前内置 `placeholder` | `minimax`。

## 包结构

| 包 | 职责 |
| --- | --- |
| `packages/web` | Vite + React 前端 |
| `packages/server` | Express HTTP / SSE 适配层 |
| `packages/agent-core` | Agent / MCP / scanner / 文件 SessionStore（无 Express） |
| `packages/shared` | 前后端共享类型与 `AppErrorBody` |
| `skills/<id>` | 会话可选的内置 Design Skill |
| `skills/_archive` | 不再被运行时加载的历史 Skill |

## 数据目录

默认 `<repo>/.data/sessions/<id>/`（可用 `DESIGN_AGENT_DATA_ROOT` 覆盖）：

```text
meta.json
messages.jsonl
workspace/    # .design / pages
```

开发数据可随时删除 `.data` 重置；**不保证**迁移旧的 `packages/.workspaces`。

## 同步归档 Skill

仅用于维护历史 `solo-design` 快照；同步目标在 `skills/_archive/solo-design`，不会进入运行时。

```bash
./scripts/sync-skill.sh
# 或
SOLO_DESIGN_SRC=/path/to/base-skill-local ./scripts/sync-skill.sh
```

## 常用脚本

```bash
pnpm dev              # web + server 并行
pnpm typecheck
pnpm test             # agent-core vitest
pnpm --filter @design-agent/web dev
pnpm --filter @design-agent/server dev
```
