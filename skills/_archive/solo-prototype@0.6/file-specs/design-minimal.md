# Design project — canvas layout (solo-prototype@0.5)

> **平台 SSOT**：[`docs/host-contract.md`](../../../../docs/host-contract.md)  
> 本文件只给 Skill 侧速查；冲突以 Host Contract 为准。

新建项目请调用 Host tool **`mcp__host__create_design_project`**（SDK `tool()`，进程内注册），不要手写目录。

## Directory

```
<project-name>/
├── <project-name>.design
├── colors_and_type.css      # optional
├── assets/                  # optional
└── pages/
    └── {slug}.html
```

禁止：`partials/`、`orchestration-summary.json`、`generation-tree.json`。

## Naming

| Type | Rule | Example |
|------|------|---------|
| Project | kebab-case = `.design` basename | `coffee-app/coffee-app.design` |
| Page | kebab-case | `pages/order-detail.html` |
| Page id | `page-{slug}` | `page-order-detail` |

## Platform tools

- `mcp__host__create_design_project` — 骨架
- `mcp__host__validate_host_contract` — 交付前自检

设计哲学 / 美学 / 工作流：见 `references/system-prompt.md` 与 `references/skills/`。
