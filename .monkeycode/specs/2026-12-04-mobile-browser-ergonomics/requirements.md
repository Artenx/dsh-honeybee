# Requirements Document

## Introduction

优化 DSHB 在手机浏览器中的布局与操作体验，覆盖 iPhone Safari、Android Chrome、横竖屏切换、安全区、虚拟键盘和触控滚动。优化保持 DSH 0.2.2 原生抽屉在窄屏下的既有行为，并在中等宽度触屏设备上提供 DSHB 自己的目录抽屉。

## Glossary

- **移动布局**：视口宽度不超过 1023px，且设备具备粗指针能力，或视口宽度不超过 767px 且设备不支持悬停的布局状态。
- **原生抽屉**：DSH 0.2.2 在视口宽度小于 768px 时提供的侧边栏抽屉。
- **DSHB 抽屉**：DSHB 在 768–1023px 触屏区间提供的侧边栏抽屉。
- **安全区**：由 `env(safe-area-inset-*)` 暴露的刘海、圆角与 Home 指示条区域。
- **触控热区**：按钮可点击区域，视觉图标尺寸与热区尺寸可以不同。

## Requirements

### Requirement 1: 抽屉归属与断点

**User Story:** AS 手机用户, I want 目录抽屉在横竖屏下都可打开, so that 我能快速切换工作区与会话。

#### Acceptance Criteria

1. WHEN 视口宽度小于 768px 且 DSH 提供原生抽屉样式, THE SYSTEM SHALL 使用原生抽屉。
2. WHEN 视口宽度位于 768–1023px 且设备满足移动布局条件, THE SYSTEM SHALL 使用 DSHB 抽屉并显示一个目录切换控件。
3. WHEN 横竖屏切换导致视口跨越 768px 或 1023px 边界, THE SYSTEM SHALL 在下一动画帧更新抽屉归属与控件可见性。
4. WHEN 桌面视口宽度不超过 1023px 且设备使用精细指针与悬停, THE SYSTEM SHALL 保留紧凑宽度布局并隐藏抽屉切换控件。
5. WHEN 手机浏览器报告部分 CSS Anchor 能力, THE SYSTEM SHALL 使用 JavaScript 定位全部 portal 菜单。
6. WHEN 菜单先于锚点样式写入或菜单尺寸随后变化, THE SYSTEM SHALL 在属性、尺寸或过渡结束后重新计算停靠位置。

### Requirement 2: 触控滚动与热区

**User Story:** AS 手机用户, I want 代码、表格和统计信息可横向滑动且按钮易点, so that 我能读取长内容并完成操作。

#### Acceptance Criteria

1. WHEN 用户在代码块、终端输出或宽表内横向拖动, THE SYSTEM SHALL 允许横向与纵向平移及双指缩放，并将横向越界滚动限制在容器内。
2. WHEN 系统显示目录切换、首页浮动按钮或设置导航按钮, THE SYSTEM SHALL 提供至少 44px 的触控热区。
3. WHEN 用户点击会话行或主要操作按钮, THE SYSTEM SHALL 保持至少 48px 的纵向触控尺寸。
4. WHEN 用户点击可交互控件, THE SYSTEM SHALL 提供即时的按下反馈。

### Requirement 3: 安全区与键盘

**User Story:** AS 全面屏手机用户, I want 输入框和按钮避开刘海与 Home 指示条, so that 我能完整看到并操作发送按钮。

#### Acceptance Criteria

1. WHILE 页面使用 `viewport-fit=cover`, THE SYSTEM SHALL 根据上、下、左、右安全区为抽屉、头部、设置面板与输入区保留间距。
2. WHEN iOS 虚拟键盘遮挡输入区, THE SYSTEM SHALL 在键盘开启期间上移输入区并在键盘关闭后恢复原位。
3. WHEN Android 浏览器使用 `interactive-widget=resizes-content`, THE SYSTEM SHALL 使用收缩后的布局视口定位输入区。
4. WHEN 视口处于横屏且安全区位于左右两侧, THE SYSTEM SHALL 保持内容与控件位于安全区内。

### Requirement 4: 简洁视觉与可读性

**User Story:** AS 手机用户, I want 页面紧凑清晰且长文本完整可读, so that 我能更快浏览会话与设置。

#### Acceptance Criteria

1. WHEN 视口宽度不超过 600px, THE SYSTEM SHALL 将设置导航呈现为单行横向滚动列表。
2. WHEN 会话正文包含长网址或无空格文本, THE SYSTEM SHALL 在正文宽度内换行并保留代码与终端的横向滚动能力。
3. WHEN 视口宽度不超过 1023px, THE SYSTEM SHALL 使用 12–20px 的动态会话正文边距。
4. WHEN 视口为高度不超过 500px 的横屏, THE SYSTEM SHALL 使用 8px 的对话框外边距并保留安全区。
5. WHEN 视口宽度达到 1024px, THE SYSTEM SHALL 保持现有桌面布局与菜单定位行为。
6. WHEN 模型选择列表显示带徽标或前缀的模型名, THE SYSTEM SHALL 保留前缀可见并从右侧裁剪超长内容。

### Requirement 5: 性能与清理

**User Story:** AS 长时间使用手机浏览器的用户, I want 页面持续流畅, so that 流式输出与切换会话时仍能及时响应。

#### Acceptance Criteria

1. WHEN 流式输出触发 DOM 变更, THE SYSTEM SHALL 使用动画帧合并移动端扫描。
2. WHEN 横竖屏或断点变化, THE SYSTEM SHALL 复用已有媒体查询与事件监听并清理失效资源。
3. WHEN 移动端适配卸载, THE SYSTEM SHALL 移除事件监听、观察器、注入样式与临时浮层。
