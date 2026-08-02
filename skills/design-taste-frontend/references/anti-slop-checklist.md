# Anti-slop 设计与交付清单

本文件用于构建前定向和交付前机械复核。规则按 brief 解释，但标为硬规则的项目不能因“看起来更酷”而跳过。

## 目录

1. 版式与层级
2. 字体
3. 颜色与材质
4. Hero 与导航
5. Sections 与 cards
6. 图片与品牌资产
7. 文案与数据
8. 交互与动效
9. 无障碍与性能
10. 机械检查

## 1. 版式与层级

- 先选一个可描述的构图观念，例如 asymmetric split、editorial column、media-led scroll、bento with one anchor tile。不能只说“现代、简洁”。
- `DESIGN_VARIANCE > 4` 时避免全页对称居中。使用偏置、不同纵向起点、真实媒体比例和有目的的留白。
- 不用 viewport 宽度线性缩放所有字号。用稳定的 type scale 与 `clamp()` 上下限。
- 固定格式元素使用明确的 grid tracks、`aspect-ratio`、min/max 或 container constraints，避免内容变化造成布局跳动。
- 桌面不出现 CTA 换行、两行导航、悬空小段落和被裁切的 italic descender。
- 移动端不照搬桌面不对称。小于 768px 时回到清晰单列，并重新检查阅读顺序。

## 2. 字体

- Display type 服务于品牌，不以巨大字号代替层级。
- 默认不用 Inter。只有 neutral、Linear-style、公共服务或既有品牌指定时使用。
- Serif 只用于明确的 editorial、publication、heritage 或品牌指定场景；创意 agency、现代作品集和 premium consumer 本身不是理由。
- 不默认 Fraunces 或 Instrument Serif。
- 同一句 headline 的强调使用同家族 bold/italic，不随机混入另一字体。
- 斜体单词含 y、g、j、p、q 等 descender 时，line-height 至少 1.1，并为下沿留空间。
- 字距必须自然。正文不使用负 letter-spacing；小尺寸全大写标签数量受限。

## 3. 颜色与材质

- 选择一套中性色温和一个 accent，全页锁定。
- 默认不用紫蓝 glow、彩虹渐变字、外发光和纯黑 `#000`。
- Premium consumer 不自动套米白 + 黄铜/陶土 + espresso。优先考虑 cold luxury、forest、cobalt + one neutral、terracotta + cool slate、monochrome + saturated pop。
- 阴影按背景色调着色，不使用浓重纯黑 drop shadow。
- Glass 只在 premium media overlay 等适合的场景使用，并包含边缘高光、实体色 fallback 和足够对比度。
- 选定圆角规则后全页执行。若按钮、卡片、输入使用不同半径，规则必须可解释且一致。

## 4. Hero 与导航

硬规则：

- 桌面导航单行，高度不超过 80px；项目多时收进 menu。
- Hero headline 桌面最多两行，subtext 最多 20 个英文单词或等量中文信息，CTA 初始视口内可见。
- Hero 文字元素最多四类：可选 eyebrow、headline、subtext、CTA group。
- Hero 不放 feature bullets、价格 teaser、信任头像行、工具兼容说明或滚动提示。
- Hero 使用真实视觉。不要用渐变 blob、网格线、假 terminal 或假 dashboard 填右侧。
- “Trusted by” logo wall 位于 hero 之后，logo-only，不在 logo 下添加行业分类。
- 禁止默认出现 BETA、V0.6、INVITE ONLY 等版本 eyebrow，除非产品真实处于该阶段且 brief 要求展示。
- 禁止在 hero 底部添加 `DESIGN / BUILD / SHIP` 一类装饰文字条。

## 5. Sections 与 cards

- Eyebrow 最多每三个 section 一个，数量不超过 `ceil(sectionCount / 3)`。
- 不用 `01 / CAPABILITIES`、`002 FEATURED` 等 section 编号 eyebrow。
- 禁止把“左大标题 + 右上角悬浮小说明”当默认 section header；说明放在标题下方。
- 同一种 section layout family 全页最多出现一次；允许同家族有实质不同的构图，但不能只是换文案。
- 左图右文 / 左文右图的 zigzag 最多连续两节。
- 不做三张完全等宽、等高、等内容量的 feature cards。
- Bento 有 N 条内容就有 N 个格子，不能留空格。多格网格至少 2-3 格有图片、色块、纹理或真实数据形态。
- Cards 只在需要独立边界、点击目标或层级时使用。不要 card 套 card，也不要把整个 section 做成漂浮大卡片。
- 长 spec 不逐行加上下边框。改用分组、featured-vs-rest、二维 spec tiles 或 disclosure。
- Scroll marquee 全页最多一个，且必须服务于内容广度。

## 6. 图片与品牌资产

优先顺序：

1. 用户提供的产品、品牌或作品资产。
2. 环境中的图像生成工具，按实际 section 比例生成。
3. 许可明确的真实网络图片。
4. 明确标注用途与尺寸的 placeholder。

