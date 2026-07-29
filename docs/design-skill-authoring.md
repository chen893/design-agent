# 创建自定义设计 Skill（Agent 指引）

给 Design Agent 用的简短手册：用户说「帮我创建一个设计 Skill」时按此流程，**不要**让用户在 UI 粘贴整份 `SKILL.md`。

## 步骤

1. **访谈**：触发场景、产出形态、与 Host Contract 的边界（AskUserQuestion，信号已足可跳过）。
2. **起草** `SKILL.md`：YAML frontmatter（`name` / `description`）+ 正文工作流。
3. **声明契约**：正文必须写明遵守 Host Contract（`docs/host-contract.md` / `Host Contract`）。
4. **自审**：触发描述是否够准、是否过拟合、是否与平台落盘形状冲突。
5. **安装**：调用 `mcp__host__install_design_skill`（`skill_id` + `skill_md`）。
6. **收尾**：告诉用户 `skillId`，提示在输入框旁「设计 Skill」菜单选用。

## 质量条

- `description` 含「何时使用」与触发关键词。
- 工作流写清期望产出（`.design` + `pages/*.html` 由 Host tools 建骨架，Skill 只定怎么做设计）。
- 不发明 `partials/`、旁路 `create_design_project` 的目录布局。

## 相关

- Host Contract：`docs/host-contract.md`
- 安装工具：`mcp__host__install_design_skill`
- 内置可选：`claude-design`（默认）/ `design-prompts` / `huashu-design` / `od-craft` / `vercel-design`
