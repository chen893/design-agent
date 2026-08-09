---
name: design-taste-frontend
description: 为落地页、作品集、品牌页和视觉重设计提供抗模板化的前端设计方法。用于生成或改造可直接预览的单页 HTML；以原生 HTML/CSS/JavaScript 为默认，只允许通过浏览器 CDN 引入固定版本依赖，不使用 npm、React、Next.js、JSX/TSX 或构建步骤。遇到密集仪表盘、数据表或多步骤流程时使用本 Skill 的任务优先降级策略。
---

# Design Taste Frontend：单页 HTML 版

从 brief 推断正确的视觉语言，再交付有辨识度、可响应、可访问的单页界面。设计品位不依赖框架；默认使用语义 HTML、CSS 变量、CSS Grid 和少量原生 JavaScript。

## 开始前必须读取

- 每次构建或重设计前读取 [references/anti-slop-checklist.md](references/anti-slop-checklist.md)，用它约束构图、排版、文案和交付检查。
- 只有准备引入第三方依赖时才读取 [references/cdn-compatibility.md](references/cdn-compatibility.md)，并逐项通过其中的 CDN 门禁。

## 1. 先读懂 brief

按顺序提取这些信号：

1. 页面类型：SaaS / 消费品牌 / agency / event landing、portfolio、editorial、redesign。
2. 用户使用的氛围词：minimal、calm、Linear-style、brutalist、premium、playful、serious B2B、editorial、glassy、dark tech。
3. 参考信号：URL、截图、竞品、用户明确指出喜欢或讨厌的部分。
4. 受众：技术采购者、设计敏感消费者、招聘经理、公共服务用户等。
5. 已有品牌资产：logo、颜色、字体、摄影和文案语气。重设计必须从这些资产出发。
6. 隐性限制：无障碍、受监管行业、信任优先、电商转化、儿童用户等。这些限制覆盖审美偏好。

生成代码前先给出一行 Design Read：

> Reading this as: <page kind> for <audience>, with a <vibe> language, leaning toward <aesthetic family> in native HTML/CSS.

如果两种方向会产生实质不同的结果，只问一个澄清问题。能够从上下文判断时直接声明并继续。

不要自动使用紫蓝渐变、暗色 mesh 居中 hero、三张等宽 feature 卡、全页玻璃拟态或 Inter + slate 灰色系。

## 2. 声明三个旋钮

在实现前明确给出数值和一句理由：

| 旋钮 | 1 | 10 | 基线 |
| --- | --- | --- | --- |
| `DESIGN_VARIANCE` | 严格对称 | 强烈不对称 | 8 |
| `MOTION_INTENSITY` | 静态 | 电影感编排 | 6 |
| `VISUAL_DENSITY` | 画廊留白 | 座舱密度 | 4 |

常用推断：

- 极简、冷静、editorial、Linear-style：`5-6 / 3-4 / 2-3`
- premium consumer、Apple-adjacent：`7-8 / 5-7 / 3-4`
- playful、agency、Awwwards、experimental：`9-10 / 8-10 / 3-4`
- trust-first、公共服务、强无障碍：`3-4 / 2-3 / 4-5`
- redesign preserve：匹配原站 variance / motion + 1 / 匹配原站 density

旋钮是全页约束。不要在后续章节偷偷换一套密度、动效或圆角语言。

## 3. 单页 HTML 技术门禁

以下规则为硬约束：

1. 交付必须是浏览器可直接加载的 HTML、CSS 和 JavaScript。不要创建 `package.json`、构建配置或安装步骤。
2. 不使用 React、Next.js、Vue、Svelte、JSX、TSX、Server Components、npm 包导入或裸模块说明符。
3. 默认使用原生 CSS 与 Web APIs。简单 reveal 用 `IntersectionObserver`，状态用 DOM 事件与属性，动画优先 CSS / Web Animations API。
4. 第三方库只能通过 `<link>`、普通 `<script>` 或浏览器可解析的 ESM CDN URL 引入。固定精确版本，不使用 `latest`。
5. 引入前从可信发行说明确认浏览器产物、精确版本和许可；实际 URL、Content-Type、
   CORS 与模块解析由 Host 浏览器 QA 验证。
