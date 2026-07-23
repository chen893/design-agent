# Design project — canvas layout (solo-prototype@0.5)

本文件**只**规定 Design Agent 画布能打开的项目形状。设计哲学、美学、工作流、审查一律遵循 `references/system-prompt.md` 与 `references/skills/`（Claude Design，原文）。

## Directory

```
<project-name>/
├── <project-name>.design
├── colors_and_type.css      # optional token SSOT（有品牌/token 时推荐）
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
| Asset | semantic kebab-case | `assets/hero-main.jpg` |

## .design JSON

```json
{
  "data": [
    {
      "id": "page-index",
      "title": "首页",
      "type": "page",
      "version": 1,
      "createdAt": 1712476800000,
      "devMetadata": {
        "htmlSrc": "pages/index.html",
        "interactions": []
      },
      "canvasData": { "x": 0, "y": 0, "group": 0 }
    }
  ],
  "config": {
    "autoLayout": true,
    "deviceType": "desktop",
    "projectName": "示例原型"
  }
}
```

### Page / Interaction / Image

- Page `id`: `page-{slug}`；`htmlSrc`: `pages/{slug}.html`
- Interaction: `{ domId, targetPageId, hideEdge?, transitionLabel? }`；HTML 需 `data-dom-id`
- 可见出口默认 ≤ 1（线性链）；返回/nav 用 `hideEdge: true`
- Image（有图才登记）: `image-NNN`，`imageSrc: assets/...`，title 用用户语言

## HTML placement

- 每个页面一个 `pages/{slug}.html`，内容由 Claude Design 流程决定（HTML/CSS/JS/SVG 均可）
- 相对资源（CSS / 图片 / 脚本）写项目根相对或 `../assets/`；画布预览会注入 `<base>` 并重写相对 URL
- `colors_and_type.css` 可选；有则可用 `<link rel="stylesheet" href="colors_and_type.css">` 或按 system-prompt 的 token 习惯组织

## deviceType

`'desktop' | 'mobile' | 'tablet' | 'freeSize'`，默认 `desktop`。
