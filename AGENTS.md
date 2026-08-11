# 仓库级 Agent 指南

使用与用户相同的语言回复。

这是一个面向本地 Claude Agent SDK 设计应用的 TypeScript monorepo。根目录 `AGENTS.md` 是编码 Agent 的唯一仓库级指令入口，只保留每个任务都需要知道的热路径信息：项目地图、硬边界和工作流要求。领域细节由 `docs/` 中的当前合同负责；目录专属规则应写入离目标文件最近的 `AGENTS.md`。

## 工作原则

- 从用户目标、当前实现和验证结果出发。需求或预期行为存在关键歧义时，先澄清再修改。
- 修改前阅读相关代码、配置和最近的约束，不为理解局部实现而无目的遍历全部文档。
- 实现代码、工程配置和实际验证结果描述当前事实；文档描述预期契约。两者冲突时应指出冲突并确认产品决策，不得静默选择一方。
- 保持改动聚焦，不夹带无关重构、格式化或依赖升级。保留脏工作区中不属于本任务的用户修改。
- 优先遵循已有边界、命名和局部模式。先用 `rg` / `rg --files` 定位内容；结构化数据优先使用 schema 或解析器，不做脆弱的字符串处理。
- 结论必须有代码、契约、测试或受控运行证据。基线已有失败时，区分既有问题与本次回归。

## 项目地图与依赖

- `packages/shared`：可安全用于浏览器的 Zod schema、公开 DTO 和纯协议辅助函数。
- `packages/agent-core`：SDK 执行、工具、权限检查、Host 能力、Skill 隔离和工作区扫描。
- `packages/server`：Express API/SSE、SQLite `RuntimeStore`、轮次准入与协调、状态对账和 Canvas 物化。
- `packages/web`：React/Vite UI、聊天、Canvas、预览和设置。
- `skills/`、`skills-cn/`：内置 Design Skill；`assets/design-libraries/`：只读设计资产。
- `packages/*/test/`：Vitest 测试；`docs/`：架构、契约、运维和验证决策。

依赖方向必须保持为：

```text
web        -> shared
server     -> agent-core + shared
agent-core -> shared + Claude Agent SDK
```

- `web` 不得导入 Agent Core、SDK、SQLite 或 Node 文件系统 API。
- `agent-core` 不得依赖 Express、Web 或 Server 的 `RuntimeStore`。
- `shared` 不得包含 Node/浏览器平台副作用或内部诊断模型。
- 跨 HTTP、SSE、SQLite、环境变量和工具输入等运行时边界的数据必须通过 Zod schema 解析；TypeScript 类型断言不等于验证。

## 权威文档入口

只阅读与当前任务直接相关的契约：

- `docs/architecture.md`：所有权、依赖和端到端流程。
- `docs/session-lifecycle.md`：session、turn、问题、停止、恢复和 Canvas generation 生命周期。
- `docs/host-contract.md`：Host 工具、项目资产、路径和 Canvas 交付合同。
- `docs/design-skill-authoring.md`：用户 Skill bundle 合同。
- `docs/agent-runtime-technical-design.md`：当前运行时决策、取舍与证据入口。
- `docs/agents/refactoring-guidelines.md`：重构、删除和架构调整的强制流程。
- `claude-agent-sdk.md` 是当前 Claude Agent SDK 文档；需要核对 SDK API、Options、hooks、工具、stream 或权限行为时，只用 `rg` / `grep` 按符号和关键词定向检索，不要整文件读取。

## 环境与常用命令

使用 Node.js `>=22.13.0` 和 pnpm `9.15.0`。

本地配置从 `.env.example` 和 `.claude/settings.json.example` 派生；真实凭据不得进入仓库。

```bash
pnpm install                 # 安装工作区依赖
pnpm dev                     # Web 5180 + Server 5181
pnpm dev:web                 # 仅启动 Vite
pnpm dev:server              # 仅启动 Express
pnpm lint                    # TypeScript、React 和工程脚本 lint
pnpm quality:unused          # 检查未使用文件、导出和依赖候选
pnpm typecheck               # 所有包类型检查
pnpm test                    # Agent Core、Server 和 Web 测试
pnpm build                   # 构建所有包

pnpm --filter @design-agent/agent-core test
pnpm --filter @design-agent/server test
pnpm --filter @design-agent/web test
```

不要在持久化文档中写死测试数量；报告命令实际产生的结果。

## 编码与 Web 规则

- 使用 strict TypeScript、两个空格缩进、单引号、不写分号；本地 ESM import 包含 `.js`。
- React 组件使用 `PascalCase`，函数和变量使用 `camelCase`，文件名使用 kebab-case，并保持相邻文件风格一致。
- 仓库路径锚定模块位置或显式配置，不依赖调用方 `process.cwd()` 或机器专用绝对路径。
- 公开 payload 的 schema 和纯协议逻辑归 `shared`；不得把 Server、SDK 或文件系统概念上移到 `shared`。
- 通用 Web 控件复用 `packages/web/src/shared/ui` 中的 shadcn/ui 原语，不重复实现 Button、Dialog、Input、Select 等基础交互。
- 不得运行 `shadcn init` 覆盖现有 token、暗色主题或 `index.css`。
- Canvas、流式聊天和运行状态保留领域组件边界，不做机械替换。低频模态界面按需加载，并检查首屏 bundle 变化。

## 运行时与安全硬约束

