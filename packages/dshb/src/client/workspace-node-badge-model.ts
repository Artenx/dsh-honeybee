import { nodeTypeOf, type NodeConnection, type NodeRuntime } from '../core/node-model.js'

export type NodeBadgeNodeType = 'local-host' | 'local-docker' | 'remote-ssh' | 'remote-docker'

export interface NodeBadgeNode {
  id: string
  name: string
  type: NodeBadgeNodeType
  connection?: NodeConnection
  runtime?: NodeRuntime
  status?: { reachable?: boolean; lastCheckedAt?: string; error?: string }
  provision?: { state: 'provisioning' | 'ready' | 'failed' | 'stopped'; error?: string; updatedAt?: string }
  sync?: {
    importedVia?: 'peer' | 'offline'
    sourceName?: string
    pendingRemoval: boolean
    credentialsRequired?: boolean
  }
}

export interface NodeBadgeBinding {
  mirrorPath: string
  nodeId: string
  remotePath: string
  workspaceId?: string
}

export interface NodeBadgeWorkspace {
  workspaceId: string
  path: string
}

export type WorkspaceNodeBadgeState =
  | { kind: 'unbound' }
  | { kind: 'bound'; node: NodeBadgeNode; binding: NodeBadgeBinding }
  | { kind: 'missing-node'; nodeId: string; binding: NodeBadgeBinding }
  | { kind: 'conflict'; bindings: NodeBadgeBinding[]; nodes: NodeBadgeNode[] }

export type NodeBadgeTone = 'normal' | 'muted' | 'warning' | 'error'

export function isRemoteNodeType(type: NodeBadgeNodeType): boolean {
  return type === 'remote-ssh' || type === 'remote-docker'
}

export function nodeBadgeType(node: NodeBadgeNode): NodeBadgeNodeType {
  return node.connection && node.runtime ? nodeTypeOf(node.connection, node.runtime) : node.type
}

export function isRemoteNode(node: NodeBadgeNode): boolean {
  return isRemoteNodeType(nodeBadgeType(node))
}

export function normalizeWorkspacePath(path: string): string {
  const slashed = path.replace(/\\/g, '/')
  const collapsed = slashed.replace(/\/+/g, '/')
  const trimmed = collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed
  return /^[A-Za-z]:/.test(trimmed) ? trimmed[0].toLowerCase() + trimmed.slice(1) : trimmed
}

export function nodeTypeLabel(type: NodeBadgeNodeType): string {
  switch (type) {
    case 'local-host':
      return '本地宿主'
    case 'local-docker':
      return '本地 Docker'
    case 'remote-ssh':
      return '远程 SSH'
    case 'remote-docker':
      return '远程 Docker'
  }
}

export function nodeStatusLabel(node: NodeBadgeNode): string {
  if (node.sync?.pendingRemoval) return '待删除'
  if (node.sync?.credentialsRequired) return '凭据不足'
  if (node.provision?.state === 'failed') return '供给失败'
  if (node.provision?.state === 'stopped') return '已停止'
  if (node.provision?.state === 'provisioning') return '供给中'
  if (node.status?.reachable === true) return '在线'
  if (node.status?.reachable === false) return '离线'
  return '未知'
}

export function nodeBadgeTone(node: NodeBadgeNode): NodeBadgeTone {
  if (node.sync?.pendingRemoval || node.sync?.credentialsRequired) return 'warning'
  if (node.provision?.state === 'failed' || node.status?.reachable === false) return 'error'
  if (node.provision?.state === 'stopped') return 'warning'
  if (node.provision?.state === 'provisioning' || node.status?.reachable === undefined) return 'muted'
  return 'normal'
}

export function resolveWorkspaceNodeBadge(
  workspace: NodeBadgeWorkspace,
  bindings: readonly NodeBadgeBinding[],
  nodes: readonly NodeBadgeNode[],
): WorkspaceNodeBadgeState {
  const idMatches = workspace.workspaceId
    ? bindings.filter((binding) => binding.workspaceId === workspace.workspaceId)
    : []
  const pathMatches = workspace.path
    ? bindings.filter((binding) => normalizeWorkspacePath(binding.mirrorPath) === normalizeWorkspacePath(workspace.path))
    : []
  const matches = idMatches.length > 0 ? idMatches : pathMatches

  if (matches.length === 0) return { kind: 'unbound' }
  if (matches.length > 1) {
    return {
      kind: 'conflict',
      bindings: matches.map((binding) => ({ ...binding })),
      nodes: matches.flatMap((binding) => {
        const node = nodes.find((candidate) => candidate.id === binding.nodeId)
        return node ? [node] : []
      }),
    }
  }

  const binding = matches[0]
  const node = nodes.find((candidate) => candidate.id === binding.nodeId)
  return node ? { kind: 'bound', node, binding: { ...binding } } : { kind: 'missing-node', nodeId: binding.nodeId, binding: { ...binding } }
}

export function nodeBadgeDetails(state: WorkspaceNodeBadgeState): string {
  if (state.kind === 'unbound') return ''
  if (state.kind === 'missing-node') {
    return ['节点已失效', `节点 ID：${state.nodeId}`, `远端路径：${state.binding.remotePath}`].join('\n')
  }
  if (state.kind === 'conflict') {
    const lines = ['绑定冲突', `匹配到 ${state.bindings.length} 条绑定`]
    state.bindings.forEach((binding, index) => {
      const node = state.nodes.find((candidate) => candidate.id === binding.nodeId)
      lines.push(`${index + 1}. ${node?.name ?? binding.nodeId} · ${binding.remotePath}`)
    })
    return lines.join('\n')
  }

  const lines = [state.node.name, `${nodeTypeLabel(nodeBadgeType(state.node))} · ${nodeStatusLabel(state.node)}`, `远端路径：${state.binding.remotePath}`]
  if (state.node.sync?.sourceName) lines.push(`来源：${state.node.sync.sourceName}`)
  if (state.node.status?.error) lines.push(`状态说明：${state.node.status.error}`)
  return lines.join('\n')
}
