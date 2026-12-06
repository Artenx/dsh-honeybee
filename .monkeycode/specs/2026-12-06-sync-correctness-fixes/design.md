# Sync Correctness Fixes Design

Feature Name: sync-correctness-fixes
Updated: 2026-12-06

## Description

修复同步审查确认的 10 类问题，保持既有 origin/HLC、journal、离线归档和 API 结构不变。

## Architecture

```mermaid
flowchart TD
    Peer["SyncPeer direction/schedule"] --> Coordinator["SyncCoordinator"]
    Coordinator --> NodePlan["NodeTransferPlan"]
    NodePlan --> Pull["远端拉取"]
    NodePlan --> Push["本机推送"]
    Scheduler["SyncScheduler"] --> Coordinator
    Session["SyncSessionService"] --> Imports["SyncPeerImportStore"]
    Imports --> Origin["session-origin API"]
    Session --> Journal["SyncSessionJournalStore"]
    Journal --> Inbox["Object inbox protection"]
    Session --> Mapping["Workspace mapping LWW"]
    Transport["SyncSshTransport"] --> Relay["wss direct channels"]
    Stop["Coordinator.stop"] --> Transport
```

## Components and Interfaces

- `model.ts`：保留 direction/schedule/syncNodes，清理重复 interface。
- `coordinator.ts`：节点计划使用 `peer.direction`，保留 selection 过滤和远端 apply。
- `scheduler.ts`：保留 every-5m 定时，列表读取失败使用有界退避重试。
- `sync-peer-form.ts` / `sync-peers.tsx`：恢复方向与时机表单单。
- `SyncSessionService`：成功 apply 写入 `SyncPeerImportStore`；pending journal 对象免于 TTL 清理；workspace mapping 仅按 revision 更新；移除首次 apply 的全量导出；修正 skipped/unmapped 计数。
- `session-paths.ts`：集中 `DSH_HOME` 推导与 DSH projectKey，供 raw-file 与 oversized-session 回退复用。
- `internal-routes.ts`：raw session file 使用 `statSync` + `createReadStream` 流式响应。
- `ssh-transport.ts`：跟踪并停止 relay direct-tcpip 通道。
- `node-sync.ts`：相同 revision 的 pending tombstone 再次到达时重试清理。
- `peer-manager.ts`：串行化 create/update/remove，避免 read-await-write 丢失更新。
- `stores.ts`：校验 `contentDigest` 为 `sha256:<64 hex>`。

## Data Models

不新增持久化格式；复用 `SyncPeerImportStore` 保存会话来源关系，复用 `SyncSessionJournalStore` 的 bundle 计算受保护对象摘要。

## Correctness Properties

- pull 模式不产生 node/session `toRemote` 计划。
- bidirectional 模式可推送本机节点新增、修改和 tombstone。
- 已完成导入会话在 journal 删除后仍能解析来源 peer。
- 自定义 DSH_HOME 与 Windows projectKey 的会话路径与 DSH persistence 一致。
- pending journal 引用的 inbox 对象不被 TTL 删除。
- 旧 workspace descriptor 不回退已提交 mapping revision。
- 并发 peer update 不丢字段。
- 非法 contentDigest 状态加载失败。

## Error Handling

- 调度列表读取失败采用定时重试，停用时清理重试定时器。
- relay 通道停止后请求失败并进入既有错误分类/水位保持路径。
- raw file 不存在或过小时继续尝试下一个 mirror，最终返回 404。
- peer 串行化任务失败不阻塞后续任务。

## Test Strategy

- 扩展 peer/form/scheduler/coordinator 测试，覆盖方向、定时、节点双向推送和 syncNodes  round-trip。
- 扩展 session/journal 测试，覆盖来源持久化、inbox 保护、mapping LWW、首次 apply 无 tombstone 副作用与计数。
- 新增 session-paths 测试，覆盖 POSIX、Windows、自定义 DSH_HOME。
- 扩展 node/peer/store/transport 测试，覆盖 pending 删除重试、并发 update、摘要校验和 relay stop。
- 运行同步测试、全量测试、类型检查与构建。
