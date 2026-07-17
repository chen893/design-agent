# Design project — minimal spec (solo-prototype)

## Directory

```
<project-name>/
├── <project-name>.design
├── colors_and_type.css      # token SSOT（写入后由 apply-theme-head 内联进各页）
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

## colors_and_type.css（推荐骨架）

```css
:root {
  /* Brand — single primary only */
  --primary: #1677ff;
  --primary-hover: #0958d9;
  --primary-foreground: #ffffff;
  --primary-bg: rgba(22, 119, 255, 0.08);

  /* Surfaces */
  --background: #ffffff;
  --foreground: rgba(0, 0, 0, 0.88);
  --card: #ffffff;
  --card-foreground: rgba(0, 0, 0, 0.88);
  --muted: rgba(0, 0, 0, 0.04);
  --muted-foreground: rgba(0, 0, 0, 0.45);
  --border: rgba(0, 0, 0, 0.06);
  --input: rgba(0, 0, 0, 0.15);
  --ring: #1677ff;

  /* State */
  --success: #52c41a;
  --warning: #faad14;
  --error: #ff4d4f;
  --info: #1677ff;
  --destructive: #ff4d4f;
  --destructive-foreground: #ffffff;

  /* Radius */
  --radius-sm: 4px;
  --radius-md: 6px;
  --radius-lg: 8px;

  /* Type */
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
    "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --font-mono: "SF Mono", Consolas, "Liberation Mono", monospace;
}

.dark {
  --background: #141414;
  --foreground: rgba(255, 255, 255, 0.85);
  --card: #1f1f1f;
  --card-foreground: rgba(255, 255, 255, 0.85);
  --muted: rgba(255, 255, 255, 0.08);
  --muted-foreground: rgba(255, 255, 255, 0.45);
  --border: rgba(255, 255, 255, 0.12);
  --input: rgba(255, 255, 255, 0.2);
  --primary-bg: rgba(22, 119, 255, 0.2);
}
```

按 tone 只改主色与表面倾向。不要加 `--secondary` / `--accent` brand hue。

`apply-theme-head.mjs` 会把上述变量桥到 Tailwind `@theme inline`（无前缀模式：直接映射 `--primary` → `--color-primary` 等）。

**命名注意**：保持无前缀（`--primary`、`--background`）。不要写成 `--brand-primary` 除非整文件统一前缀；也不要只靠改名绕过脚本。`--primary-foreground` 是合法无前缀 token，脚本已按无前缀处理。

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

## HTML rules

1. `<html lang="…" class="light|dark">` 静态写死，禁止主题切换脚本
2. `<head>` 由 `apply-theme-head.mjs` 生成/刷新；含 `theme-vars`、Tailwind v4、Lucide、`@theme inline`
3. 主 Agent 只写 `<main>`：Tailwind 布局 + token / 语义色类 + Lucide / 内联 SVG
4. **禁止** `<link rel="stylesheet" href="colors_and_type.css">`
5. **禁止** Tailwind 调色盘色与大段硬编码色
6. 图片：`assets/...`（项目根）或 `../assets/...`（相对 pages）；禁止外链 / base64 占位图滥充

## deviceType

`'desktop' | 'mobile' | 'tablet' | 'freeSize'`，默认 `desktop`。
