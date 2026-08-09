# 创建自定义 Design Skill

> 状态：当前 Agent authoring 合同
>
> Host 边界：[`host-contract.md`](./host-contract.md)

用户明确要求创建 Design Skill 时，Web 提交 typed `skill_authoring` task，prompt 只表达用户目标。安装工具和 bundle 协议由 runtime system prompt 提供，不要求用户在界面中编写或粘贴完整 `SKILL.md`。

## 1. 为什么是独立 Task Kind

Skill authoring 和页面设计需要不同能力，不能通过自然语言正则猜测：

| 能力 | `skill_authoring` |
| --- | --- |
| Read/Grep/Glob | 可用；仅查看当前 session workspace 中用户提供的资料，逐路径检查 |
| AskUserQuestion | 可用 |
| `mcp__host__install_design_skill` | 可用 |
| Skill discovery | 不可用；不参考会话已选或其他 Skill |
| Write/Edit workspace | 不可用 |
| 项目创建/校验、生图 | 不可用 |
| Bash、脚本和任意进程执行 | 不可用 |

Agent 在内存中起草文本，通过安装 tool 一次提交完整 bundle。这样页面运行规则不会污染 authoring prompt，普通 design task 也无法获得 Skill 安装权限。

## 2. Authoring 流程

1. **确认目标**：识别适用和不适用场景、目标用户、核心设计判断和预期产物。
2. **访谈**：信息不足时用 AskUserQuestion 澄清触发条件、工作方法、专属资料和完成标准；信号充分时可跳过。
3. **起草 manifest**：编写含 `name`、`description` 和可选 `project-assets` 的 `SKILL.md`。
4. **起草资源**：只有正文确实需要时才添加 `references/`、`assets/` 或 `project-assets/` 文件。
5. **边界自审**：删除平台目录、权限、Host tool、Canvas、turn 和恢复规则；确认 bundle 没有可执行内容。
6. **一致性自审**：确认正文引用的资源都随 bundle 提交，project asset metadata 与预期页面引用一致。
7. **安装**：调用 `mcp__host__install_design_skill`，提交 `skill_id + skill_md + resources`。
8. **收尾**：告知用户 `skillId`、用途、包含的资源、限制和下一次 design task 的选用方式。

## 3. `SKILL.md` Manifest

最小示例：

```markdown
---
name: editorial-dashboard
description: Design dense editorial operations dashboards when users need scanning, triage, comparison, and repeated actions. Use for newsroom, content review, publishing queue, and moderation workflows.
---

# Editorial Dashboard

## Workflow

1. Identify the operator's repeated decisions and exception states.
2. Define the information hierarchy for queues and detail inspection.
3. Design loading, empty, error, permission and destructive-action states.

## Completion

- Primary queues remain scannable at narrow and desktop widths.
- Repeated actions are efficient and irreversible actions are explicit.
```

规则：

- `name` 必须与 `skill_id` 完全一致；
- `name` 和 `description` 必填；
- `description` 同时说明何时使用、典型任务和适用边界；
- `skill_id` 只使用字母、数字、下划线或连字符，且不能占用内置 ID；
- 正文写设计领域知识、判断、工作流、产出质量、反例和停止条件；
- 不复制 runtime system prompt 或 Host Contract。

## 4. Bundle 目录与限制

安装 tool 接受 `resources: Record<relativePath, textContent>`。允许的资源根：

```text
references/       深度领域资料，由 SKILL.md 明确按需引用
assets/           模型可读的文本/设计参考资源
project-assets/   Host 原样安装到新项目、模型运行时不可读的基础文件
```

安装限制：

- 最多 128 个 resource 文件；
- `SKILL.md` 或单个 resource 最多 1 MiB；
- bundle 总计最多 4 MiB；
- 路径必须是 portable relative path，不能包含绝对路径、空 segment、`.`、`..` 或反斜杠；
- 不接受其他 resource root；
- 不支持脚本、二进制或可执行能力；
- 安装目标存在时失败，不静默覆盖。

这些是 Host 防护，不应写进生成 Skill 的正文。

## 5. References、Assets 与 Project Assets

按消费方选择资源位置：

| 类型 | 消费方 | 适合内容 |
| --- | --- | --- |
| `references/` | 模型按需读取 | 深度方法、领域规则、长篇参考 |
| `assets/` | 模型按需读取 | 文本 tokens、示例数据、设计参考说明 |
| `project-assets/` | Host 复制；模型不可读取 source | 必须原样进入每个新项目的基础 CSS/资源 |

