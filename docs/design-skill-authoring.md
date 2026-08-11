# 自定义 Design Skill 合同

本文定义当前用户 Design Skill 的 authoring、bundle、安装和运行时隔离。实现事实位于 `packages/agent-core/src/design-skills.ts`、`skill-md.ts`、`agent-definitions.ts` 和 `host-tools.ts`；公开 catalog schema 位于 `packages/shared/src/skills.ts`。

## 1. 产品流程

用户只需描述希望创建的设计能力。Web 提交 typed `skill_authoring` task；Agent 通过访谈和用户提供的 workspace 资料起草 bundle，最后调用 Host 安装工具。用户不需要在 UI 中粘贴完整 `SKILL.md`。

`skill_authoring` 与普通 `design` 使用不同 capability set：

| 能力 | `skill_authoring` |
| --- | --- |
| Read/Grep/Glob | 仅当前 session workspace 中用户提供的资料 |
| AskUserQuestion | 可用，进入 durable question lifecycle |
| `mcp__host__install_design_skill` | 可用 |
| 当前/其它 Design Skill | 不加载、不发现、不参考 |
| Write/Edit workspace | 不可用；bundle 通过 tool 参数提交 |
| Canvas intent、Host validation、生图 | 不可用 |
| Bash、脚本、任意进程 | 不可用 |

普通 design task 不能安装 Skill。task kind 是结构化协议，不通过 prompt 关键词猜测。

## 2. Authoring 顺序

1. 明确适用场景、目标用户、触发条件和不适用边界。
2. 必要时用 AskUserQuestion 澄清设计原则、工作流、专属资料和完成标准。
3. 起草包含 `name`、`description` 和可选 `project-assets` 的 `SKILL.md`。
4. 只有正文确实需要时才添加 `references/`、`assets/` 或 `project-assets/` 文本资源。
5. 删除平台目录、权限、Host tool、Canvas、turn 和恢复规则。
6. 检查所有正文引用和 project asset 声明都有对应资源。
7. 调用 `mcp__host__install_design_skill`，提交 `skill_id + skill_md + resources`。
8. 仅在安装成功后向用户报告 skill ID、用途、资源和已知限制。

SDK 的自然语言成功不能替代安装结果；`HostCompletionGate` 要求安装 tool 实际成功。

## 3. `SKILL.md` Manifest

最小示例：

```markdown
---
name: editorial-dashboard
description: Design dense editorial operations dashboards for scanning, triage, comparison, and repeated actions. Use for newsroom, moderation, and publishing workflows.
---

# Editorial Dashboard

## Workflow

1. Identify the operator's repeated decisions and exception states.
2. Define the information hierarchy for queues and detail inspection.
3. Design loading, empty, error, permission, and destructive-action states.

## Completion

- Primary queues remain scannable at narrow and desktop widths.
- Repeated actions are efficient and irreversible actions are explicit.
```

安装要求：

- `name` 和 `description` 必填。
- `name` 必须与 `skill_id` 完全一致。
- `skill_id` 使用字母、数字、下划线或连字符，长度不超过 64，并且不能占用内置 ID。
- `description` 同时表达使用时机、典型任务和边界，避免覆盖所有设计请求。
- frontmatter 可以包含其它字段，但平台只解释当前 schema 中定义的字段。
- 正文只写设计领域知识、判断规则、工作流、质量门槛、反例和停止条件。

## 4. Bundle 结构与限制

安装工具接受 `resources: Record<relativePath, textContent>`，只允许三个根目录：

```text
references/       模型按正文指引读取的深度领域资料
assets/           模型可读的文本 tokens、示例或设计参考
project-assets/   Host 安装进 target project 的原样文本资产
```

安装边界：

- resource 最多 128 个；
- `SKILL.md` 和单个 resource 最多 1 MiB；
- bundle 总计最多 4 MiB；
- path 必须是 portable relative path，不能包含绝对路径、反斜杠、空 segment、`.` 或 `..`；
- 不接受其它 resource root、二进制、script 目录或可执行能力；
- 目标 Skill 已存在时失败，不覆盖、不 merge。

这些是 Host 防护，不应复制进生成后的 Skill 正文。

## 5. Project Assets

只有必须原样进入每个新 target、且不应由模型读取或改写的基础资源使用 `project-assets`。

```yaml
---
name: brand-report
description: Design evidence-led reports using the supplied brand foundation...
project-assets:
  - source: project-assets/brand-foundation.css
    path: assets/brand-foundation.css
    href: ../assets/brand-foundation.css
---
```