6. 依赖若没有可靠的浏览器 CDN 产物，改用原生实现；原生实现代价过高时，删除或简化该效果。不要把 npm 用法伪装成 CDN 方案。
7. CDN 失败不能让正文、导航或主 CTA 消失。关键内容先以静态 HTML 呈现，再渐进增强。
8. 一页尽量不超过一个 UI/样式系统、一个图标族和一个高级动画库。

## 4. 选定视觉基础

优先级如下：

1. 用户提供的品牌系统或设计库。
2. 原生 CSS 构建的明确美学：editorial、brutalist、bento、dark tech、cold luxury、monochrome + one accent 等。
3. 只有 brief 明确要求且存在可靠浏览器发行版时，使用 CDN 设计系统。

不要把审美趋势冒充官方设计系统。Apple Liquid Glass 在 Web 上只能称为 frosted-glass approximation；使用 `backdrop-filter`、分层边框和透明度回退实现。

如果用户指定的官方系统只提供框架/npm 版本，明确说明当前单页 HTML 约束不支持官方实现。可以借鉴视觉原则，但不能声称使用了官方组件。

## 5. 构图和内容

### Hero

- Hero 必须适配初始视口：标题桌面最多 2 行，说明不超过 20 个英文单词或等量中文信息，CTA 无需滚动即可看到。
- Hero 最多四类文字：可选 eyebrow、headline、subtext、CTA 组。
- `DESIGN_VARIANCE > 4` 时优先非对称 split、偏置留白或内容与真实视觉资产的关系，不默认居中。
- Hero 需要真实产品、人物、地点、作品或状态视觉。纯文字加装饰渐变不是完成态。
- logo wall 放在 hero 下方的独立 section，不塞进 hero 文案栈。

### Sections

- 每个 section 只承担一个信息任务。默认是短标题、短说明、一个视觉或一个操作。
- 八个 section 至少使用四种布局家族；同一种 split 不连续出现三次。
- Bento 单元数必须与内容数一致，不能用空格子凑构图；多单元网格至少有 2-3 个真实视觉变化。
- 超过五项的列表改用分组、accordion、tabs、scroll-snap、carousel 或有意义的二维布局。
- 多列布局必须在同一实现中写出 `< 768px` 的单列回退。

### 视觉系统锁定

- 全页一个主 accent。品牌未要求时避免 AI purple / blue glow。
- 全页一个圆角规则，例如卡片 12px、输入 8px、按钮 pill；不要随机混用。
- 全页使用同一 light、dark 或 auto 主题策略。除非 brief 明确要求一次主题叙事转换，不在 section 间反转主题。
- 卡片只用于真实层级。能用留白、分组和单条分隔线表达时，不套卡片。

## 6. 字体、图标和资产

- 优先使用已有字体资产或可靠系统字体栈。使用远程字体时必须设置本地 fallback，并避免字体加载导致布局跳动。
- Serif 只在品牌明确指定，或确属 editorial / heritage / publication 时使用。不要默认 Fraunces 或 Instrument Serif。
- 标题强调使用同一字体家族的粗体或斜体，不为一个词随机混入另一种字体。
- 图标使用一个 CDN 可用的完整图标族，不手绘常见操作图标。按钮中的图标需要可访问名称或相邻文本。
- 优先使用用户资产或图像生成工具，其次使用明确可用的真实图片 URL。图片必须有尺寸或 `aspect-ratio`，有准确 `alt`，非首屏图片使用 lazy loading。
- 不用 `<div>` 拼假的 dashboard、terminal 或 screenshot。需要产品画面时使用真实截图、生成图或真正可操作的小型组件。

