# 单页 HTML 的 CDN 兼容规则

只在原生 Web 平台不足以可靠实现需求时读取本文件。目标不是把 npm 依赖逐个换成 CDN，而是减少依赖，并确保留下来的每一个依赖都能被浏览器直接加载。

## 目录

1. 依赖决策树
2. 引入前验证
3. 可用基线
4. 明确剔除
5. 原生交互模式
6. 高级滚动模式

## 1. 依赖决策树

按顺序判断：

1. 原生 HTML/CSS/Web API 能否在合理代码量内完成？能则不用库。
2. 当前页面是否真的需要该效果？只为装饰则删除。
3. 库是否提供浏览器可直接运行的 UMD/IIFE、CSS 或完整 ESM 产物？没有则删除该依赖。
4. 是否能固定精确版本，并从官方 CDN、jsDelivr、cdnjs、unpkg 或可信 ESM CDN 加载？不能则删除。
5. 是否需要 JSX 转译、Node polyfill、bundler plugin、CSS 构建、动态 bare import 或服务端运行时？任一为是则不兼容。
6. CDN 被拦截时，核心信息与主操作是否仍可用？不能则重新做渐进增强。

不要输出任何安装命令，不要创建依赖清单，不要建议用户在单页项目里补构建链。

## 2. 引入前验证

每次实现时重新验证，不因本文件列出过就盲信：

- 请求最终状态为 200，没有登录、跳转到 HTML 页面或区域限制。
- JavaScript 的 `Content-Type` 合理，CSS 实际返回 CSS。
- URL 固定精确版本，例如 `@3.15.0`，不写 `@latest`、`@next` 或无版本 URL。
- ESM 文件内部不含浏览器无法解析的裸模块说明符。
- 浏览器控制台无 CORS、MIME、模块解析和 source map 致命错误。
- 库的许可证与页面用途兼容。
- 使用 `integrity` 时，hash 必须来自该精确文件；不确定时不要编造 SRI。

版本号会变化。以下 URL 是已验证的兼容形式，不代表永远的最新版；更新版本时必须重新测试。

## 3. 可用基线

### 原生 CSS，默认选择

使用 CSS variables、Grid、Flexbox、container/media queries、`clamp()`、`aspect-ratio`、`position: sticky`、scroll snap、`@keyframes` 和 `prefers-reduced-motion`。

不要为了写 utility class 默认加载 Tailwind。单页中原生 CSS 更容易控制 token、级联、关键路径和降级行为。

### Phosphor Web Icons 2.1.2

适合普通 UI 图标。只加载一个 weight：

```html
<link
  rel="stylesheet"
  href="https://unpkg.com/@phosphor-icons/web@2.1.2/src/regular/style.css"
>
```

```html
<button type="button" aria-label="打开菜单">
  <i class="ph ph-list" aria-hidden="true"></i>
</button>
```

如果图标 CSS 加载失败，纯图标按钮会失去含义，因此关键操作优先保留可见文字，或提供文本 fallback。

### Tailwind Browser 4.3.3，可选

只有现有页面已经使用 Tailwind utility，或用户明确要求 Tailwind 原型时才使用：

```html
<script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.3"></script>
```

这是浏览器运行时方案，不等同于生产构建。复杂页面仍优先原生 CSS；不要引用 PostCSS、Vite plugin、config 文件或 npm 安装步骤。

### GSAP + ScrollTrigger 3.15.0，可选

仅用于确有叙事价值的 pin、scrub、timeline：

```html
<script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/ScrollTrigger.min.js"></script>
```

加载后先确认全局 `gsap` 与 `ScrollTrigger` 存在，再渐进增强。普通 reveal、hover、accordion 不得为此加载 GSAP。

### Three.js 0.185.1，可选

只有用户明确需要 3D 且 3D 是主要体验时使用 ESM：

```html
<script type="module">
  import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.185.1/build/three.module.js";
  // Scene code here. Keep readable HTML content outside the canvas.
</script>
```

控制下载成本，暂停离屏渲染，提供静态 fallback，并在 mobile 与 reduced motion 下减少粒子、后处理和像素比。

