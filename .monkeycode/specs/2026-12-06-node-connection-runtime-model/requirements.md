# Requirements Document

## Introduction

将工作节点模型从 `local-host`、`local-docker`、`remote-ssh`、`remote-docker` 四个交叉枚举，重设计为“连接方式 + 运行环境”两轴模型，同时保持旧节点、旧 API 和旧同步 peer 的兼容迁移。

## Glossary

- **连接方式**：节点执行通道，取值为本机或 SSH。
- **运行环境**：节点隔离方式，取值为宿主机或 Docker 容器。
- **旧节点类型**：`local-host`、`local-docker`、`remote-ssh`、`remote-docker` 四个枚举。
- **派生类型**：由连接方式与运行环境计算出的旧节点类型，仅用于兼容展示和旧协议。
- **可同步节点**：连接方式为 SSH 的节点。

## Requirements

### Requirement 1: 两轴节点模型

**User Story:** AS 节点使用者, I want 连接方式和运行环境独立配置, so that 本机/远程与宿主/容器不再互相绑死。

#### Acceptance Criteria

1. THE SYSTEM SHALL 为每个工作节点保存独立的连接方式与运行环境。
2. WHEN 连接方式为本机, THE SYSTEM SHALL 不要求 SSH 主机、账号或凭据。
3. WHEN 连接方式为 SSH, THE SYSTEM SHALL 要求主机、端口、账号与认证信息。
4. WHEN 运行环境为宿主机, THE SYSTEM SHALL 不要求镜像或容器 ID。
5. WHEN 运行环境为 Docker, THE SYSTEM SHALL 保存容器模式、镜像、资源限制与可选容器 ID。
6. WHEN 两轴组合变化, THE SYSTEM SHALL 通过纯函数派生旧节点类型供兼容层使用。

### Requirement 2: 旧数据与协议兼容

**User Story:** AS 已有部署用户, I want 升级后节点和 peer 继续工作, so that 重设计不要求同时升级所有实例。

#### Acceptance Criteria

1. WHEN 读取只有旧 `type/ssh/docker` 的节点档案, THE SYSTEM SHALL 将其归一化为两轴模型。
2. WHEN 客户端提交旧节点创建或更新请求, THE SYSTEM SHALL 接受并转换为两轴模型。
3. WHEN 兼容期返回节点视图, THE SYSTEM SHALL 提供派生旧类型，并保留旧客户端所需字段。
4. WHEN 同步 peer 发送旧节点 manifest, THE SYSTEM SHALL 接受并归一化。
5. WHEN 同步 peer 发送两轴节点 manifest, THE SYSTEM SHALL 保留两轴语义并生成兼容字段。
6. WHEN 写入新节点档案, THE SYSTEM SHALL 以两轴字段为权威来源，避免 `type/ssh/docker` 与新字段双写冲突。

### Requirement 3: 设置界面

**User Story:** AS 节点使用者, I want 用两个明确选择配置节点, so that 容器不再表现为独立节点类型。

#### Acceptance Criteria

1. WHEN 用户新建节点, THE SYSTEM SHALL 提供节点位置与运行环境两个选择。
2. WHEN 用户配置节点位置与运行环境, THE SYSTEM SHALL 分别以“本地/远程”和“宿主机/Docker 容器”两个按钮项选择，并提供明确选中态。
3. WHEN 运行环境为 Docker, THE SYSTEM SHALL 提示宿主机需要提前准备 Docker 环境，并说明应用负责容器的创建、启动与停止。
4. WHEN 用户启用异常退出后自动重启, THE SYSTEM SHALL 保存 `restart=always` 并将其应用于容器创建与更新。
5. WHEN 连接方式为 SSH, THE SYSTEM SHALL 显示 SSH 配置与凭据字段。
6. WHEN 运行环境为 Docker, THE SYSTEM SHALL 显示镜像、CPU、内存与容器状态字段。
7. WHEN 任一轴变化, THE SYSTEM SHALL 仅显示该组合适用的字段。

### Requirement 4: 执行与容器生命周期

**User Story:** AS 节点使用者, I want 执行世界只依赖两轴组合, so that 路由与容器清理逻辑不再重复判断四类型。

#### Acceptance Criteria

1. WHEN 运行环境为宿主机, THE SYSTEM SHALL 使用对应连接方式的宿主执行世界。
2. WHEN 运行环境为 Docker, THE SYSTEM SHALL 使用对应连接方式与容器 ID 的 Docker 执行世界。
3. WHEN 删除 Docker 节点, THE SYSTEM SHALL 按容器 ID 与固定名 `dshb-<nodeId>` 清理容器。
4. WHEN 连接方式为本机, THE SYSTEM SHALL 在删除时清理本机 Docker 容器。
5. WHEN 连接方式为 SSH, THE SYSTEM SHALL 在删除时通过 SSH 清理远端 Docker 容器。

### Requirement 5: 同步与工作区

**User Story:** AS 同步用户, I want 同步资格和归属由两轴字段决定, so that 本地容器不会被误同步。

#### Acceptance Criteria

1. WHEN 节点连接方式为 SSH, THE SYSTEM SHALL 将该节点纳入节点同步候选。
2. WHEN 节点连接方式为本机, THE SYSTEM SHALL 排除该节点及其工作区会话。
3. WHEN 节点运行环境为 Docker, THE SYSTEM SHALL 同步 Docker 配置并保留容器 ID 的来源映射语义。
4. WHEN 用户绑定工作区, THE SYSTEM SHALL 按节点两轴组合选择执行世界并在目标环境创建目录。
5. WHEN 节点被工作区绑定, THE SYSTEM SHALL 继续使用现有 pending-removal 保护。