## 7. 动效和交互

每个动画先回答它传达什么：层级、叙事、反馈或状态变化。无法回答就删除。

- `MOTION_INTENSITY <= 3`：只做 hover、focus、active。
- `4-7`：CSS / Web Animations API + `IntersectionObserver`，只动 `transform` 和 `opacity`。
- `8-10`：只有 scroll pin、scrub 或复杂时序确有价值时，才通过 CDN 使用 GSAP + ScrollTrigger。
- 所有自动运动都尊重 `prefers-reduced-motion`。高级 scroll 效果在窄屏和 reduced motion 下退化为普通纵向内容。
- 不用逐帧 `scroll` 监听，不在 scroll 事件中反复写布局属性。
- 全页最多一个 marquee。不要添加自定义鼠标光标。
- 所有监听器、observer、timeline 和动画实例都提供清理路径。

交互必须有完整状态：默认、hover、focus-visible、active、disabled，以及适用时的 loading、empty、error。表单 label 在输入框上方，placeholder 不能代替 label，错误信息与对应字段关联。

## 8. Redesign 模式

先判断是 preserve 还是 overhaul；不明确且会影响方向时只问一次。

改动前审计：

- 品牌 tokens、字体、logo、圆角和图片处理。
- 信息架构、导航、anchor、关键转化路径。
- 有效内容、填充内容、签名式交互和文案语气。
- 移动端、无障碍、性能、SEO 与 analytics 的现状。
- 当前三个旋钮数值，作为起点而不是套用基线。

默认按 typography、spacing、color calibration、motion、hero recomposition、full block replacement 的顺序逐步现代化。未经用户明确同意，不改 URL、导航标签、表单字段、logo、法律文案和追踪标识。

## 9. Agent 交付检查

逐项确认，不满足就继续修复：

- Design Read、三个旋钮和视觉基础已明确。
- 没有 npm/build/framework 依赖；所有第三方资源通过已验证且固定版本的 CDN 加载。
- 核心内容和主操作不依赖 CDN 脚本首次执行才出现。
- 源码包含窄屏重排、长文本约束和 reduced-motion 回退。
- 主题、accent、圆角和图标族全页一致。
- CTA 意图不重复，按钮标签桌面不换行，对比度满足 WCAG AA。
- Eyebrow 数量不超过 `ceil(sectionCount / 3)`，没有 section 编号式 eyebrow。
- 使用真实视觉资产，没有 div-based fake screenshot、装饰性图片标签或虚假精确数据。
- 所有可见文案已逐字复核，没有含混指代、强行诗意和营销套话。
- 动画有理由、有 reduced-motion 回退，只改变 transform / opacity。
- 语义结构、键盘顺序、focus-visible、表单标签、图片 alt 均完整。
- 图片预留尺寸；首屏资源不过重；无明显 CLS、横向滚动或主线程长任务。
- 没有裸模块、构建时语法或显然无法由浏览器直接解析的依赖。

没有浏览器能力时到此停止源码审查，并明确记录“Host 浏览器 QA 待完成”。不得声称已经
检查 viewport、键盘行为、console、network 或 CDN failure。

## Host 浏览器 QA（平台验收，不由 Agent 自证）

Host QA 在产物生成后验证代表性桌面与窄屏、键盘路径、reduced motion、console、network、
横向 overflow、资源失败降级和关键交互。QA 结果属于外部验收证据，不通过修改本 Skill
提示词或要求 Agent 自报完成来替代。

## Specialty fallback

始终保持本 Skill 被选中。遇到密集 dashboard、复杂数据表、多步骤 wizard、代码编辑器、
实时协作 UI 或原生移动端时，不切换 Skill、不只做 marketing 外壳：降低 variance 和 motion，
提高 density，优先扫描效率、状态、表单语义、错误恢复和核心任务路径。无法在单页 HTML 中
真实承载的原生能力使用诚实的 Web 等价实现，并在交付中说明限制。