声明 project asset：

```yaml
---
name: brand-report
description: Design evidence-led reports for Brand Report tasks...
project-assets:
  - source: project-assets/brand-foundation.css
    path: assets/brand-foundation.css
    href: ../assets/brand-foundation.css
---
```

安装请求必须包含对应 resource：

```json
{
  "project-assets/brand-foundation.css": "..."
}
```

字段合同：

- `source` 位于该 Skill 的 `project-assets/`；
- `path` 是项目内目标相对路径；
- `href` 是 `pages/*.html` 使用的相对 URL，不得是绝对或 scheme URL；
- Host 校验 source containment 和 regular-file 类型；
- Host 在 `create_design_project` 时复制，并返回 `installedAssets` metadata；
- Agent 使用返回的 `href`，不读取、复制、内联、搜索或近似重建 source。

只有需要原样安装且不应被模型改写的基础资源才使用 `project-assets`。模型需要理解后再做判断的资料必须放在 `references/` 或 `assets/`。

## 6. 安装语义

`mcp__host__install_design_skill` 执行：

1. 校验 skill ID、frontmatter 和 name 一致性；
2. 校验 resource 路径、数量、单文件和总 bytes；
3. 校验每个 project asset 声明都能解析到 bundle 内合法 source；
4. 在 `$DATA_ROOT/design-skills/` 下创建唯一 staging 目录；
5. 写入完整声明式 bundle；
6. 原子 rename 为 `$DATA_ROOT/design-skills/{skillId}/`。

失败会清理 staging；已有 Skill 不覆盖。安装成功后，后续 design task 可按 ID 选择该 Skill。

每次 design run 根据 bundle 内容 SHA-256 构建不可变只读 context snapshot，只暴露 selected Skill 的 `SKILL.md`、references 和可读 assets。该 snapshot 排除脚本、隐藏 metadata 和 `project-assets`，作为额外 read root 使用，不生成 plugin manifest、不注册 SDK plugin，也不允许模型 discovery 未选 Skill。Host 从同一 snapshot 读取 `SKILL.md` 并附加到当前用户轮次，正文和相对资料不会来自两个不同版本。

## 7. Skill 内容边界

### 应写进 Skill

- 任务、受众与产品语境的判断方法；
- 信息架构和视觉策略的选择依据；
- 领域特有状态、数据表达和交互风险；
- 何时需要澄清、哪些输入可以合理留空；
- review 方法、反例和停止条件；
- 对 references/assets 的明确按需读取条件。

### 不应写进 Skill

- workspace 目录或 `.design` schema；
- Host tool 名称、调用顺序或 read-before-write 协议；
- Read/Write/进程执行权限规则；
- SSE/Canvas event；
- Provider continuation、turn state 或 recovery mode；
- 产品仓库中的实现文件、调试入口或平台文档搜索要求；
- 无真实浏览器能力却要求 Agent 宣称 console/network/响应式已验证。

判断标准是：另一个兼容 Host 使用同一设计方法时，这段内容是否仍然成立。若只描述当前平台怎么运行，它不属于 Skill。

## 8. 质量检查

- [ ] description 能可靠触发目标场景，又不会覆盖所有设计任务；
- [ ] 工作流描述设计判断，不是平台命令清单；
- [ ] 规则有适用条件、冲突处理和停止条件；
- [ ] 没有为单个样例写死用户、ID、页面名、品牌或固定风格；
- [ ] 所有资源引用都包含在 bundle 中；
- [ ] project assets 只声明必须原样安装的文件；
- [ ] 没有脚本、shell 命令或隐式执行依赖；
- [ ] fallback 不会擅自切换 Skill 或把不合适任务强行套入专用版式；
- [ ] 未验证的浏览器结果明确标记为待 QA。

## 9. 内置 Skill 与默认选择

当前内置 Skill：

1. `claude-design`
2. `design-prompts`
3. `design-taste-frontend`
4. `huashu-design`
5. `od-craft`
6. `vercel-design`

内置和用户 Skill 使用同一 manifest/运行边界。内置身份不能成为权限或 Host asset 的特例。

Skill 列表 API 通过 `isDefault` 标识唯一默认项。Web 和其他调用方应消费该字段，不重复写死某个 ID 作为默认值。