- `RuntimeStore` 拥有持久化事实和事务不变量；`RunCoordinator` 负责编排。不得重新混合两者职责。
- 保持单一活跃 turn、持久化 FIFO、`requestId` 幂等、所有权 fence、原子 finalization 和迟到 callback 隔离。
- 停止是取消，不是失败；生命周期必须由结构化状态推导，不得解析英文错误文本。
- 修改执行或文件系统代码时，保留 Host 路径检查、realpath containment、Skill 隔离、强制 `PreToolUse`、原子写入和 SQLite 单一 data-root owner 契约。未知或越权工具必须失败关闭。
- 浏览器安全 DTO 和 SSE 不得暴露绝对路径、Provider/CLI/SDK 实现术语、凭据、原始工具输出或内部诊断。HTTP 路由不得直接返回 `RuntimeStore` 记录。
- 真实凭据只能放在本地环境配置中，绝不提交。Langfuse 凭据只能存在于 Collector 进程。
- 可观测性不可成为 turn 完成条件。Claude CLI 遥测必须禁用 prompt、assistant response、工具详情/内容和原始 API body，并保持 `turns`、`run_diagnostics`、Server 根 span 与 Claude CLI W3C context 的 trace 关联。

可观测性实现或 Collector 配置变化时，必须阅读并执行 `docs/agent-observability-phase2-phase3-validation.md` 与 `docs/agent-observability-phase3-operations.md` 中适用的验证；schema 数据根、canary、幂等配置及 Collector 校验等专项步骤不应复制到无关任务中。

## 重构与删除

开始重构、死代码清理、重复代码合并或架构调整前，必须完整阅读 `docs/agents/refactoring-guidelines.md`。

- 仓库无需兼容已经废弃且没有消费者的旧代码，但删除必须有入口、依赖、动态引用、契约和验证证据。
- Knip、TypeScript、ESLint 和文本搜索只提供候选，不能单独证明代码可删除。
- 不保留无消费者的 wrapper、alias、双写、旧分支或注释代码；同时不得破坏公开协议、持久化数据、安全边界和当前用户可见行为。
- 一个批次只处理一个可验证主题，不把结构调整、产品行为变化和公共契约变化伪装成同一次“重构”。

## 测试与验证

- 测试放在行为所属包的 `test/` 目录，使用描述清晰的 `*.test.ts` 文件名和 Vitest。
- 覆盖与改动相关的成功、失败和边界路径；并发或生命周期改动还应覆盖取消、恢复、重试、幂等、顺序和迟到事件。
- 先运行所属包最窄的测试与类型检查。修改共享协议、运行时、持久化或权限时，升级为 `pnpm lint && pnpm typecheck && pnpm test && pnpm build`。
- Web/Canvas 用户流程变化应启动真实 Web 和 Server 做聚焦浏览器验证，经过真实 API/SSE，检查交互、刷新后的状态、控制台和网络错误；不要用静态 demo 或 mock 代替端到端证据。
- 可观测性改动同时覆盖 exporter 可用和不可用；外部 Collector/Langfuse 不可用时，turn 仍必须完成。专项验收按运维与验证文档执行。
- Collector 配置改动必须通过 `otelcol-contrib validate` 和 `docker compose config`；Langfuse 配置必须保持幂等，并用不含正文的 canary trace 验证 usage/cost 非零。
- 不通过删除有效断言、扩大 timeout、跳过测试、增加 `any`/ignore 或放宽 schema 制造通过结果。

## 文档维护

- 默认采用“代码优先、契约按需、文档影响后置”的工作流：先从代码入口、调用方、测试和 schema 建立当前事实；只有任务触及已知契约，或最终 diff 显示外部行为变化时，才定向检索相关文档。
- 完成改动后，根据实际 diff 和实现证据判断文档影响；不得只根据任务描述、commit message 或文件名推断行为。
- 改动影响用户可见行为、公开协议、配置、安全边界或运维流程时，在同一任务中只更新受影响的文档和示例，并检查相关链接、命令与术语。
- 内部重构、测试、类型或无外部行为变化的工程改动无需机械更新文档。若无需更新，在交付说明或 PR 中简要说明判断依据。
- 文档影响检查是任务或 PR 级的分类判断，不要求每个 commit 更新文档。使用 `rg` 先定位相关章节，再读取必要上下文；除非本指南明确要求，不整篇读取长文档或遍历全部 `docs/`。

## Commit 与 Pull Request

- 未经用户明确要求，不创建 commit、PR 或修改远端状态。
- Commit/PR 标题使用简洁祈使句和 Conventional Commit 前缀，例如 `fix: reject symlink escape`；每个 commit 聚焦单一事项。
- 提交前必须通过 `pnpm lint`，并完成与改动风险相匹配的测试、类型检查和构建。
- 完成任务或准备提交时检查 `git status --short` 和目标 `git diff`；实际提交前再检查 `git diff --staged --stat`，不得带入用户的无关修改、临时记录或探索文件。
- PR 说明行为变化、受影响的包边界、关联 issue/设计文档和实际验证命令。涉及 Web/Canvas 时附截图或简短浏览器操作记录。

## 指令维护

- 几乎每个任务都适用的硬规则写在根 `AGENTS.md`。
- 仅影响某个目录的规则写在该目录最近的 `AGENTS.md`。
- 复杂领域模型、状态机、运维步骤和历史决策写在 `docs/`，根文档只保留不变量和链接。
- 项目地图条目保持 1–2 句；新增指令必须由当前代码、配置或明确产品决策支持。
- 修改指令时同步删除重复或过时表述，避免 `AGENTS.md` 和领域文档形成互相冲突的事实源。
