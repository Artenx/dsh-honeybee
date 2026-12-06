# 侧栏工作区节点标识技术设计

Feature Name: workspace-node-badge
Updated: 2026-12-04

## Description

在 DSH 左侧边栏的原生工作区行内增加紧凑节点徽标，帮助用户区分不同工作节点上的工作区。徽标仅显示云朵图标，颜色与同槽位目录图标一致；悬浮或键盘聚焦时展示节点全名、类型、在线状态和远端路径。

本次仅装饰 DSH 原生工作区行。DSHB 内联远端工作区继续使用现有云图标与同步节点名称；未绑定工作区保持原样。

## Architecture

```mermaid
graph TD
    A["侧栏原生工作区行"] --> B["WorkspaceNodeBadgeInstaller"]
    B --> C["WorkspaceListSnapshot"]
    B --> D["NodesAPI"]
    B --> E["WorkspaceBindingsAPI"]
    B --> F["WorkspaceNodeBadgeModel"]
    F --> G["DOMPadge"]
    G --> H["SharedTooltip"]
```

系统复用现有接口，不新增服务端 API：

- `GET /api/dshb/nodes` 提供节点档案与状态。
- `GET /api/dshb/workspaces` 提供工作区绑定。
- `ctx.workspaces.list` 提供工作区 ID、标题与路径快照。

客户端安装器并行加载节点和绑定数据，使用纯函数解析每个工作区的归属，再通过 DOM 注入徽标。所有扫描由 `MutationObserver` 触发，并经 `requestAnimationFrame` 合帧。

## Components and Interfaces

### 1. `workspace-node-badge-model.ts`

新增纯逻辑模块，导出以下类型与函数：

- `NodeBadgeNode`：节点徽标所需的最小节点视图，包含 `id`、`name`、`type`、`status`、`provision`、`sync`。
- `NodeBadgeBinding`：绑定所需的最小视图，包含 `mirrorPath`、`nodeId`、`remotePath`、`workspaceId`。
- `NodeBadgeWorkspace`：工作区所需的最小视图，包含 `workspaceId`、`path`。
- `WorkspaceNodeBadgeState`：`unbound`、`bound`、`missing-node`、`conflict` 四种状态的联合类型。
- `normalizeWorkspacePath(path: string): string`：统一路径分隔符、重复分隔符与末尾分隔符，供精确匹配使用。
- `resolveWorkspaceNodeBadge(workspace, bindings, nodes): WorkspaceNodeBadgeState`：按 `workspaceId` 优先、路径精确兜底的顺序解析归属。
- `nodeBadgeDetails(state): string`：生成悬浮详情文本。

匹配规则：

1. 收集 `binding.workspaceId === workspace.workspaceId` 的绑定。
2. 若步骤 1 无结果，收集 `normalizeWorkspacePath(binding.mirrorPath) === normalizeWorkspacePath(workspace.path)` 的绑定。
3. 匹配结果为 0 条时返回 `unbound`。
4. 匹配结果大于 1 条时返回 `conflict`。
5. 匹配结果为 1 条且节点存在时返回 `bound`。
6. 匹配结果为 1 条但节点不存在时返回 `missing-node`。

### 2. `workspace-node-badge.ts`

新增 DOM 安装器，入口为 `installWorkspaceNodeBadges(ctx: ClientContext): () => void`。

职责：

- 并行加载 `/api/dshb/nodes` 与 `/api/dshb/workspaces`，使用 `cache: 'no-store'`。
- 订阅 `ctx.workspaces.list` 快照变化。
- 监听 `dshb:nodes-changed`、`dshb:workspace-bindings-changed`、`dshb:sync-peers-changed`。
- 监听窗口焦点恢复，并设置 60 秒兜底刷新。
- 使用 `MutationObserver + requestAnimationFrame` 扫描 `[data-row-key^="workspace:"]`。
- 跳过空 key `workspace:` 与 `[data-dshb-remote-workspaces]` 内部行。
- 将徽标插入到工作区行的 `[class*="projectText"]` 之前，避免破坏上游标题布局。
- 远程 SSH 与远程 Docker 节点：隐藏工作区行前部的 `[class*="folder"]` 槽位，并把云朵徽标插入该槽位；本地宿主与本地 Docker 节点保留目录图标，徽标仍插入标题之前。
- 节点失效、未绑定或本地节点恢复目录图标；清理时移除所有 `data-dshb-workspace-folder-hidden` 标记与内联隐藏样式。
- 使用行级签名保证幂等，签名不变时跳过 DOM 更新。
- 徽标可聚焦，点击时阻止事件冒泡，保留工作区行的展开或折叠状态。
- 共享一个 `role="tooltip"` 元素处理悬浮与焦点详情，并按视口边界钳制位置。
- 返回清理函数，断开观察者、定时器、事件监听并移除徽标与提示元素。

徽标视觉：

