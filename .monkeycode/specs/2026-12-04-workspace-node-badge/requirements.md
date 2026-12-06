# Requirements Document：侧栏工作区节点标识

## Introduction

为左侧边栏中的工作区增加紧凑的工作节点归属标识，使用户能够直接区分不同执行节点上的同名工作区。标识在行内保持简洁，并通过悬浮或键盘焦点展示节点详情。

## Glossary

- **工作区行**：左侧边栏中代表一个 DSH 工作区的可折叠列表项。
- **工作节点**：DSHB 节点注册表中的执行环境，类型包括本地宿主、本地 Docker、远程 SSH 与远程 Docker。
- **工作区绑定**：工作区镜像路径到工作节点与远端路径的持久化映射。
- **节点标识**：工作区行内显示的云朵图标，颜色与同槽位目录图标一致；异常状态使用警告或错误色。
- **节点详情**：节点全名、类型、在线状态与绑定远端路径的只读说明。
- **内联远端工作区**：DSHB 在侧栏中直接渲染的同步节点目录项，保持现有云图标与同步节点名称展示。

## Requirements

### Requirement 1：行内节点标识

**User Story:** AS DSHB 用户, I want 在工作区行内看到所属工作节点的简短标识, so that 我可以快速区分不同节点上的工作区。

#### Acceptance Criteria

1. WHEN 左侧边栏渲染一个已绑定工作节点的工作区行，系统 SHALL 在该行标题区域显示一个紧凑的节点标识。
2. WHEN 节点标识显示，系统 SHALL 使用云朵图标表达工作节点归属。
3. WHEN 工作区行处于选中或普通状态，系统 SHALL 让云朵图标使用与目录图标相同的强调色。
4. WHEN 节点处于离线、待删除、凭据不足或供给失败，系统 SHALL 使用对应的警告或错误色。
5. WHEN 工作区绑定到远程 SSH 或远程 Docker 节点，系统 SHALL 用云朵图标替换工作区行前部的目录图标。
6. WHEN 工作区绑定到本地宿主或本地 Docker 节点，系统 SHALL 保留工作区行前部的目录图标。
4. WHILE 工作区行保持可见，系统 SHALL 保持工作区标题与节点标识同时可读。

### Requirement 2：工作区与节点关联

**User Story:** AS DSHB 用户, I want 系统准确识别每个工作区关联的节点, so that 标识对应实际执行环境。

#### Acceptance Criteria

1. WHEN 系统解析工作区归属，系统 SHALL 优先使用 `workspaceId` 精确匹配工作区绑定。
2. IF `workspaceId` 未匹配到绑定，系统 SHALL 使用规范化后的工作区路径与绑定 `mirrorPath` 进行精确匹配。
3. IF 同一工作区匹配到多条有效绑定，系统 SHALL 显示可辨识的绑定冲突标识。
4. IF 绑定记录的 `nodeId` 在节点注册表中不存在，系统 SHALL 显示可辨识的节点失效标识。
5. IF 工作区没有匹配绑定，系统 SHALL 保持该工作区行的既有显示样式。

### Requirement 3：节点详情

**User Story:** AS DSHB 用户, I want 通过悬浮或键盘焦点查看节点完整信息, so that 我可以在不占用侧栏空间的情况下确认归属。

#### Acceptance Criteria

1. WHEN 用户将指针悬停在节点标识上，系统 SHALL 显示节点全名、节点类型、在线状态与绑定远端路径。
2. WHEN 节点标识通过键盘获得焦点，系统 SHALL 显示与指针悬停等价的节点详情。
3. WHEN 绑定处于冲突或节点失效状态，系统 SHALL 在节点详情中显示对应状态说明。
4. WHEN 用户将指针移出节点标识或移开键盘焦点，系统 SHALL 隐藏节点详情。

### Requirement 4：视觉与交互一致性

**User Story:** AS DSHB 用户, I want 节点标识融入现有侧栏样式, so that 侧栏保持清晰并遵循原有交互习惯。

#### Acceptance Criteria

1. WHEN 节点标识渲染，系统 SHALL 使用 DSH 现有主题颜色变量与侧栏行高。
2. WHEN 节点处于离线、待删除或凭据不足状态，系统 SHALL 使用对应的状态颜色或图标。
3. WHEN 用户点击节点标识，系统 SHALL 保留工作区行的展开或折叠状态。
4. WHEN 侧栏切换至窄屏布局，系统 SHALL 保持节点标识与工作区标题互不遮挡。

### Requirement 5：数据刷新与性能

**User Story:** AS DSHB 用户, I want 节点标识随节点和工作区数据及时更新, so that 侧栏信息保持最新。

#### Acceptance Criteria

1. WHEN 节点或工作区绑定数据加载完成，系统 SHALL 更新所有可见工作区行的节点标识。
2. WHEN 侧栏 DOM 因会话流式输出频繁变化，系统 SHALL 通过动画帧合并节点标识扫描。
3. IF 节点或绑定接口暂时加载失败，系统 SHALL 保留上一次成功加载的展示数据。
4. WHEN 节点名称、在线状态或工作区绑定发生变化，系统 SHALL 在下一次数据刷新后更新对应标识。

### Requirement 6：兼容与安全

**User Story:** AS DSHB 维护者, I want 节点标识兼容现有 DSH 版本并避免暴露秘密, so that 功能可以安全发布。

#### Acceptance Criteria

1. WHEN 客户端渲染节点标识，系统 SHALL 仅使用节点档案中的非秘密字段。
2. WHEN 上游工作区行提供 `data-row-key="workspace:<id>"`，系统 SHALL 使用该稳定标识定位目标行。
3. IF 上游行结构发生变化导致目标位置不可用，系统 SHALL 保留工作区原有内容与交互。
4. WHEN 节点标识重复渲染，系统 SHALL 通过幂等标记保证每行最多显示一个 DSHB 节点标识。

## 明确边界

- 本次仅改造 DSH 原生工作区行；内联远端工作区继续使用现有云图标与同步节点名称。
- 没有匹配绑定的工作区保持原有显示，不增加“本地”或“未绑定”徽标。
- 节点徽标仅显示云朵图标；节点名称、类型、状态与远端路径通过悬浮或键盘焦点详情展示。