字段合同：

- `source` 必须在 Skill 的 `project-assets/` 下。
- `path` 必须在 target project 的 `assets/` 下。
- `href` 必须严格等于 `../${path}`，供 `pages/*.html` 使用。
- 对应 `source` 必须包含在安装请求的 resources 中。
- source 和 destination 必须通过 containment、regular-file 和 symlink 检查。

Host 在创建 blank target 或物化 basedOn target 时安装这些 assets。相同 bytes 的重试幂等；目标存在但 bytes 不同则失败关闭，不能覆盖。Agent 只收到可直接使用的 href，不读取、复制、内联或近似重建 source。

模型需要理解后再做判断的资料放 `references/` 或 `assets/`，不能放 `project-assets/`。

## 6. 安装语义

`mcp__host__install_design_skill` 执行：

1. 校验 skill ID、frontmatter、name 一致性和 bundle limits。
2. 在 `$DATA_ROOT/design-skills/` 下创建唯一 staging 目录。
3. 写入 `SKILL.md` 和全部文本 resources。
4. 解析并验证每个 project asset source。
5. 原子 rename 为 `$DATA_ROOT/design-skills/{skillId}/`。

任一步失败都会清理 staging。成功后 catalog API 会将它列为 `source: user`、`selectable: true`、`isDefault: false`。

内置 Skill 来自仓库 `skills/<id>`，用户 Skill 来自 data root。可选 catalog 和唯一默认项由 `listDesignSkills()` 与公开 `isDefault` 字段定义；Web 不应重复写死默认 ID 或内置列表。

## 7. 运行时隔离

每次 design run 只解析 session 当前选中的一个 Skill。平台按 bundle 内容生成 SHA-256 指纹，并在 `$DATA_ROOT/runtime-skill-contexts/` 创建不可变只读 snapshot。

Snapshot 包含 `SKILL.md` 和允许模型读取的正文资源，但排除：

- `agents/`；
- `project-assets/`；
- `script/`；
- `SOURCE.txt`；
- hidden entries；
- 任意 symlink。

运行时 snapshot 最多 512 个文件、16 MiB。既有 fingerprint 目录会重新计算完整性；冲突必须失败。Snapshot 是额外 read root，不是 SDK plugin、全局 Skill discovery 或 workspace link。

Host 从同一个 snapshot 读取 `SKILL.md`，将其和可选设计库作为当前用户轮次的 `<platform_task_context>`。context digest 相同且 Provider conversation 连续时可以不重复注入；切换 Skill 时新内容明确取代旧内容。

## 8. 卸载

`POST /api/skills/design/uninstall` 只卸载用户 Skill：

- 内置 ID、非法 ID 和未安装 ID 拒绝；
- 若任何 session 当前选中该 Skill，或未完成 turn 的有效 task selection 仍引用它，返回冲突；
- 无引用时删除 `$DATA_ROOT/design-skills/{skillId}`；
- 不删除历史 turn、runtime context snapshot 或设计产物来伪造“无引用”。

## 9. 内容边界

Skill 应包含：

- 任务、受众与产品语境的判断方法；
- 信息架构、视觉策略和交互风险的选择依据；
- 何时澄清、何时可以使用中性内容；
- review 方法、反例、冲突处理和停止条件；
- 对 references/assets 的明确按需读取条件。

Skill 不应包含：

- workspace 目录、`.design` schema 或 target path 规则；
- Host tool 名称、调用顺序或权限策略；
- SSE/Canvas event、Provider continuation、turn state 或 recovery mode；
- 产品仓库实现路径或要求模型搜索平台文档的指令；
- shell 命令、脚本或隐式执行依赖；
- 无真实浏览器能力却要求 Agent 声称已验证的结果。

判断标准：如果另一个兼容 Host 使用同一设计方法，这段内容是否仍然成立。只描述当前平台实现的内容不属于 Design Skill。

## 10. Authoring 验收

- description 能可靠触发目标场景，但不会吞掉无关任务；
- 规则包含适用条件、冲突处理和停止条件；
- 没有为单个样例写死用户、品牌、ID、页面名或固定风格；
- 所有资源引用都随 bundle 提交；
- project assets 仅用于必须原样安装的文本资产；
- 没有平台协议、脚本、shell 或未声明依赖；
- install tool 成功，catalog 可解析新 Skill；
- 未执行的浏览器检查明确标记为待验证。
