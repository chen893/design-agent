# UX Quality Gate — solo-prototype@0.3

蒸馏自 ui-ux-pro-max 优先级规则，裁切为 **HTML + Tailwind + 画布预览** 场景。  
生成后、跑 `scan-minimal` 前快速过一遍。勿把本文件原文念给用户。

## Pre-delivery（必过）

### 视觉与 token

- [ ] 无 emoji 结构图标；Lucide / SVG 语汇一致（stroke 统一）
- [ ] 颜色全部来自 `colors_and_type.css` / 语义类；无 Tailwind 调色盘色、无散落 HEX
- [ ] 正文对比度看起来够（浅底深字 / 深底浅字）；次要文案仍可读
- [ ] 全页同一风格；每屏只有一个主 CTA

### 交互

- [ ] 可点击元素有 `cursor-pointer` 与 hover/active 反馈（`transition-*` 约 150–300ms）
- [ ] 图标按钮有 `aria-label`（或可见文字）
- [ ] mobile / 触控页：主操作触控面积不小于约 44×44
- [ ] 禁用态视觉可辨且不可点
- [ ] 不依赖「只有 hover 才知道能点」

### 布局

- [ ] 无意外横向滚动
- [ ] 桌面主栏有合理 `max-w-*` + 水平 padding
- [ ] sticky/固定顶栏或底栏不挡住正文（内容区有对应 padding）
- [ ] 间距有 4/8 节奏，同级区块一致
- [ ] 长段落行宽可控（非通栏挤满大屏）

### 内容与无障碍

- [ ] 标题层级大致连续（一页一个主 `h1` 语义）
- [ ] 有意义图片有 `alt`；纯装饰 `alt=""`
- [ ] 表单有可见 label；错误靠近字段
- [ ] 状态不只靠颜色（配合文字或图标）
- [ ] 信息架构：返回/关闭出口清晰（多步或弹层）

### 动效（若有）

- [ ] 仅 `transform` / `opacity`；时长克制
- [ ] 每屏重点动效 ≤1–2 处；无持续 bounce 刷屏

## 按产品类型的快检

| 类型 | 额外注意 |
|---|---|
| 落地页 / 官网 | 首屏单一主张；社会证明与功能分节；CTA 重复不过密 |
| 仪表盘 | 密度更高；对齐与表格可读；少装饰动效 |
| 电商 | 价格/主 CTA 极清晰；卡片图 `aspect-*` + `object-cover` |
| App 壳 / mobile | 底栏 ≤5；触控目标与底安全间距；正文 ≥16px |
| 表单重页 | label、帮助文案、错误、提交 loading 态 |

## 反模式速查

| 看到这个 | 改成 |
|---|---|
| `bg-blue-500` / 随意 HEX | 语义 token / `bg-primary` |
| 🎨 当设置图标 | Lucide + `aria-label` |
| 首屏统计条+贴纸+多段推销 | 砍到品牌+一句标题+一句支持+CTA+主视觉 |
| 紫光玻璃拟态默认皮肤 | 按产品 brief 重选主色与材质 |
| `outline-none` 且无 ring | `focus-visible:ring-2` + token ring 色 |
| 可点卡片无反馈 | `hover:` + `transition-shadow/colors` |
| 灰字叠浅灰底 | 提高 `--foreground` / `--muted-foreground` 对比 |

## 不在本闸门内（由工程脚本负责）

- `.design` / `pages` 文件是否齐全 → `scan-minimal.mjs`
- theme head 是否内联 → `apply-theme-head.mjs`
