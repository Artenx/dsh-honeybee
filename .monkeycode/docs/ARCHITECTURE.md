# 系统架构

## 概述

DSH-HoneyBee（DSHB）是运行在 DSH Cordis profile 中的插件，为 DSH Web 应用提供认证、工作节点管理、远程执行路由和工作区绑定能力。节点注册表、工作区镜像路径和会话仍由各 DSHB 实例本地管理。

工作节点同步按独立的跨实例功能实现。当前具备 peer 管理、SSH host-key 显式信任、有界传输协议、节点与可选会话同步、HLC 裁决、分支归档恢复、手动运行及每 peer 五分钟调度。设置页也提供口令加密的 `.dshb-sync` 离线配置迁移。

## 技术栈

- TypeScript、Node.js `>=22.13`、ESM。
- DSH Cordis 插件与 WebServer 路由。
- pnpm workspace、tsdown 构建、Vitest 测试。
- 状态元数据采用 `$DSH_HOME/dshb/` 下的 JSON 文件；节点秘密由上游 DSH credentials 服务管理。

## 项目结构

```text
packages/dshb/src/
├── auth/       # Web 登录、会话和路由保护
├── client/     # 工作节点设置和工作区选择界面
├── core/       # 节点注册表、HTTP 路由、工作区绑定与同步基础
├── exec-ssh/   # SSH 执行世界
├── exec-docker/# Docker 执行世界
├── router/     # 按工作区镜像路径选择执行世界
└── ui/         # DSH client 侧 UI 扩展

packages/dshb/test/ # Vitest 测试
.monkeycode/specs/  # 需求、设计和实施计划
```

## 子系统

### Core

**职责**：节点档案、凭据引用、工作区绑定、健康状态与管理 API。
**位置**：`packages/dshb/src/core/`

### Node Connection + Runtime Model

**职责**：用 `connection`（local/ssh）与 `runtime`（host/docker）两轴描述工作节点，并派生旧四类型供兼容 API/peer 使用。
**位置**：`packages/dshb/src/core/node-model.ts`、`packages/dshb/src/core/node-registry.ts`。
**接入点**：旧 `type/ssh/docker` 档案通过 `normalizeNodeProfile()` 归一化；`nodes.json` 新写入只落 `connection/runtime`，`list/get` 继续返回派生旧字段。节点 API 同时接受旧请求与新两轴请求，响应同时提供两轴与派生旧字段。执行路由、Docker runner/world、删除清理、同步资格和徽标显示均已改为读取两轴；同步 manifest 输出兼容期旧字段，输入同时接受旧字段与两轴字段。

### Auth WebServer Guard

**职责**：旧版 DSH 使用 DSHB 登录门保护 Web 路由与 SPA fallback，并在 loopback/relay 请求时改写为本地访问；检测到上游 `connection.authentication` 时停用插件登录、会话门与认证中和逻辑，仅保留移动端样式、polyfill 和启动兼容补丁。
**位置**：`packages/dshb/src/auth/decorate-webserver.ts`、`packages/dshb/src/auth/index.ts`、`packages/dshb/src/auth/loopback-compat.ts`。
**HMR 约束**：清理装饰器时只在 `webServer` 方法或 fallback 仍是 DSHB 自己的包装器时才恢复原值，避免上游插件热重载已注册的新 SPA fallback 被旧处理器覆盖导致根路由 404。

### Sidebar Workspace Node Badge

**职责**：在左侧边栏的 DSH 原生工作区行内显示所属工作节点的云朵图标；远程 SSH/Docker 工作区用云朵替换目录图标，本地节点保留目录图标。云朵默认与目录图标同色，异常状态使用警告/错误色。悬浮或键盘焦点展示节点全名、类型、在线状态和远端路径。
**位置**：`packages/dshb/src/client/workspace-node-badge.ts`、`packages/dshb/src/client/workspace-node-badge-model.ts`。
**接入点**：客户端入口安装 DOM 装饰器；节点或绑定变更后通过 `dshb:nodes-changed`、`dshb:workspace-bindings-changed` 与 `dshb:sync-peers-changed` 事件刷新。归属解析优先使用 `workspaceId` 精确匹配，未命中时使用规范化后的镜像路径精确匹配。

### Mobile Browser Ergonomics

**职责**：为手机浏览器提供响应式抽屉、安全区、触控滚动、虚拟键盘、触控热区与紧凑布局。视口小于 768px 且上游样式可用时让位给 DSH 原生抽屉，768–1023px 触屏区间使用 DSHB 抽屉。菜单与模型选择列表在移动端使用 JS 兜底定位，并保留模型名前缀/徽标可见。
**位置**：`packages/dshb/src/client/mobile.tsx`、`packages/dshb/src/client/mobile-layout.ts`。
**接入点**：客户端入口调用 `installMobile()`；断点纯函数由 Vitest 覆盖，构建产物由 packaging 测试守护。