### Bootstrap 5.3

只有 brief 明确偏向快速、常规、本地商业站，且官方 CDN 文件已在实现时验证时使用。不要把 Bootstrap 与 Tailwind 或另一套 UI system 混在同一页，也不要原样交付默认主题。

### Shopify Polaris Web Components

只适用于真实 Shopify app surface，并使用 Shopify 官方提供的浏览器脚本。普通品牌落地页不使用 Polaris。

## 4. 明确剔除

在本单页 HTML skill 中不使用以下内容：

- React、ReactDOM、Next.js、RSC、`next/font`、JSX、TSX。
- `motion/react`、Framer Motion React API、React hooks 和 Client Component 分层。
- shadcn/ui、Radix React Themes、Fluent React、Carbon React、Atlaskit React、Primer React Brand。
- Zustand、Jotai、React Context 等框架状态方案。
- Tailwind PostCSS/Vite plugin、npm-only plugin、需要扫描源码的构建配置。
- 只给出 npm/yarn/pnpm 安装方式且没有稳定浏览器产物的组件库。
- 需要 bundler loader 的字体、图片、shader 或 worker import。

Material、Fluent、Carbon、Atlassian、Primer、GOV.UK、USWDS 等品牌系统若没有已提供的本地编译资产或当前可验证的官方浏览器发行版，不冒充完整实现。可以引用其公开设计原则，但必须标注为 inspired by，而不是 official component implementation。

## 5. 原生交互模式

### Reduced motion

```js
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
```

CSS 自动动效只在 no-preference 下开启：

```css
@media (prefers-reduced-motion: no-preference) {
  .reveal {
    opacity: 0;
    transform: translateY(1.25rem);
    transition: opacity 600ms cubic-bezier(.16, 1, .3, 1),
                transform 600ms cubic-bezier(.16, 1, .3, 1);
  }

  .reveal.is-visible {
    opacity: 1;
    transform: none;
  }
}
```

### Reveal on entry

```js
const revealItems = document.querySelectorAll('.reveal');
const revealObserver = new IntersectionObserver((entries, observer) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    entry.target.classList.add('is-visible');
    observer.unobserve(entry.target);
  }
}, { threshold: 0.25 });

revealItems.forEach((item) => revealObserver.observe(item));
```

如果页面有局部销毁生命周期，在销毁时调用 `revealObserver.disconnect()`。不要改用逐帧 scroll listener。

### Accordion

优先使用原生 `<details>` / `<summary>`。只有设计确实需要受控的互斥状态或自定义 transition 时才写 JavaScript，同时保留键盘与 screen reader 行为。

### Dialog

优先使用 `<dialog>` 的 `showModal()` / `close()`，处理取消、关闭后焦点恢复和 body 滚动。不要用无语义 `<div>` 模拟 modal。

## 6. 高级滚动模式

只有 `MOTION_INTENSITY >= 8` 且动画服务于叙事时使用。

### GSAP 初始化与降级

```js
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const canEnhance = !reduceMotion && window.gsap && window.ScrollTrigger;

if (canEnhance) {
  gsap.registerPlugin(ScrollTrigger);
  const context = gsap.context(() => {
    gsap.utils.toArray('.stack-card').forEach((card, index, cards) => {
      if (index === cards.length - 1) return;
      ScrollTrigger.create({
        trigger: card,
        start: 'top top',
        endTrigger: cards[cards.length - 1],
        end: 'top top',
        pin: true,
        pinSpacing: false,
      });
      gsap.to(card, {
        scale: 0.94,
        opacity: 0.55,
        ease: 'none',
        scrollTrigger: {
          trigger: cards[index + 1],
          start: 'top bottom',
          end: 'top top',
          scrub: true,
        },
      });
    });
  });

  window.addEventListener('pagehide', () => context.revert(), { once: true });
}
```

核心点：pin 从 `start: 'top top'` 开始；未加载 GSAP、reduced motion 或窄屏时，卡片保持普通文档流。不要在同一 section 再叠加另一个动画引擎。
