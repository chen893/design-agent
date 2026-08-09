# Canvas Frame 浏览器验证问题记录

> 验证日期：2026-08-05
>
> 范围：包含 9 个移动端 Frame 的多页 fixture，桌面与移动 viewport 串行验证
>
> 原则：记录可复现的平台问题、根因、修复层级和剩余风险；不固化临时 session ID、页面 ID 或特定业务文案。

## 1. 结论

本轮确认并修复五个通用平台问题：移动端访问污染桌面 Canvas 宽度、响应式切换丢失当前可见表面、右键菜单键盘事件泄漏、菜单坐标系错误，以及 Frame memo 因不稳定回调失效。9 页实时预览、桌面专注模式、移动画布、批量复制/编组/归档、拖拽持久化和 Undo/Redo 已通过真实浏览器串行验证。

仍未完成的产品能力是 PrototypeEdge 演示、自动对齐/整理、Section 折叠、独立归档箱，以及大规模 iframe 的截图缩略图/视口虚拟化。这些是明确的领域增强，不应通过 session、页面或错误文本特例补丁实现。

## 2. 已确认并修复

| 问题 | 根因 | 通用修复 | 浏览器证据 |
| --- | --- | --- | --- |
| 移动端访问后桌面 Canvas 变为约 320px | 同一 resize effect 把移动抽屉宽度写入桌面偏好 | 桌面偏好与移动抽屉分离；移动 viewport 不钳制、不持久化桌面宽度；升级存储 key 丢弃已污染值 | 500px viewport 往返 1440px 后，桌面恢复约 605px，移动期间不写桌面偏好 |
| 移动端打开 Canvas 后放大到桌面，当前表面突然消失 | 移动抽屉与桌面 panel 是独立状态，断点 effect 只处理 desktop→mobile | 只在真实断点转换时迁移当前可见 Canvas/Sidebar，再清理移动抽屉状态 | mobile 冷启动打开 Canvas 后切到 1440px，桌面 Canvas 保持展开且恢复桌面宽度 |
| 右键菜单按 ArrowDown 会移动 Frame | 菜单导航事件冒泡到 Canvas 快捷键 handler | 菜单消费 ArrowUp/ArrowDown/Home/End，并统一 `preventDefault + stopPropagation` | 焦点从“交互预览”移动到“复制”，菜单保持打开且 Frame 坐标不变 |
| 桌面右键菜单偏出 viewport | Canvas 抽屉的 transform 改变内部 fixed 元素 containing block | 菜单 portal 到 `document.body`，按实际菜单尺寸约束坐标 | 1440px viewport 下菜单右边缘保持 8px gutter；Escape 关闭后焦点返回画布 |
| 拖动一个 Frame 时所有 live iframe 可能重渲染 | memo 子组件收到父 render 中新建的闭包和派生数组 | 缓存选择派生集合，向 Frame card 传稳定回调与显式 frame ID | Web typecheck 与组件测试通过；浏览器拖拽、预览打开和 HMR 后交互正常 |

## 3. 串行场景结果

以下结果来自同一 9 页 fixture 的连续操作，操作后均检查 DOM/焦点/Canvas 投影：

1. 9 个 live iframe 全部加载，桌面默认 Canvas 宽度约 605px，首个 Frame 可辨识。
2. 专注模式隐藏聊天与 Sidebar，Frame 自动 fit 到可用区域；退出后布局恢复。
3. 移动画布首帧可辨识，底部操作栏完整位于 viewport 内，返回桌面不污染桌面宽度。
4. 交互预览可切换 desktop/mobile/tablet，移动设备内容完整居中且只出现一层 Host 设备外壳。
5. 多选两个 Frame 后批量 duplicate 生成两个 child Frame，并显示 lineage `V2`；Undo 恢复原数量。
6. 多 Frame group 后旧空 Section 自动回收；Undo 恢复原 Section 与成员关系。
7. archive 前出现确认对话框；归档后 Frame 离开画布，Undo 恢复。
8. Frame 和 Section 拖拽提交 Server-owned move，刷新后坐标保持，Undo 恢复。
9. 右键菜单支持方向键导航；Escape 关闭并恢复画布焦点。

## 4. 五类工程审查

### 4.1 硬编码风险

- Canvas breakpoint、最小宽度、resize step、布局间距、duplicate offset、缩放边界集中在 layout/runtime constants，不在事件 handler 中散落魔法数字。
- localStorage key 是客户端偏好 schema；升级 key 用于一次性隔离旧缺陷污染数据，不绑定用户、session 或页面。
- 浏览器验证中的 viewport 和可见宽度只是证据，不进入产品分支。

### 4.2 特例/补丁式修复

- 没有按 session ID、frame ID、标题、错误字符串或固定页面数量分支。
- 菜单修复作用于所有 portal menu；尺寸来自实际 DOM，而不是针对某个菜单高度估算。
- 移动/桌面宽度分离以布局模式为边界，不按设备品牌或具体像素型号分支。

### 4.3 回归与边界

- Canvas command 使用对象 `updatedAt` 做 optimistic concurrency；旧 tab 或迟到操作返回冲突。
- Undo/Redo 在应用前比较 expected projection，避免覆盖 Agent 或后续用户操作。
- 归档 generating Frame 被拒绝；duplicate 只接受 done Frame；移动 Section 不允许同时重复传入其成员。
- live iframe 在 Frame 数量继续增长时仍有内存/CPU 风险，当前 9 页已验证但不能外推为无限规模。

### 4.4 改动位置

- viewport 偏好属于 App workspace shell；Canvas 对象交互属于 CanvasBoard；命令语义与历史属于 Server/RuntimeStore。
- duplicate/archive/group 不交给 Agent 或 Bash，避免 token 浪费、路径逃逸和源 snapshot 污染。
- context menu portal 是呈现层修复；Server 不感知 DOM 坐标或菜单状态。

### 4.5 通用性与抽象

- Web 统一提交 `CanvasMutationCommand`，Server 用同一 operation planner 生成 before/after patch。
- Frame/Section 通过统一 object ref/position schema 参与 move、duplicate、archive 和历史。
- 不抽象成通用“规则引擎”：当前命令集合有限且语义差异明确，discriminated union 与纯 planner 更容易穷举测试。

## 5. 剩余验证风险

- 需要性能基准决定何时用截图缩略图替代 live iframe，并验证视口回收不会丢交互预览状态。
- 需要为自动对齐、Section 折叠、归档箱和 PrototypeEdge 分别建立领域合同后再实现，不能塞进现有 move/archive 的隐藏副作用。
- 本轮浏览器验证覆盖 Chrome 的鼠标、键盘和 responsive viewport；真实触屏长按、屏幕阅读器和多标签页并发仍需独立设备/辅助技术验收。
