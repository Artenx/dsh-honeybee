# Node Connection + Runtime Model Design

Feature Name: node-connection-runtime-model
Updated: 2026-12-06

## Description

把工作节点的“连接方式”和“运行环境”拆成两个正交轴。仓库内部与持久化使用两轴模型；API、客户端视图和同步协议保留旧 `type/ssh/docker` 兼容层，分阶段收敛。

## Architecture

```mermaid
flowchart TD
    UI["设置界面：连接方式 + 运行环境"] --> API["节点 API 兼容层"]
    API --> Normalize["兼容归一化"]
    Normalize --> Node["NodeProfile { connection, runtime }"]
    Node --> Derived["派生旧 type"]
    Derived --> LegacyView["旧客户端/旧 peer 视图"]
    Node --> Router["执行世界解析"]
    Router --> Host["宿主执行世界"]
    Router --> Docker["Docker 执行世界"]
    Node --> Sync["同步资格与 manifest"]
```

## Data Models

```ts
type NodeConnection =
  | { kind: 'local' }
  | {
      kind: 'ssh'
      host: string
      port: number
      username: string
      auth: { kind: 'password' | 'key' | 'agent'; keyPath?: string }
      jump?: NodeJumpHop[]
      hostKeyFingerprint?: string
    }

type NodeRuntime =
  | { kind: 'host' }
  | {
      kind: 'docker'
      mode: 'existing' | 'managed'
    containerId?: string
    image?: string
    resources?: { cpus?: number; memoryMB?: number }
    restart?: 'no' | 'always' | 'unless-stopped' | 'on-failure'
  }

interface NodeProfile {
  id: string
  name: string
  connection: NodeConnection
  runtime: NodeRuntime
  createdAt: string
  updatedAt: string
}
```

兼容函数：

- `nodeTypeOf(node): NodeType`：`local+host`、`local+docker`、`ssh+host`、`ssh+docker` 映射到四个旧类型。
- `isRemoteNode(node)`：`connection.kind === 'ssh'`。
- `isDockerNode(node)`：`runtime.kind === 'docker'`。
- `toNodeCreateInput(legacyInput)` / `toNodeProfile(legacyProfile)`：兼容旧 API、旧档案和旧 manifest。
- `toLegacyNodeFields(node)`：兼容期输出 `type/ssh/docker`。

## Migration

1. 读取 `nodes.json` 时支持旧档案；旧 `type`、`ssh`、`docker` 归一化为两轴。
2. 新档案只持久化 `connection` 与 `runtime`；兼容字段为响应派生值，不落盘。
3. 同步 manifest 同时接受旧字段和两轴字段；输出时按 peer 协议能力选择格式，兼容期默认附带派生旧字段。
4. API 创建/更新同时接受旧 `{type, ssh, docker}` 与新 `{connection, runtime}`。
5. 兼容层至少保留一个发布周期；确认旧前端与旧 peer 不再使用后再删除派生输出。

## Components and Interfaces

- `core/node-registry.ts`：两轴模型、校验、归一化、持久化迁移与派生函数。
- `core/routes.ts`：API 兼容读写、创建/更新/删除与 Docker 生命周期。
- `client/ui.tsx`：节点位置与运行环境两个按钮式选择组，分别提供“本地/远程”和“宿主机/Docker 容器”两个选项；Docker 模式显示环境准备提示与异常退出自动重启开关。
- `exec-docker/host-runner.ts`：runner 只按 `connection.kind` 选择本机或 SSH。
- `exec-docker/index.ts`：Docker world 只按 `runtime.kind + containerId` 创建。
- `router/resolve.ts`：执行世界选择改为 `connection/runtime`。
- `core/sync/node-sync.ts`：同步资格改为 `connection.kind === 'ssh'`；manifest 兼容旧字段。
- `client/workspace-node-badge-model.ts`：显示类型由 `nodeTypeOf()` 派生。

## Correctness Properties

- 任意两轴组合派生出的旧类型与旧四类型语义一致。
- 旧档案升级后再次导出不丢连接配置、容器 ID、资源限制或主机指纹。
- 新档案不因兼容字段缺失而被判为损坏。
- 本机节点永不进入节点同步候选；SSH 宿主机与 SSH Docker 节点均进入候选。
- Docker 生命周期只读取 `runtime.docker`，SSH 凭据只读取 `connection.ssh`。
- API 同时接受旧/新请求，响应兼容期同时提供两轴与派生旧类型。

## Error Handling

- 旧字段与新字段同时出现且语义冲突时拒绝写入，避免静默覆盖。
- 本机连接携带 SSH 字段时拒绝或归一化并记录警告。
- 运行环境为 Docker 但缺少镜像时允许保存，provision 阶段返回明确错误。
- 旧 peer manifest 缺少两轴字段时回退旧解析；无法归一化时按协议错误拒绝。

## Test Strategy

- 模型单测：四组合派生、旧档案归一化、冲突字段拒绝、本机/SSH 与宿主/Docker 校验。
- API 测试：旧请求、新请求、混合请求、响应兼容字段。
- 路由/执行测试：runner 与 world 选择只依赖两轴。
- 同步测试：旧/新 manifest 往返、旧 peer 兼容、本机节点排除。
- 迁移测试：旧 `nodes.json` 启动读取、写回两轴、再次读取稳定。
- 前端表单测试：字段显隐与提交 payload。

## Phased Rollout

1. 内部模型 + 兼容归一化 + 单测。
2. API 双读双写 + 响应派生旧字段。
3. UI 两轴按钮式表单。
4. Router/Docker/Sync 迁移与集成测试。
5. 兼容期结束，移除旧字段输出与旧解析分支。