硬规则：

- 页面不能以纯文字冒充完成的视觉产品。Landing 和 portfolio 通常至少需要 hero 主视觉与 1-2 张支持图片。
- 不手绘常见 SVG 图标，不用 Unicode 符号替代标准操作图标。
- 不用 div-based fake screenshot。需要产品状态时用真实 screenshot、生成图或真正能操作的组件。
- 图片上不覆盖 `PLATE 02`、`FIELD NOTES` 等装饰标签。
- 没有真实摄影师与授权信息时，不编造 photo credit。
- 真实公司 logo 使用真实品牌资源并提供准确 alt；虚构品牌不要伪造知名背书。

## 7. 文案与数据

- 每个 section 默认：不超过 8 词的英文标题或等量中文标题、不超过 25 词的说明、一个视觉或一个操作。
- 全页使用同一种 copy register，不混合技术终端语气、诗性 editorial 和强销售口吻。
- 不使用 Elevate、Seamless、Unleash、Next-Gen、Revolutionize 等空泛动词；改成具体动作与结果。
- 不使用 Quietly trusted by、From the field、Currently on the bench 等表演性标签。
- 不编造 Acme、Nexus、SmartFlow、Cloudly 等默认 startup 名称。
- 不使用 John Doe、Jane Doe 等占位名字和 generic avatar。
- 百分比、倍数、性能值、库存数和工程规格必须来自 brief/真实来源，或在页面中清楚标为 sample data。
- Testimonial 正文最多三行，署名包含姓名和角色/公司。
- 同一 intent 的 CTA 全页使用同一个 label，例如 contact 只用一种说法。
- 可见文案中不使用 em dash 或 en dash 作分隔符，改用句号、逗号、换行或普通 hyphen。
- 禁止天气、城市时间、版本 footer 和 scroll cue，除非任务真实需要这些信息。

交付前逐字阅读 headline、body、label、button、caption、alt、helper、error 与 footer。任何含混指代、语法错误、强行隐喻或似是而非的“聪明文案”都改成直接句子。

## 8. 交互与动效

- 动画必须表达层级、叙事、反馈或状态转换。只因“看起来酷”不成立。
- 自动动效尊重 `prefers-reduced-motion`；parallax、pin、marquee 和无限循环在 reduce 下静止。
- 只动画 `transform` 与 `opacity`，避免动画 `top`、`left`、`width`、`height`。
- 不用 custom cursor，不在每张卡上放无限循环，不堆多个动画库。
- Button 有 hover、focus-visible、active、disabled；active 可使用轻微 `translateY` 或 `scale(.98)`。
- Loading skeleton 应匹配最终布局。Empty state 说明如何产生内容。Error 与相关上下文相邻，不用 toast 代替持久错误。
- 表单 label 在 input 上方；placeholder 不是 label；helper 与 error 通过语义关系关联。
- Modal、menu、accordion 需要键盘操作、Escape 关闭、正确焦点移动与恢复。

## 9. 无障碍与性能

- 正文对比度至少 WCAG AA；按钮、placeholder、helper、error 与 focus ring 都单独检查。
- 纯图标按钮有 `aria-label`；装饰图标 `aria-hidden="true"`；图片 alt 描述内容与用途。
- focus-visible 清晰且不被 sticky header、overflow 或 outline reset 裁掉。
- 语义 heading 顺序连续；导航、main、section、footer 使用正确 landmark。
- Hero image 预留尺寸并优先加载；其余图片 lazy-load。不要让字体或媒体造成 CLS。
- 限制第三方 CDN 数量和总下载量。非首屏脚本使用 `defer` 或 module，重型效果按需初始化。
- Grain/noise 只放在固定、pointer-events none 的轻量伪元素，不挂在滚动容器上持续重绘。
- z-index 使用小而明确的层级：content、sticky nav、overlay、modal。不要到处写任意大值。

## 10. 机械检查

交付前按顺序验证：

1. 统计 section 数与 eyebrow 数，满足 `eyebrow <= ceil(sectionCount / 3)`。
2. 搜索并删除可见文案中的 em dash、en dash、版本标签、scroll cue 和装饰 locale strip。
3. 搜索外部 URL，确认每个依赖固定版本且请求成功。
4. 确认没有 npm 安装说明、bare module import、JSX/TSX 或框架运行时。
5. 在桌面和 390px 窄屏检查导航、hero、grid、modal、footer 与 fixed controls。
6. 用键盘走完所有链接、按钮、菜单、dialog、accordion 和表单。
7. 开启 reduced motion，确认内容仍完整且 scroll 顺序正常。
8. 模拟 CDN 脚本失败，确认正文、导航和主 CTA 仍可用。
9. 检查控制台、资源请求、横向 overflow、图片比例与布局跳动。
10. 重新阅读全部可见文案，并验证所有数据来源或 sample 标记。
