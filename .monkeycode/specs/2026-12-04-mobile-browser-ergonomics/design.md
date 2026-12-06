# Mobile Browser Ergonomics Design

Feature Name: mobile-browser-ergonomics
Updated: 2026-12-04

## Description

在现有 `mobile.tsx` 适配基础上修正断点与抽屉归属，补强安全区、触控滚动、热区、横向布局和长文本可读性。方案优先复用 DSH 0.2.2 的原生抽屉，只在 768–1023px 触屏区间使用 DSHB 抽屉。

## Architecture

```mermaid
flowchart TD
    Viewport["视口与指针能力"] --> MobileQuery["移动布局判定"]
    Viewport --> DrawerBreakpoint["768px 原生抽屉断点"]
    DrawerStyles["上游 data-sidebar-drawer 样式"] --> DrawerOwner["抽屉归属"]
    DrawerBreakpoint --> DrawerOwner
    MobileQuery --> DrawerOwner
    DrawerOwner --> Native["原生抽屉"]
    DrawerOwner --> Dshb["DSHB 抽屉"]
    MobileQuery --> TouchCSS["触控、安全区与紧凑布局 CSS"]
    VisualViewport["visualViewport 键盘遮挡"] --> Composer["输入区上移"]
```

移动布局由 `mobile-layout.ts` 中的媒体查询与纯函数统一描述。`mobile.tsx` 在样式可用且视口小于 768px 时让位给原生抽屉；其余移动布局使用 DSHB 抽屉。CSS 使用 `env(safe-area-inset-*)`、`clamp()`、`dvh` 与方向/高度媒体查询完成响应式布局。

## Components and Interfaces

### `mobile-layout.ts`

- `MOBILE_QUERY`：粗指针或窄屏无悬停设备的移动布局查询。
- `UPSTREAM_DRAWER_QUERY`：`(max-width: 767px)`，与 DSH 0.2.2 原生抽屉断点一致。
- `shouldUseUpstreamDrawer(viewportWidth, stylesAvailable)`：仅当上游样式存在且视口小于 768px 时返回 `true`。
- `shouldUseMobileLayout(viewportWidth, hasCoarsePointer, canHover)`：供纯逻辑测试描述断点规则。

### `mobile.tsx`

- `upstreamHandlesDrawer()` 结合上游样式缓存与当前视口断点判断抽屉归属。
- 框架标记、抽屉交互、首页 FAB 与切换按钮监听 `resize` 和断点变化，确保横竖屏切换后控件与布局同步。
- `menu-anchor-fallback.ts` 在移动布局下强制使用 JavaScript 定位全部 portal 菜单，覆盖浏览器仅部分支持 CSS Anchor 的场景；锚点缓存同时校验 `anchor-name` 是否变化。观察器监听 `style`、菜单属性、`ResizeObserver`、过渡与动画结束事件，覆盖锚点晚写入、菜单尺寸变化和抽屉过渡。定位时同时清除 `position-area`、`position-try-fallbacks`、`align-self` 与 `justify-self`，避免旧锚点规则在部分浏览器继续生效。
- 模型选择列表中的徽标/前缀使用 `min-width: max-content`，避免 flex 收缩把模型名前缀压成 0 宽；超出菜单宽度时从右侧裁剪。
- `MOBILE_CSS` 增加以下规则：
  - 根节点允许横向与纵向平移，横向滚动容器使用 `overscroll-behavior-x: contain`。
  - 抽屉、头部、FAB、设置 sheet 与输入区按四边安全区留白。
  - 会话正文使用 12–20px 动态边距，长文本使用 `overflow-wrap: anywhere`。
  - 600px 以下设置导航改为单行横向滚动。
  - 主要控件提供 44px 热区，会话行保持 48px 高度。
  - 横屏低高度对话框使用 8px 外边距。
  - 可交互控件增加按下反馈并禁用移动端点击高亮。

### Existing Components

- `installComposerKeyboardLift()` 继续通过 `visualViewport` 处理 iOS 键盘遮挡。
- `installModelMenuBehavior()` 与 `installContextPanelPosition()` 保持现有焦点和视口钳制逻辑。
- `installMobileTerminalInputFocus()` 保持移动终端输入聚焦能力。

## Data Models

本功能不新增持久化数据或服务端接口，仅增加客户端布局常量与纯函数。

## Correctness Properties

- 视口宽度 767px 且上游样式可用时使用原生抽屉；768px 起使用 DSHB 抽屉。
- 视口宽度 1024px 及以上保持桌面布局。
- 精细指针且支持悬停的桌面窄窗隐藏 DSHB 抽屉控件。
- 横向滚动容器的 `touch-action` 允许 `pan-x`、`pan-y` 与 `pinch-zoom`。
- 安全区只影响间距，不改变控件的可点击语义。
- 所有新增监听器与观察器均提供对应清理函数。

## Error Handling

- 上游样式尚未注入时继续轮询已有 MutationObserver 路径，注入后切换为原生抽屉。
- 浏览器不支持 `visualViewport` 时保留现有布局并依赖 `interactive-widget=resizes-content`。
- `matchMedia` 断点变化与 `resize` 事件重复触发时通过现有动画帧调度合并。

## Test Strategy

- 新增 `mobile-layout.test.ts`，覆盖 390、767、768、844、1023、1024px 与指针能力组合。
- 扩展现有 `packaging.test.ts`，断言构建产物包含新断点、安全区与横向滚动规则。
- 运行 `pnpm --filter @artenx/dshb run typecheck`、`pnpm --filter @artenx/dshb run build` 与 `pnpm test`。
- 启动本地预览，检查页面、客户端构建资源与预览连接状态；真机 Safari/Chrome 手势由用户最终确认。
