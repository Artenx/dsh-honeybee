import { describe, expect, it } from 'vitest'
import {
  isRemoteNode,
  isRemoteNodeType,
  nodeBadgeDetails,
  nodeBadgeTone,
  nodeBadgeType,
  nodeStatusLabel,
  nodeTypeLabel,
  normalizeWorkspacePath,
  resolveWorkspaceNodeBadge,
  type NodeBadgeBinding,
  type NodeBadgeNode,
} from '../../src/client/workspace-node-badge-model.js'

const node = (overrides: Partial<NodeBadgeNode> = {}): NodeBadgeNode => ({
  id: 'node-1',
  name: '生产节点',
  type: 'remote-ssh',
  ...overrides,
})

const binding = (overrides: Partial<NodeBadgeBinding> = {}): NodeBadgeBinding => ({
  mirrorPath: '/home/mt/.dsh/dshb/mirrors/node-1/app',
  nodeId: 'node-1',
  remotePath: '/srv/app',
  workspaceId: 'workspace-1',
  ...overrides,
})

describe('workspace node badge model', () => {
  it('replaces the workspace folder icon only for remote node types', () => {
    expect(isRemoteNodeType('remote-ssh')).toBe(true)
    expect(isRemoteNodeType('remote-docker')).toBe(true)
    expect(isRemoteNodeType('local-host')).toBe(false)
    expect(isRemoteNodeType('local-docker')).toBe(false)
  })

  it('derives display type from two-axis fields', () => {
    const twoAxis = node({
      type: 'local-host',
      connection: { kind: 'ssh', host: '10.0.0.8', port: 22, username: 'root', auth: { kind: 'agent' } },
      runtime: { kind: 'docker', mode: 'existing', containerId: 'abc' },
    })
    expect(nodeBadgeType(twoAxis)).toBe('remote-docker')
    expect(isRemoteNode(twoAxis)).toBe(true)
  })

  it('normalizes POSIX and Windows paths for exact matching', () => {
    expect(normalizeWorkspacePath('/work//app/')).toBe('/work/app')
    expect(normalizeWorkspacePath('C:\\Work\\App\\')).toBe('c:/Work/App')
    expect(normalizeWorkspacePath('/')).toBe('/')
  })

  it('prefers workspaceId matching over path matching', () => {
    const state = resolveWorkspaceNodeBadge(
      { workspaceId: 'workspace-1', path: '/work/app' },
      [
        binding({ workspaceId: 'workspace-1', mirrorPath: '/other/path', nodeId: 'node-1' }),
        binding({ workspaceId: undefined, mirrorPath: '/work/app', nodeId: 'node-2' }),
      ],
      [node(), node({ id: 'node-2', name: '备用节点' })],
    )

    expect(state).toMatchObject({ kind: 'bound', node: { id: 'node-1' } })
  })

  it('falls back to exact normalized mirror path matching', () => {
    const state = resolveWorkspaceNodeBadge(
      { workspaceId: 'workspace-2', path: '/work/app/' },
      [binding({ workspaceId: undefined, mirrorPath: '/work//app' })],
      [node()],
    )

    expect(state).toMatchObject({ kind: 'bound', binding: { remotePath: '/srv/app' } })
  })

  it('does not inherit a parent mirror binding through prefix matching', () => {
    const state = resolveWorkspaceNodeBadge(
      { workspaceId: 'workspace-2', path: '/work/app/subdir' },
      [binding({ workspaceId: undefined, mirrorPath: '/work/app' })],
      [node()],
    )

    expect(state).toEqual({ kind: 'unbound' })
  })

  it('returns unbound when no binding matches', () => {
    expect(resolveWorkspaceNodeBadge({ workspaceId: 'workspace-2', path: '/work/other' }, [binding()], [node()])).toEqual({ kind: 'unbound' })
  })

  it('reports a missing node without discarding the binding path', () => {
    const state = resolveWorkspaceNodeBadge(
      { workspaceId: 'workspace-1', path: '/work/app' },
      [binding()],
      [],
    )

    expect(state).toEqual({
      kind: 'missing-node',
      nodeId: 'node-1',
      binding: binding(),
    })
    expect(nodeBadgeDetails(state)).toContain('节点已失效')
    expect(nodeBadgeDetails(state)).toContain('/srv/app')
  })

  it('reports ambiguous bindings as a conflict', () => {
    const state = resolveWorkspaceNodeBadge(
      { workspaceId: 'workspace-1', path: '/work/app' },
      [binding(), binding({ nodeId: 'node-2', remotePath: '/srv/other' })],
      [node(), node({ id: 'node-2', name: '备用节点' })],
    )

    expect(state.kind).toBe('conflict')
    const details = nodeBadgeDetails(state)
    expect(details).toContain('绑定冲突')
    expect(details).toContain('生产节点')
    expect(details).toContain('备用节点')
    expect(details).toContain('/srv/other')
  })

  it('includes full node identity and remote path in bound details', () => {
    const details = nodeBadgeDetails({
      kind: 'bound',
      node: node({ status: { reachable: false }, sync: { pendingRemoval: false, sourceName: '办公室' } }),
      binding: binding(),
    })

    expect(details).toContain('生产节点')
    expect(details).toContain('远程 SSH')
    expect(details).toContain('离线')
    expect(details).toContain('/srv/app')
    expect(details).toContain('办公室')
  })

  it('labels node types and operational states', () => {
    expect(nodeTypeLabel('local-host')).toBe('本地宿主')
    expect(nodeTypeLabel('local-docker')).toBe('本地 Docker')
    expect(nodeTypeLabel('remote-ssh')).toBe('远程 SSH')
    expect(nodeTypeLabel('remote-docker')).toBe('远程 Docker')
    expect(nodeStatusLabel(node({ status: { reachable: true } }))).toBe('在线')
    expect(nodeStatusLabel(node({ status: { reachable: false } }))).toBe('离线')
    expect(nodeStatusLabel(node())).toBe('未知')
    expect(nodeStatusLabel(node({ sync: { pendingRemoval: true } }))).toBe('待删除')
    expect(nodeStatusLabel(node({ sync: { pendingRemoval: false, credentialsRequired: true } }))).toBe('凭据不足')
    expect(nodeStatusLabel(node({ provision: { state: 'provisioning' } }))).toBe('供给中')
    expect(nodeStatusLabel(node({ provision: { state: 'failed' } }))).toBe('供给失败')
    expect(nodeStatusLabel(node({ provision: { state: 'stopped' } }))).toBe('已停止')
  })

  it('maps node state to badge tone', () => {
    expect(nodeBadgeTone(node({ status: { reachable: true } }))).toBe('normal')
    expect(nodeBadgeTone(node())).toBe('muted')
    expect(nodeBadgeTone(node({ status: { reachable: false } }))).toBe('error')
    expect(nodeBadgeTone(node({ sync: { pendingRemoval: true } }))).toBe('warning')
    expect(nodeBadgeTone(node({ provision: { state: 'failed' } }))).toBe('error')
    expect(nodeBadgeTone(node({ provision: { state: 'stopped' } }))).toBe('warning')
  })
})
