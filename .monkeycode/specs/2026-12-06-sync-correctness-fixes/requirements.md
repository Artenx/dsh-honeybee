# Requirements Document

## Introduction

修复工作节点同步审查中确认的方向、调度、节点推送、来源追踪、路径、恢复与并发缺陷，使实现与既有同步需求和设计一致。

## Requirements

### Requirement 1: 方向与调度

**User Story:** AS 同步节点使用者, I want 单向/双向和手动/五分钟定时配置生效, so that 同步行为与配置一致。

#### Acceptance Criteria

1. WHEN 持久化 peer 声明 `direction` 或 `schedule`, THE SYSTEM SHALL 保留并通过校验。
2. WHEN 同步方向为 `pull`, THE SYSTEM SHALL 仅拉取远端节点与会话。
3. WHEN 同步方向为 `bidirectional`, THE SYSTEM SHALL 同时推送本机节点与会话变更。
4. WHEN peer 启用且 `schedule=every-5m`, THE SYSTEM SHALL 每五分钟执行一次同步。
5. WHEN 调度器首次读取 peer 失败, THE SYSTEM SHALL 自动重试而无需等待下一次 peer 变更。

### Requirement 2: 会话来源与路径

**User Story:** AS 会话同步使用者, I want 导入会话持续保留来源 peer 并在自定义数据目录打开, so that 远端会话入口与超大会话恢复稳定。

#### Acceptance Criteria

1. WHEN 会话同步或按需导入成功, THE SYSTEM SHALL 持久化本地会话与来源 peer 的关系。
2. WHEN 查询已完成导入会话的来源, THE SYSTEM SHALL 返回有效 peer 与远端会话 ID。
3. WHEN 超大会话回退路径写入文件, THE SYSTEM SHALL 使用实际 `DSH_HOME` 与 DSH 相同 projectKey 规则。
4. WHEN 内部接口发送超大会话文件, THE SYSTEM SHALL 使用流式响应避免整文件驻留内存。

### Requirement 3: 恢复与一致性

**User Story:** AS 长时间运行同步实例的使用者, I want 恢复过程不受过期清理或旧描述覆盖影响, so that 已提交数据保持单调且可恢复。

#### Acceptance Criteria

1. WHEN 对象收件箱清理遇到 pending journal 引用的对象, THE SYSTEM SHALL 保留该对象。
2. WHEN 较旧 workspace descriptor 随较新会话到达, THE SYSTEM SHALL 保留较新的 workspace revision 与摘要。
3. WHEN 首次应用会话 bundle, THE SYSTEM SHALL 避免无关的全量 manifest 导出及其 tombstone 副作用。
4. WHEN 会话条目因范围或大小被跳过, THE SYSTEM SHALL 只增加 skipped 计数。
5. WHEN 节点删除上次因绑定未移除而 pending, THE SYSTEM SHALL 在相同删除 manifest 再次到达时重试清理。

### Requirement 4: 中止与并发

**User Story:** AS 同步管理者, I want 停止操作和并发配置更新可靠, so that 作业可中止且字段不会丢失。

#### Acceptance Criteria

1. WHEN 同步作业使用 wss relay 数据面, THE SYSTEM SHALL 在手动停止时关闭对应 direct-tcpip 通道。
2. WHEN 同一 peer 并发更新多个字段, THE SYSTEM SHALL 串行化读写并保留所有字段变更。
3. WHEN 同步状态包含非法内容摘要, THE SYSTEM SHALL 拒绝加载该状态。