- 仅显示 15px 云朵 SVG，使用 DSH 主题变量，无背景、边框或名称文本。
- 普通行使用 `--dsw-alias-label-tertiary`，当前选中工作区使用 `--dsw-alias-state-business-primary`，与同槽位目录图标一致。
- 离线、待删除、凭据不足或供给失败保留警告/错误状态色。
- `:focus-visible` 显示清晰焦点框，悬浮详情保留完整节点信息。

### 3. `ui.tsx`

- 导入并调用 `installWorkspaceNodeBadges(ctx)`。
- 在节点创建、保存、删除、连接测试与 Docker 操作成功后触发 `dshb:nodes-changed`。
- 保持现有 `NodeSection` 与侧栏安装顺序不变。

### 4. `directory-flow.tsx`

- 在远程工作区绑定成功后触发 `dshb:workspace-bindings-changed`。
- 本地工作区不创建绑定，继续沿用上游添加流程。

## Data Models

```ts
type WorkspaceNodeBadgeState =
  | { kind: 'unbound' }
  | { kind: 'bound'; node: NodeBadgeNode; binding: NodeBadgeBinding }
  | { kind: 'missing-node'; nodeId: string; binding: NodeBadgeBinding }
  | { kind: 'conflict'; bindings: NodeBadgeBinding[]; nodes: NodeBadgeNode[] }
```

徽标签名包含状态类型、节点 ID、节点名称、节点类型、在线状态、同步标记、供给状态与绑定远端路径。签名变化时更新徽标，签名不变时保留当前 DOM 与焦点。

## Correctness Properties

1. 每个工作区行最多存在一个 DSHB 节点徽标。
2. `workspaceId` 精确匹配优先于路径匹配。
3. 路径匹配采用规范化后的精确相等，不使用最长前缀语义。
4. 多条匹配绑定显示冲突状态，系统保留全部匹配信息用于详情展示。
5. 绑定节点缺失时显示失效状态，系统继续保留绑定远端路径。
6. 未绑定工作区不显示徽标。
7. 内联远端工作区不受装饰器影响。
8. 节点或绑定接口加载失败时保留上一次成功数据。
9. 徽标详情只使用非秘密字段。
10. 组件清理后不再观察 DOM 或刷新数据。
11. 远程节点工作区只显示一个前部云朵图标，目录图标在同槽位隐藏。
12. 本地节点、未绑定与失效工作区显示原有目录图标。

## Error Handling

- 节点或绑定请求失败：保留已有状态；首次加载失败时不显示徽标。
- 响应格式异常：忽略该次响应，保留已有状态。
- 工作区快照中缺少对应行：跳过该行，等待下一次工作区订阅更新。
- 上游标题容器不可用：跳过该行，保留原生工作区内容。
- 节点缺失：显示“失效”徽标与节点 ID。
- 绑定冲突：显示“冲突”徽标，详情列出匹配数量、节点名称与远端路径。
- 提示元素超出视口：自动翻转到徽标上方或水平钳制。
- 用户按 Escape：隐藏当前提示。

## Test Strategy

### 单元测试

新增 `packages/dshb/test/client/workspace-node-badge.test.ts`，覆盖：

- POSIX、Windows、末尾分隔符与重复分隔符路径规范化。
- `workspaceId` 优先匹配。
- 路径精确兜底匹配。
- 未绑定、绑定成功、节点缺失、多条绑定冲突。
- 在线、离线、待删除、凭据不足与供给失败状态文案。
- 节点详情包含完整名称、类型、状态与远端路径。

### 构建产物测试

在 `packages/dshb/test/packaging.test.ts` 增加断言，确认 `lib/client.js` 包含：

- `data-dshb-workspace-node-badge`
- `/api/dshb/nodes`
- `/api/dshb/workspaces`
- `dshb:workspace-bindings-changed`

### 验证命令

```bash
pnpm --filter @artenx/dshb run build
pnpm --filter @artenx/dshb run typecheck
pnpm test
```

### 手动验证

- 远程 SSH 工作区显示类型图标与节点名前两字。
- 本地 Docker 与远程 Docker 工作区显示对应图标。
- 悬浮和键盘聚焦显示完整详情。
- 未绑定本地工作区保持原样。
- 节点离线、待删除、凭据不足时显示状态色。
- 删除节点后显示失效徽标。
- 重复绑定显示冲突徽标。
- 窄屏下标题与徽标同时可读。
- 内联远端工作区保持现有云图标展示。

## References

- `packages/dshb/src/client/workspace-instruction-menu.tsx:143-267`：现有侧栏 DOM 扩展与 rAF 合帧模式。
- `packages/dshb/src/client/remote-workspaces.tsx:243-276`：侧栏容器定位与观察者模式。
- `packages/dshb/src/core/workspace-bindings.ts:5-15`：工作区绑定模型。
- `packages/dshb/src/core/workspaces.ts:144-146`：工作区绑定查询 API。
- `packages/dshb/src/core/node-registry.ts:37-57`：节点档案与状态模型。
- `node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js:1950-2058`：上游工作区行 DOM 结构。