### Execution Router

**职责**：根据工作区镜像根将文件、shell、subprocess 和终端操作路由到相应节点。
**位置**：`packages/dshb/src/router/`、`packages/dshb/src/exec-ssh/`、`packages/dshb/src/exec-docker/`
**Docker 容器生命周期**：remote-docker 通过 SSH 在远端宿主机执行 Docker CLI；provision 使用固定名 `dshb-<nodeId>`，同名冲突先清理残留再重试，删除节点同时按 containerId 与固定名兜底清理。

### Sync Foundation

**职责**：peer 管理 API 和设置表单，隔离 SSH 秘密到 DSH credentials，校验 SSH host key，提供 loopback handshake、节点与会话 manifest、工作区映射、冲突归档恢复、HLC 协调、手动/五分钟调度、运行进度、有界传输帧及口令加密离线归档。会话导入通过持久化 peer 索引保留“打开远端会话”来源；pending journal 引用的带外对象免于 TTL 清理。
**位置**：`packages/dshb/src/core/sync/`
**接入点**：`dshb-core` 提供 `syncPeerStore`、`syncStateStore`、`syncNodeService`、`syncSessionService`、`syncOfflineArchiveService`、`syncPeerManager`、`syncCoordinator` 和 `syncScheduler` 服务，并注册 peer、会话归档、内部传输和离线包路由。

## 组件关系

```mermaid
graph TD
    Client["DSH Web Client"] --> Auth["dshb-auth"]
    Auth --> Core["dshb-core"]
    Core --> Nodes["NodeRegistry"]
    Core --> Bindings["WorkspaceBindingsStore"]
    Core --> SyncStores["SyncPeerStore / SyncStateStore"]
    Core --> PeerAPI["Sync peer API"]
    Client --> PeerUI["工作节点同步设置"]
    PeerUI --> PeerAPI
    Client --> Badge["Workspace Node Badge"]
    Badge --> Nodes
    Badge --> Bindings
    Client --> Mobile["Mobile Browser Ergonomics"]
    Core --> Router["Execution Router"]
    Router --> SSH["SSH Execution World"]
    Router --> Docker["Docker Execution World"]
```

## 同步状态布局

- `$DSH_HOME/dshb/instance-id`：惰性生成的稳定实例身份。
- `$DSH_HOME/dshb/sync-peers.json`：peer 连接元数据，不接受密码、私钥或 passphrase 字段。
- `$DSH_HOME/dshb/sync-state.json`：HLC 时钟、peer 水位和来源记录元数据。
- `$DSH_HOME/dshb/sync-session-journal.json`：会话批次恢复索引；bundle 与 prepared session 暂存于 `sync-session-staging/`。
- `$DSH_HOME/dshb/sync-peer-imports.json`：按需导入或完整同步成功后的本地会话→来源 peer 持久化索引。
- `$DSH_HOME/dshb/sync-offline-journal.json`：离线导入节点/会话阶段状态；已认证 ZIP 留在关联 offline staging 目录直至两阶段完成。
- `$DSH_HOME/dshb/sync-offline-staging-*`：离线导入的加密文件和已认证解密 ZIP 暂存目录，操作结束后清理。
- JSON 文件以临时文件写入后原子重命名，文件权限为 `0600`；损坏的身份或状态会显式报错，避免自动重建导致来源身份漂移。

## 离线归档

`.dshb-sync` 使用 ZIP payload 和 AES-256-GCM 加密。固定 scrypt 参数（`N=32768, r=8, p=1`）派生 256 位密钥；随机 salt 与 nonce、格式版本和 KDF 参数组成认证数据，认证 tag 随密文附加。包内 manifest 列出来源实例、记录 origin/revision/tombstone、payload 摘要、会话选项和 DSH session 格式版本。

导入先流式保存密文并解密到受限权限 staging 文件，再验证 GCM tag、ZIP 路径/条目大小/CRC、manifest 摘要、节点和会话引用、目标 revision 冲突及保守磁盘空间预估。所有校验完成后才调用节点与会话同步 apply 服务。离线 journal 分别记录节点和会话阶段，进程中断后可从未完成阶段恢复；启动时清理上次进程遗留的离线 staging 与未登记的会话 staging。密码仅保存在当前导入上传令牌的内存中，令牌五分钟过期且单次使用；包文件不包含 SSH peer 凭据或 DSHB Web 登录凭据。
