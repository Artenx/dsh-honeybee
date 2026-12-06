import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { planNodeTransfers, SyncCoordinator, SyncCoordinatorError } from '../../src/core/sync/coordinator.js'
import { SyncPeerManager } from '../../src/core/sync/peer-manager.js'
import { SyncSessionDeltaPrefixError, SyncSshProbeError, SyncSshTransport } from '../../src/core/sync/ssh-transport.js'
import { SyncNodeService, type SyncNodeEntry, type SyncNodeManifest } from '../../src/core/sync/node-sync.js'
import { SyncStateStore } from '../../src/core/sync/stores.js'
import type { SyncCatalog, SyncPeer, SyncPeerView, SyncSelection } from '../../src/core/sync/model.js'
import { makeSyncSessionBundle, makeSyncSessionManifest, SyncSessionError, syncSessionEntryKey } from '../../src/core/sync/session-sync.js'
import type { SyncSessionBundle, SyncSessionEntry, SyncSessionService } from '../../src/core/sync/session-sync.js'
import { SYNC_CATALOG_CAPABILITY, SYNC_SESSION_BUNDLE_OBJECTS_CAPABILITY, SYNC_SESSION_EVENT_TAIL_CAPABILITY, SYNC_SESSION_MANIFEST_CAPABILITY, SYNC_SESSION_OBJECT_STREAM_CAPABILITY } from '../../src/core/sync/protocol.js'
import { sessionEventDigest, sessionEventListDigest, sessionStateDigest, workspaceDigest } from '../../src/core/sync/session-sync.js'

const localInstanceId = 'i-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const remoteInstanceId = 'i-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const peer: SyncPeerView = {
  id: 'p-0123456789abcdef01234567',
  name: 'Remote',
  host: 'sync.example.com',
  port: 22,
  username: 'sync',
  authKind: 'password',
  direction: 'bidirectional',
  schedule: 'manual',
  mode: 'full',
  syncSessions: false,
  enabled: true,
  hasSecret: { hasPassword: true, hasKey: false, hasPassphrase: false },
}

function nodeEntry(originInstanceId: string, entityId: string, physicalTimeMs: number, digestByte: string, writerInstanceId = originInstanceId): SyncNodeEntry {
  return {
    metadata: {
      kind: 'node',
      originInstanceId,
      originEntityId: entityId,
      localEntityId: entityId,
      revision: { physicalTimeMs, logicalCounter: 0, writerInstanceId },
      contentDigest: `sha256:${digestByte.repeat(64)}`,
    },
    profile: {
      name: entityId,
      type: 'remote-ssh',
      ssh: { host: `${entityId}.example.com`, port: 22, username: 'sync', auth: { kind: 'agent' } },
    },
  }
}

function deletedSessionEntry(originInstanceId: string, originEntityId: string): SyncSessionEntry {
  const metadata: SyncSessionEntry['metadata'] = {
    kind: 'session',
    originInstanceId,
    originEntityId,
    localEntityId: originEntityId,
    revision: { physicalTimeMs: 100, logicalCounter: 0, writerInstanceId: originInstanceId },
    contentDigest: '',
    deleted: true,
  }
  metadata.contentDigest = `sha256:${createHash('sha256').update(JSON.stringify({
    deleted: true,
    kind: 'session',
    originEntityId,
    originInstanceId,
  })).digest('hex')}`
  return { metadata }
}

function fakeCoordinator(
  remoteEntries: SyncNodeEntry[],
  localEntries: SyncNodeEntry[],
  overrides: Record<string, unknown> = {},
  peerValue: SyncPeerView | ((id: string) => SyncPeerView) = peer,
  sessions?: SyncSessionService,
) {
  const progress: Record<string, unknown>[] = []
  let currentProgress: Record<string, unknown> = {
    lastSuccessAt: '2026-01-01T00:00:00.000Z',
    watermark: 'previous-watermark',
  }
  const peers = {
    get: async (id: string) => typeof peerValue === 'function' ? peerValue(id) : peerValue,
    updateProgress: (_id: string, patch: Record<string, unknown>) => {
      currentProgress = { ...currentProgress, ...patch }
      progress.push({ ...currentProgress })
    },
  }
  const nodes = {
    validateManifest: (entries: unknown) => entries as SyncNodeEntry[],
    exportManifest: async (): Promise<SyncNodeManifest> => ({ protocolVersion: 1, instanceId: localInstanceId, records: localEntries }),
    applyManifest: vi.fn(async (entries: SyncNodeEntry[]) => ({
      created: entries.length,
      updated: 0,
      deleted: 0,
      pendingRemoval: 0,
      skipped: 0,
    })),
  }
  const transport = {
    fetchNodeManifest: vi.fn(async () => ({ protocolVersion: 1, instanceId: remoteInstanceId, records: remoteEntries })),
    applyNodeManifest: vi.fn(async (_id: string, entries: SyncNodeEntry[]) => ({
      created: entries.length,
      updated: 0,
      deleted: 0,
      pendingRemoval: 0,
      skipped: 0,
    })),
    ...overrides,
  }
  const state = { instanceId: () => localInstanceId }
  const coordinator = new SyncCoordinator(
    peers as unknown as SyncPeerManager,
    state as unknown as SyncStateStore,
    nodes as unknown as SyncNodeService,
    transport as unknown as SyncSshTransport,
    () => 1000,
    sessions,
  )
  return { coordinator, peers, nodes, transport, progress }
}

describe('node transfer planning', () => {
  it('pull direction only applies remote records', () => {
    const local = nodeEntry(localInstanceId, 'local-node', 10, 'a')
    const remote = nodeEntry(remoteInstanceId, 'remote-node', 10, 'b')
    const plan = planNodeTransfers('pull', [local], [remote])

    expect(plan.toLocal).toEqual([remote])
    expect(plan.toRemote).toEqual([])
    expect(plan.skipped).toBe(0)
  })

  it('bidirectional LWW routes winners and leaves matching revisions unchanged', () => {
    const localWinner = nodeEntry(localInstanceId, 'same', 20, 'a', localInstanceId)
    const remoteLoser = nodeEntry(localInstanceId, 'same', 10, 'b', remoteInstanceId)
    const remoteWinner = nodeEntry(remoteInstanceId, 'other', 30, 'c')
    const localLoser = nodeEntry(remoteInstanceId, 'other', 20, 'd', localInstanceId)
    const matchingLocal = nodeEntry(localInstanceId, 'same-content', 40, 'e')
    const matchingRemote = nodeEntry(localInstanceId, 'same-content', 40, 'e')
    const plan = planNodeTransfers(
      'bidirectional',
      [localWinner, localLoser, matchingLocal],
      [remoteLoser, remoteWinner, matchingRemote],
    )

    expect(plan.toRemote.map((entry) => entry.metadata.originEntityId)).toEqual(['same'])
    expect(plan.toLocal.map((entry) => entry.metadata.originEntityId)).toEqual(['other'])
    expect(plan.skipped).toBe(1)
  })

  it('rejects same HLC revisions that disagree on content', () => {
    const local = nodeEntry(localInstanceId, 'same', 50, 'a')
    const remote = nodeEntry(localInstanceId, 'same', 50, 'b')
    expect(() => planNodeTransfers('bidirectional', [local], [remote])).toThrow('Equal node revisions')
  })
})

describe('sync coordinator', () => {
  it('pushes local node changes to bidirectional peers', async () => {
    const local = nodeEntry(localInstanceId, 'local-node', 10, 'a')
    const test = fakeCoordinator([], [local])

    await test.coordinator.run(peer.id)

    expect(test.transport.applyNodeManifest).toHaveBeenCalledWith(peer.id, [local], localInstanceId)
  })

  it('keeps node transfer pull-only for pull peers', async () => {
    const pullPeer: SyncPeerView = { ...peer, direction: 'pull' }
    const local = nodeEntry(localInstanceId, 'local-node', 10, 'a')
    const remote = nodeEntry(remoteInstanceId, 'remote-node', 10, 'b')
    const test = fakeCoordinator([remote], [local], {}, pullPeer)

    await test.coordinator.run(peer.id)

    expect(test.nodes.applyManifest).toHaveBeenCalledWith([remote], peer.name, 'peer')
    expect(test.transport.applyNodeManifest).not.toHaveBeenCalled()
  })

  it('merges session bundles after node transfer and reports session counts', async () => {
    const sessionPeer = { ...peer, syncSessions: true }
    const sessionEntry = (originInstanceId: string, originEntityId: string): SyncSessionEntry => ({
      metadata: {
        kind: 'session',
        originInstanceId,
        originEntityId,
        localEntityId: originEntityId,
        revision: { physicalTimeMs: 100, logicalCounter: 0, writerInstanceId: originInstanceId },
        contentDigest: `sha256:${'a'.repeat(64)}`,
        stateDigest: `sha256:${'b'.repeat(64)}`,
      },
    })
    const remoteBundle = makeSyncSessionBundle(remoteInstanceId, [], [{ sessionId: 'legacy-session', reason: 'workspace-cwd-mismatch' }])
    const localBundle = makeSyncSessionBundle(localInstanceId, [sessionEntry(localInstanceId, 'local-session')])
    const sessions = {
      exportBundle: vi.fn(async () => localBundle),
      applyBundle: vi.fn(async () => ({ created: 0, updated: 0, archived: 0, deleted: 0, skipped: 1, unmapped: 1 })),
    }
    const test = fakeCoordinator([], [], {
      fetchSessionBundle: vi.fn(async () => remoteBundle),
      applySessionBundle: vi.fn(async () => ({ created: 0, updated: 1, archived: 0, deleted: 0, skipped: 0, unmapped: 0 })),
    }, sessionPeer, sessions as unknown as SyncSessionService)

    const result = await test.coordinator.run(peer.id)

    expect(result).toMatchObject({ importedSessions: 0, exportedSessions: 1, skippedSessions: 1 })
    expect(sessions.applyBundle).toHaveBeenCalledOnce()
    expect(test.transport.applySessionBundle).toHaveBeenCalledOnce()
    expect(test.progress.at(-1)?.lastResult).toMatchObject({ importedSessions: 0, exportedSessions: 1, skippedSessions: 1 })
  })

  it('metadata mode fetches the remote catalog and skips session content transfer', async () => {
    const metadataPeer: SyncPeerView = {
      ...peer,
      mode: 'metadata',
      syncSessions: true,
      selection: {
        mode: 'selected',
        nodes: [{ originInstanceId: remoteInstanceId, originEntityId: 'node-a' }],
        workspaces: [],
        sessions: [],
      },
    }
    const nodeA = nodeEntry(remoteInstanceId, 'node-a', 10, 'a')
    const nodeB = nodeEntry(remoteInstanceId, 'node-b', 10, 'b')
    const catalog: SyncCatalog = {
      protocolVersion: 1,
      instanceId: remoteInstanceId,
      nodes: [{ origin: { originInstanceId: remoteInstanceId, originEntityId: 'node-a' }, name: 'A', type: 'remote-ssh' }],
      workspaces: [],
      sessions: [{ origin: { originInstanceId: remoteInstanceId, originEntityId: 'session-a' }, sessionId: 'session-a', sizeBytes: 32 }],
    }
    const sessions = {
      exportManifest: vi.fn(),
      exportEntries: vi.fn(),
      applyBundle: vi.fn(),
    }
    const test = fakeCoordinator([nodeA, nodeB], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [nodeA, nodeB],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY, SYNC_CATALOG_CAPABILITY],
      })),
      fetchCatalog: vi.fn(async () => catalog),
      fetchSessionManifest: vi.fn(),
      fetchSessionBundle: vi.fn(),
      fetchSessionEntries: vi.fn(),
      applySessionBundle: vi.fn(),
    }, metadataPeer, sessions as unknown as SyncSessionService)

    const result = await test.coordinator.run(peer.id)

    expect(test.transport.fetchCatalog).toHaveBeenCalledOnce()
    expect(test.transport.fetchSessionManifest).not.toHaveBeenCalled()
    expect(test.transport.fetchSessionEntries).not.toHaveBeenCalled()
    expect(test.transport.applySessionBundle).not.toHaveBeenCalled()
    expect(test.transport.fetchCatalog).toHaveBeenCalledWith(peer.id)
    expect(test.nodes.applyManifest).toHaveBeenCalledWith([nodeA, nodeB], metadataPeer.name, 'peer')
    expect(result).toMatchObject({ importedSessions: 0, exportedSessions: 0, skippedSessions: 0 })
    expect(test.progress.at(-1)?.lastResult).toMatchObject({
      catalogNodes: 1,
      catalogWorkspaces: 0,
      catalogSessions: 1,
    })
  })

  it('metadata mode fails with a stable code when the remote lacks the catalog capability', async () => {
    const metadataPeer: SyncPeerView = { ...peer, mode: 'metadata', syncSessions: true }
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY],
      })),
    }, metadataPeer)

    await expect(test.coordinator.run(peer.id)).rejects.toMatchObject({ code: 'metadata-catalog-unavailable' })
  })

  it('metadata mode with syncNodes disabled skips node config exchange but still fetches the catalog', async () => {
    const metadataPeer: SyncPeerView = { ...peer, mode: 'metadata', syncNodes: false, syncSessions: true }
    const nodeA = nodeEntry(remoteInstanceId, 'node-a', 10, 'a')
    const catalog: SyncCatalog = {
      protocolVersion: 1,
      instanceId: remoteInstanceId,
      nodes: [],
      workspaces: [],
      sessions: [],
    }
    const test = fakeCoordinator([nodeA], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [nodeA],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY, SYNC_CATALOG_CAPABILITY],
      })),
      fetchCatalog: vi.fn(async () => catalog),
    }, metadataPeer)

    const result = await test.coordinator.run(peer.id)

    expect(test.transport.fetchCatalog).toHaveBeenCalledOnce()
    expect(test.nodes.applyManifest).not.toHaveBeenCalled()
    expect(test.transport.applyNodeManifest).not.toHaveBeenCalled()
    expect(result).toMatchObject({ imported: 0, exported: 0 })
  })

  it('skips sessions whose content moved past the manifest instead of failing the run', async () => {
    const sessionPeer: SyncPeerView = { ...peer, syncSessions: true, direction: 'pull' as const }
    // 完整活动会话条目（满足 bundle 校验）；manifest 声明的 eventDigest 与实际
    // 返回内容不一致，模拟对端正被活跃使用、内容在 manifest 之后推进。
    const makeFullEntry = (originEntityId: string, digestSeed: string, eventCount: number): SyncSessionEntry => {
      const workspace = {
        originInstanceId: remoteInstanceId,
        originWorkspaceId: 'ws-1',
        nodeOrigin: { originInstanceId: remoteInstanceId, originEntityId: 'node-a' },
        remotePath: '/tmp/work',
        title: 'Work',
      }
      const events = Array.from({ length: eventCount }, (_, i) => ({ seq: i, id: `${digestSeed}-e${i}`, type: 'model/selection', role: 'user', source: { kind: 'user' } })) as never
      return {
        metadata: {
          kind: 'session',
          originInstanceId: remoteInstanceId,
          originEntityId,
          localEntityId: originEntityId,
          revision: { physicalTimeMs: 100, logicalCounter: 0, writerInstanceId: remoteInstanceId },
          contentDigest: sessionEventDigest({ version: 4, id: originEntityId } as never, 0, events as never, workspace as never, undefined, [], undefined),
          stateDigest: sessionStateDigest({ ...workspace, contentDigest: workspaceDigest(workspace), revision: { physicalTimeMs: 100, logicalCounter: 0, writerInstanceId: remoteInstanceId } } as never, 0, false, false),
        },
        sourceLocalSessionId: originEntityId,
        header: { version: 4, id: originEntityId } as never,
        inheritedEventCount: 0,
        events,
        workspace: {
          ...workspace,
          contentDigest: workspaceDigest(workspace),
          revision: { physicalTimeMs: 100, logicalCounter: 0, writerInstanceId: remoteInstanceId },
        } as never,
        workspacePosition: 0,
        archived: false,
        pinned: false,
        objects: [],
      }
    }
    const liveEntry = makeFullEntry('live-session', 'c', 3)
    const settledEntry = makeFullEntry('settled-session', 'f', 0)
    const manifestEntry = {
      metadata: { ...liveEntry.metadata, contentDigest: `sha256:${'e'.repeat(64)}` },
      eventCount: 99,
      eventDigest: `sha256:${'9'.repeat(64)}`,
      inheritedEventCount: 0,
    }
    const settledManifest = {
      metadata: settledEntry.metadata,
      eventCount: 0,
      eventDigest: sessionEventListDigest(settledEntry.events),
      inheritedEventCount: 0,
    }
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, [manifestEntry, settledManifest])
    const sessions = {
      exportManifest: vi.fn(async () => makeSyncSessionManifest(localInstanceId, [])),
      applyBundle: vi.fn(async () => ({ created: 0, updated: 1, archived: 0, deleted: 0, skipped: 0, unmapped: 0 })),
    }
    const fetchSessionEntries = vi.fn(async () => makeSyncSessionBundle(remoteInstanceId, [liveEntry, settledEntry]))
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY, SYNC_SESSION_EVENT_TAIL_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries,
    }, sessionPeer, sessions as unknown as SyncSessionService)

    const result = await test.coordinator.run(peer.id)

    expect(result.importedSessions).toBe(1)
    expect(result.skippedSessions).toBe(1)
    expect(sessions.applyBundle).toHaveBeenCalledOnce()
    const appliedBundle = sessions.applyBundle.mock.calls[0]?.[0]
    expect(appliedBundle.entries.map((entry: SyncSessionEntry) => entry.metadata.originEntityId)).toEqual(['settled-session'])
  })

  it('metadata mode with syncNodes enabled still exchanges node configuration', async () => {
    const metadataPeer: SyncPeerView = { ...peer, mode: 'metadata', syncNodes: true, syncSessions: true }
    const nodeA = nodeEntry(remoteInstanceId, 'node-a', 10, 'a')
    const catalog: SyncCatalog = {
      protocolVersion: 1,
      instanceId: remoteInstanceId,
      nodes: [],
      workspaces: [],
      sessions: [],
    }
    const test = fakeCoordinator([nodeA], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [nodeA],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY, SYNC_CATALOG_CAPABILITY],
      })),
      fetchCatalog: vi.fn(async () => catalog),
    }, metadataPeer)

    const result = await test.coordinator.run(peer.id)

    expect(test.nodes.applyManifest).toHaveBeenCalledOnce()
    expect(result.imported).toBe(1)
  })

  it('uses session manifests and fetches only entries selected for transfer', async () => {
    const sessionPeer = { ...peer, syncSessions: true }
    const remoteEntry = deletedSessionEntry(remoteInstanceId, 'remote-deleted')
    const localEntry = deletedSessionEntry(localInstanceId, 'local-deleted')
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, [remoteEntry])
    const localManifest = makeSyncSessionManifest(localInstanceId, [localEntry])
    const remoteBundle = makeSyncSessionBundle(remoteInstanceId, [remoteEntry])
    const localBundle = makeSyncSessionBundle(localInstanceId, [localEntry])
    const sessions = {
      exportManifest: vi.fn(async () => localManifest),
      exportEntries: vi.fn(async () => localBundle),
      applyBundle: vi.fn(async () => ({ created: 1, updated: 0, archived: 0, deleted: 0, skipped: 0, unmapped: 0 })),
    }
    const fetchSessionEntries = vi.fn(async () => remoteBundle)
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries,
      fetchSessionBundle: vi.fn(),
      applySessionBundle: vi.fn(async () => ({ created: 0, updated: 1, archived: 0, deleted: 0, skipped: 0, unmapped: 0 })),
    }, sessionPeer, sessions as unknown as SyncSessionService)

    const result = await test.coordinator.run(peer.id)

    expect(result).toMatchObject({ importedSessions: 1, exportedSessions: 1, skippedSessions: 0 })
    expect(sessions.exportManifest).toHaveBeenCalledOnce()
    expect(sessions.exportEntries).toHaveBeenCalledWith([syncSessionEntryKey(localEntry)], localManifest.digest, [], { sharedObjects: false, deferredObjects: false })
    expect(fetchSessionEntries).toHaveBeenCalledWith(
      peer.id,
      [syncSessionEntryKey(remoteEntry)],
      remoteManifest.digest,
      [],
      false,
    )
    expect(test.transport.fetchSessionBundle).not.toHaveBeenCalled()
  })

  it('filters complete node and session plans by the selected workspace and its dependencies', async () => {
    const workspaceOrigin = { originInstanceId: remoteInstanceId, originEntityId: 'workspace-selected' }
    const selectedNode = nodeEntry(remoteInstanceId, 'node-selected', 10, 'a')
    const otherNode = nodeEntry(remoteInstanceId, 'node-other', 10, 'b')
    const selectedSession = deletedSessionEntry(remoteInstanceId, 'session-selected')
    selectedSession.metadata.workspaceOrigin = workspaceOrigin
    const otherSession = deletedSessionEntry(remoteInstanceId, 'session-other')
    otherSession.metadata.workspaceOrigin = { originInstanceId: remoteInstanceId, originEntityId: 'workspace-other' }
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, [selectedSession, otherSession])
    const localManifest = makeSyncSessionManifest(localInstanceId, [])
    const selectedBundle = makeSyncSessionBundle(remoteInstanceId, [selectedSession])
    const sessionPeer: SyncPeerView = {
      ...peer,
      syncSessions: true,
      selection: {
        mode: 'selected',
        nodes: [],
        workspaces: [{ ...workspaceOrigin, remotePath: '/remote/app' }],
        sessions: [],
      } satisfies SyncSelection,
    }
    const catalog: SyncCatalog = {
      protocolVersion: 1,
      instanceId: remoteInstanceId,
      nodes: [
        { origin: { originInstanceId: remoteInstanceId, originEntityId: 'node-selected' }, name: 'Selected', type: 'remote-ssh' },
        { origin: { originInstanceId: remoteInstanceId, originEntityId: 'node-other' }, name: 'Other', type: 'remote-ssh' },
      ],
      workspaces: [{
        origin: workspaceOrigin,
        nodeOrigin: { originInstanceId: remoteInstanceId, originEntityId: 'node-selected' },
        remotePath: '/remote/app',
        title: 'Selected workspace',
      }],
      sessions: [{
        origin: { originInstanceId: remoteInstanceId, originEntityId: 'session-selected' },
        workspaceOrigin,
        workspaceRemotePath: '/remote/app',
        nodeOrigin: { originInstanceId: remoteInstanceId, originEntityId: 'node-selected' },
        sessionId: 'session-selected',
        sizeBytes: 64,
      }],
    }
    const sessions = {
      exportManifest: vi.fn(async () => localManifest),
      exportEntries: vi.fn(async () => makeSyncSessionBundle(localInstanceId, [])),
      applyBundle: vi.fn(async () => ({ created: 1, updated: 0, archived: 0, deleted: 0, skipped: 0, unmapped: 0 })),
    }
    const applyNodeManifest = vi.fn(async (_id: string, entries: SyncNodeEntry[]) => ({
      created: entries.length, updated: 0, deleted: 0, pendingRemoval: 0, skipped: 0,
    }))
    const fetchSessionEntries = vi.fn(async () => selectedBundle)
    const test = fakeCoordinator([selectedNode, otherNode], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [selectedNode, otherNode],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY, SYNC_CATALOG_CAPABILITY],
      })),
      fetchCatalog: vi.fn(async () => catalog),
      applyNodeManifest,
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries,
    }, sessionPeer, sessions as unknown as SyncSessionService)

    const result = await test.coordinator.run(peer.id)

    expect(test.transport.fetchCatalog).toHaveBeenCalledOnce()
    expect(applyNodeManifest).not.toHaveBeenCalled()
    expect(test.nodes.applyManifest).toHaveBeenCalledWith([selectedNode], sessionPeer.name, 'peer')
    expect(fetchSessionEntries).toHaveBeenCalledWith(
      peer.id,
      [syncSessionEntryKey(selectedSession)],
      remoteManifest.digest,
      [],
      false,
    )
    expect(sessions.applyBundle).toHaveBeenCalledOnce()
    expect(result.imported).toBe(1)
    expect(result.importedSessions).toBe(1)
  })

  it('negotiates the shared-object wire format when both sides declare the capability', async () => {
    const sessionPeer = { ...peer, syncSessions: true }
    const remoteEntry = deletedSessionEntry(remoteInstanceId, 'remote-deleted')
    const localEntry = deletedSessionEntry(localInstanceId, 'local-deleted')
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, [remoteEntry])
    const localManifest = makeSyncSessionManifest(localInstanceId, [localEntry])
    const remoteBundle = makeSyncSessionBundle(remoteInstanceId, [remoteEntry])
    const sessions = {
      exportManifest: vi.fn(async () => localManifest),
      exportEntries: vi.fn(async (_keys: string[], _digest: string, _prefixes: unknown[], options: { sharedObjects?: boolean; deferredObjects?: boolean }) =>
        options.sharedObjects === true
          ? makeSyncSessionBundle(localInstanceId, [localEntry], [], [])
          : makeSyncSessionBundle(localInstanceId, [localEntry]),
      ),
      applyBundle: vi.fn(async () => ({ created: 1, updated: 0, archived: 0, deleted: 0, skipped: 0, unmapped: 0 })),
    }
    const fetchSessionEntries = vi.fn(async () => remoteBundle)
    const applySessionBundle = vi.fn(async (_id: string, bundle: SyncSessionBundle) => {
      expect(bundle.objects).toBeUndefined()
      expect(bundle.entries[0]?.sharedObjectIds).toBeUndefined()
      return { created: 0, updated: 1, archived: 0, deleted: 0, skipped: 0, unmapped: 0 }
    })
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY, SYNC_SESSION_BUNDLE_OBJECTS_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries,
      fetchSessionBundle: vi.fn(),
      applySessionBundle,
    }, sessionPeer, sessions as unknown as SyncSessionService)

    const result = await test.coordinator.run(peer.id)

    expect(result).toMatchObject({ importedSessions: 1, exportedSessions: 1 })
    expect(sessions.exportEntries).toHaveBeenCalledWith(
      [syncSessionEntryKey(localEntry)],
      localManifest.digest,
      [],
      { sharedObjects: true, deferredObjects: false },
    )
    expect(applySessionBundle).toHaveBeenCalledOnce()
  })

  it('re-fetches a full bundle when the local event prefix changed', async () => {
    const sessionPeer = { ...peer, direction: 'pull' as const, syncSessions: true }
    const remoteEntry = deletedSessionEntry(remoteInstanceId, 'remote-deleted')
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, [remoteEntry])
    const localManifest = makeSyncSessionManifest(localInstanceId, [])
    const remoteBundle = makeSyncSessionBundle(remoteInstanceId, [remoteEntry])
    const sessions = {
      exportManifest: vi.fn(async () => localManifest),
      exportEntries: vi.fn(),
      applyBundle: vi.fn()
        .mockRejectedValueOnce(new SyncSessionError('session-delta-prefix', 'prefix changed'))
        .mockResolvedValue({ created: 1, updated: 0, archived: 0, deleted: 0, skipped: 0, unmapped: 0 }),
    }
    const fetchSessionEntries = vi.fn(async () => remoteBundle)
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries,
      fetchSessionBundle: vi.fn(),
      applySessionBundle: vi.fn(),
    }, sessionPeer, sessions as unknown as SyncSessionService)

    await expect(test.coordinator.run(peer.id)).resolves.toMatchObject({ importedSessions: 1 })
    expect(fetchSessionEntries).toHaveBeenCalledTimes(2)
    expect(sessions.applyBundle).toHaveBeenCalledTimes(2)
  })

  it('re-exports a full local bundle when the remote rejects its event prefix', async () => {
    const sessionPeer = { ...peer, direction: 'bidirectional' as const, syncSessions: true }
    const localEntry = deletedSessionEntry(localInstanceId, 'local-deleted')
    const localManifest = makeSyncSessionManifest(localInstanceId, [localEntry])
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, [])
    const localBundle = makeSyncSessionBundle(localInstanceId, [localEntry])
    const sessions = {
      exportManifest: vi.fn(async () => localManifest),
      exportEntries: vi.fn(async () => localBundle),
      applyBundle: vi.fn(),
    }
    const applySessionBundle = vi.fn()
      .mockRejectedValueOnce(new SyncSessionDeltaPrefixError())
      .mockResolvedValue({ created: 0, updated: 1, archived: 0, deleted: 0, skipped: 0, unmapped: 0 })
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries: vi.fn(),
      fetchSessionBundle: vi.fn(),
      applySessionBundle,
    }, sessionPeer, sessions as unknown as SyncSessionService)

    await expect(test.coordinator.run(peer.id)).resolves.toMatchObject({ exportedSessions: 1 })
    expect(sessions.exportEntries).toHaveBeenCalledTimes(2)
    expect(applySessionBundle).toHaveBeenCalledTimes(2)
  })

  it('keeps the previous watermark when selected session content misses manifest entries', async () => {
    const sessionPeer = { ...peer, direction: 'pull' as const, syncSessions: true }
    const remoteEntry = deletedSessionEntry(remoteInstanceId, 'remote-deleted')
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, [remoteEntry])
    const localManifest = makeSyncSessionManifest(localInstanceId, [])
    const sessions = {
      exportManifest: vi.fn(async () => localManifest),
      exportEntries: vi.fn(),
      applyBundle: vi.fn(async () => ({ created: 0, updated: 0, archived: 0, deleted: 0, skipped: 0, unmapped: 0 })),
    }
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries: vi.fn(async () => makeSyncSessionBundle(remoteInstanceId, [])),
      applySessionBundle: vi.fn(),
    }, sessionPeer, sessions as unknown as SyncSessionService)

    // 语义变更（0.1.47）：manifest 之后变化/缺失的条目按活跃会话跳过，
    // 不再让整次同步失败；该会话经远端 wss 通道实时展示。
    await expect(test.coordinator.run(peer.id)).resolves.toMatchObject({ importedSessions: 0, skippedSessions: 1 })

    expect(sessions.applyBundle).toHaveBeenCalledTimes(1)
    expect(test.progress.at(-1)).toMatchObject({ lastRunStatus: 'succeeded' })
    expect(test.progress.at(-1)?.lastResult).toMatchObject({ staleSkippedSessions: 1 })
  })

  it('imports the rest of the chunk when the remote deterministically skips one entry', async () => {
    const sessionPeer: SyncPeerView = { ...peer, syncSessions: true }
    // 场景：manifest 里有两个会话，entries 只返回了一个，另一个在对端导出
    // 时体积超限（session-payload-too-large）——确定性的跳过，不是并发变化。
    // 修复前：整个批被当作 stale 丢弃，同批其余会话每次同步都被饿死。
    const makeFullEntry = (originInstanceId: string, originEntityId: string, digestSeed: string, eventCount: number): SyncSessionEntry => {
      const workspace = {
        originInstanceId: remoteInstanceId,
        originWorkspaceId: 'ws-1',
        nodeOrigin: { originInstanceId: remoteInstanceId, originEntityId: 'node-a' },
        remotePath: '/tmp/work',
        title: 'Work',
      }
      const events = Array.from({ length: eventCount }, (_, i) => ({ seq: i, id: `${digestSeed}-e${i}`, type: 'model/selection', role: 'user', source: { kind: 'user' } })) as never
      return {
        metadata: {
          kind: 'session',
          originInstanceId,
          originEntityId,
          localEntityId: originEntityId,
          revision: { physicalTimeMs: 100, logicalCounter: 0, writerInstanceId: remoteInstanceId },
          contentDigest: sessionEventDigest({ version: 4, id: originEntityId } as never, 0, events as never, workspace as never, undefined, [], undefined),
          stateDigest: sessionStateDigest({ ...workspace, contentDigest: workspaceDigest(workspace), revision: { physicalTimeMs: 100, logicalCounter: 0, writerInstanceId: remoteInstanceId } } as never, 0, false, false),
        },
        sourceLocalSessionId: originEntityId,
        header: { version: 4, id: originEntityId } as never,
        inheritedEventCount: 0,
        events,
        workspace: {
          ...workspace,
          contentDigest: workspaceDigest(workspace),
          revision: { physicalTimeMs: 100, logicalCounter: 0, writerInstanceId: remoteInstanceId },
        } as never,
        workspacePosition: 0,
        archived: false,
        pinned: false,
        objects: [],
      }
    }
    const importable = makeFullEntry(remoteInstanceId, 'session-importable', 'c', 3)
    const skippedEntry = makeFullEntry(remoteInstanceId, 'session-too-large', 'f', 0)
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, [
      { metadata: importable.metadata },
      { metadata: skippedEntry.metadata },
    ])
    const sessions = {
      exportManifest: vi.fn(async () => makeSyncSessionManifest(localInstanceId, [])),
      applyBundle: vi.fn(async () => ({ created: 1, updated: 0, archived: 0, deleted: 0, skipped: 1, unmapped: 1 })),
    }
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries: vi.fn(async () => makeSyncSessionBundle(
        remoteInstanceId,
        [importable],
        [{ sessionId: 'session-too-large', reason: 'session-payload-too-large' }],
      )),
    }, sessionPeer, sessions as unknown as SyncSessionService)

    const result = await test.coordinator.run(peer.id)

    expect(result.importedSessions).toBe(1)
    expect(result.skippedSessions).toBe(1)
    expect(sessions.applyBundle).toHaveBeenCalledTimes(1)
    const applied = sessions.applyBundle.mock.calls[0]![0] as ReturnType<typeof makeSyncSessionBundle>
    expect(applied.entries).toHaveLength(1)
    expect(applied.entries[0]?.metadata.localEntityId).toBe('session-importable')
    expect(applied.skipped).toContainEqual({ sessionId: 'session-too-large', reason: 'session-payload-too-large' })
    expect(test.progress.at(-1)?.lastResult).not.toHaveProperty('staleSkippedSessions')
  })

  it('pushes the rest of the chunk when the local export deterministically skips one entry', async () => {
    const sessionPeer: SyncPeerView = { ...peer, syncSessions: true }
    const makeFullEntry = (originInstanceId: string, originEntityId: string, digestSeed: string, eventCount: number): SyncSessionEntry => {
      const workspace = {
        originInstanceId: localInstanceId,
        originWorkspaceId: 'ws-1',
        nodeOrigin: { originInstanceId: localInstanceId, originEntityId: 'node-a' },
        remotePath: '/tmp/work',
        title: 'Work',
      }
      const events = Array.from({ length: eventCount }, (_, i) => ({ seq: i, id: `${digestSeed}-e${i}`, type: 'model/selection', role: 'user', source: { kind: 'user' } })) as never
      return {
        metadata: {
          kind: 'session',
          originInstanceId,
          originEntityId,
          localEntityId: originEntityId,
          revision: { physicalTimeMs: 100, logicalCounter: 0, writerInstanceId: localInstanceId },
          contentDigest: sessionEventDigest({ version: 4, id: originEntityId } as never, 0, events as never, workspace as never, undefined, [], undefined),
          stateDigest: sessionStateDigest({ ...workspace, contentDigest: workspaceDigest(workspace), revision: { physicalTimeMs: 100, logicalCounter: 0, writerInstanceId: localInstanceId } } as never, 0, false, false),
        },
        sourceLocalSessionId: originEntityId,
        header: { version: 4, id: originEntityId } as never,
        inheritedEventCount: 0,
        events,
        workspace: {
          ...workspace,
          contentDigest: workspaceDigest(workspace),
          revision: { physicalTimeMs: 100, logicalCounter: 0, writerInstanceId: localInstanceId },
        } as never,
        workspacePosition: 0,
        archived: false,
        pinned: false,
        objects: [],
      }
    }
    const exportable = makeFullEntry(localInstanceId, 'session-exportable', 'c', 3)
    const skippedEntry = makeFullEntry(localInstanceId, 'session-too-large', 'f', 0)
    const localManifest = makeSyncSessionManifest(localInstanceId, [
      { metadata: exportable.metadata },
      { metadata: skippedEntry.metadata },
    ])
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, [])
    const applySessionBundle = vi.fn(async () => ({ created: 0, updated: 1, archived: 0, deleted: 0, skipped: 1, unmapped: 0 }))
    const sessions = {
      exportManifest: vi.fn(async () => localManifest),
      exportEntries: vi.fn(async () => makeSyncSessionBundle(
        localInstanceId,
        [exportable],
        [{ sessionId: 'session-too-large', reason: 'session-payload-too-large' }],
      )),
      applyBundle: vi.fn(),
    }
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      applySessionBundle,
    }, sessionPeer, sessions as unknown as SyncSessionService)

    const result = await test.coordinator.run(peer.id)

    expect(result.exportedSessions).toBe(1)
    expect(applySessionBundle).toHaveBeenCalledTimes(1)
    const pushed = applySessionBundle.mock.calls[0]![1] as ReturnType<typeof makeSyncSessionBundle>
    expect(pushed.entries).toHaveLength(1)
    expect(pushed.entries[0]?.metadata.localEntityId).toBe('session-exportable')
    expect(pushed.skipped).toContainEqual({ sessionId: 'session-too-large', reason: 'session-payload-too-large' })
  })

  it('retries a local delta prefix mismatch with complete selected entries', async () => {
    const sessionPeer = { ...peer, direction: 'pull' as const, syncSessions: true }
    const remoteEntry = deletedSessionEntry(remoteInstanceId, 'remote-deleted')
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, [remoteEntry])
    const localManifest = makeSyncSessionManifest(localInstanceId, [])
    const remoteBundle = makeSyncSessionBundle(remoteInstanceId, [remoteEntry])
    const sessions = {
      exportManifest: vi.fn(async () => localManifest),
      exportEntries: vi.fn(),
      applyBundle: vi.fn()
        .mockRejectedValueOnce(new SyncSessionError('session-delta-prefix', 'prefix changed'))
        .mockResolvedValue({ created: 1, updated: 0, archived: 0, deleted: 0, skipped: 0, unmapped: 0 }),
    }
    const fetchSessionEntries = vi.fn(async () => remoteBundle)
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries,
      fetchSessionBundle: vi.fn(),
      applySessionBundle: vi.fn(),
    }, sessionPeer, sessions as unknown as SyncSessionService)

    await expect(test.coordinator.run(peer.id)).resolves.toMatchObject({ importedSessions: 1 })

    expect(fetchSessionEntries).toHaveBeenCalledTimes(2)
    expect(sessions.applyBundle).toHaveBeenCalledTimes(2)
  })

  it('retries a remote delta prefix mismatch with complete local entries', async () => {
    const sessionPeer = { ...peer, direction: 'bidirectional' as const, syncSessions: true }
    const localEntry = deletedSessionEntry(localInstanceId, 'local-deleted')
    const localManifest = makeSyncSessionManifest(localInstanceId, [localEntry])
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, [])
    const localBundle = makeSyncSessionBundle(localInstanceId, [localEntry])
    const sessions = {
      exportManifest: vi.fn(async () => localManifest),
      exportEntries: vi.fn(async () => localBundle),
      applyBundle: vi.fn(),
    }
    const applySessionBundle = vi.fn()
      .mockRejectedValueOnce(new SyncSessionDeltaPrefixError())
      .mockResolvedValue({ created: 0, updated: 1, archived: 0, deleted: 0, skipped: 0, unmapped: 0 })
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries: vi.fn(),
      fetchSessionBundle: vi.fn(),
      applySessionBundle,
    }, sessionPeer, sessions as unknown as SyncSessionService)

    await expect(test.coordinator.run(peer.id)).resolves.toMatchObject({ exportedSessions: 1 })

    expect(sessions.exportEntries).toHaveBeenCalledTimes(2)
    expect(applySessionBundle).toHaveBeenCalledTimes(2)
  })

  it('shares one in-flight operation per peer', async () => {
    let finishFetch: ((value: { protocolVersion: 1; instanceId: string; records: SyncNodeEntry[] }) => void) | undefined
    const fetchNodeManifest = vi.fn(() => new Promise<{ protocolVersion: 1; instanceId: string; records: SyncNodeEntry[] }>((resolve) => {
      finishFetch = resolve
    }))
    const local = nodeEntry(localInstanceId, 'local-node', 10, 'a')
    const remote = nodeEntry(remoteInstanceId, 'remote-node', 10, 'b')
    const test = fakeCoordinator([remote], [local], { fetchNodeManifest })
    const first = test.coordinator.run(peer.id)
    const second = test.coordinator.run(peer.id)

    expect(second).toBe(first)
    await vi.waitFor(() => expect(fetchNodeManifest).toHaveBeenCalledTimes(1))
    expect(fetchNodeManifest).toHaveBeenCalledTimes(1)
    finishFetch?.({ protocolVersion: 1, instanceId: remoteInstanceId, records: [remote] })
    await expect(first).resolves.toMatchObject({ imported: 1, exported: 1 })
    expect(test.transport.applyNodeManifest).toHaveBeenCalledWith(peer.id, [local], localInstanceId)
    expect(test.progress.map((entry) => entry.lastRunStatus)).toEqual(['running', 'succeeded'])
  })

  it('allows different peers to run independently', async () => {
    const secondPeer = { ...peer, id: 'p-1123456789abcdef01234567', name: 'Second peer' }
    const releases = new Map<string, (value: SyncNodeManifest) => void>()
    const fetchNodeManifest = vi.fn((id: string) => new Promise<SyncNodeManifest>((resolve) => releases.set(id, resolve)))
    const test = fakeCoordinator([], [], { fetchNodeManifest }, (id) => id === secondPeer.id ? secondPeer : peer)
    const first = test.coordinator.run(peer.id)
    const second = test.coordinator.run(secondPeer.id)

    await vi.waitFor(() => expect(fetchNodeManifest).toHaveBeenCalledTimes(2))
    expect(first).not.toBe(second)
    releases.get(peer.id)?.({ protocolVersion: 1, instanceId: remoteInstanceId, records: [] })
    releases.get(secondPeer.id)?.({ protocolVersion: 1, instanceId: 'i-cccccccccccccccccccccccccccccccc', records: [] })
    await expect(Promise.all([first, second])).resolves.toHaveLength(2)
  })

  it('preserves the previous success watermark after an SSH failure', async () => {
    const fetchNodeManifest = vi.fn(async () => { throw new SyncSshProbeError('network') })
    const test = fakeCoordinator([], [], {
      fetchNodeManifest,
    })

    await expect(test.coordinator.run(peer.id)).rejects.toMatchObject({ code: 'ssh-network' })
    expect(fetchNodeManifest).toHaveBeenCalledTimes(2)
    expect(test.progress.at(-1)).toMatchObject({ lastRunStatus: 'failed', lastErrorCode: 'ssh-network' })
    expect(test.progress.at(-1)?.watermark).toBe('previous-watermark')
    expect(test.progress.at(-1)?.lastSuccessAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('retries a transient SSH failure once before committing the watermark', async () => {
    const fetchNodeManifest = vi.fn()
      .mockRejectedValueOnce(new SyncSshProbeError('timeout'))
      .mockResolvedValue({ protocolVersion: 1, instanceId: remoteInstanceId, records: [] })
    const test = fakeCoordinator([], [], { fetchNodeManifest })

    await expect(test.coordinator.run(peer.id)).resolves.toMatchObject({ imported: 0, exported: 0 })
    expect(fetchNodeManifest).toHaveBeenCalledTimes(2)
    expect(test.progress.at(-1)).toMatchObject({ lastRunStatus: 'succeeded', watermark: expect.stringMatching(/^sha256:/) })
  })

  it('records that session sync is pending and performs no node transfer', async () => {
    const sessionPeer = { ...peer, syncSessions: true }
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(),
    }, sessionPeer)

    await expect(test.coordinator.run(peer.id)).rejects.toBeInstanceOf(SyncCoordinatorError)
    expect(test.transport.fetchNodeManifest).not.toHaveBeenCalled()
    expect(test.progress.at(-1)).toMatchObject({ lastRunStatus: 'failed', lastErrorCode: 'sessions-unavailable' })
  })

  it('requests deferred entries and pulls the object stream when the peer declares the capability', async () => {
    const sessionPeer = { ...peer, syncSessions: true }
    const remoteEntry = deletedSessionEntry(remoteInstanceId, 'remote-stream')
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, [remoteEntry])
    const remoteBundle = makeSyncSessionBundle(remoteInstanceId, [remoteEntry])
    const fetchSessionEntries = vi.fn(async () => remoteBundle)
    const fetchSessionObjects = vi.fn(async function* () {})
    const ingestObjectStream = vi.fn(async () => 0)
    const sessions = {
      exportManifest: vi.fn(async () => makeSyncSessionManifest(localInstanceId, [])),
      exportEntries: vi.fn(),
      applyBundle: vi.fn(async () => ({ created: 1, updated: 0, archived: 0, deleted: 0, skipped: 0, unmapped: 0 })),
      ingestObjectStream,
    }
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY, SYNC_SESSION_OBJECT_STREAM_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries,
      fetchSessionObjects,
      applySessionBundle: vi.fn(),
    }, sessionPeer, sessions as unknown as SyncSessionService)

    await test.coordinator.run(peer.id)

    expect(fetchSessionEntries).toHaveBeenCalledWith(
      peer.id,
      [syncSessionEntryKey(remoteEntry)],
      remoteManifest.digest,
      [],
      true,
    )
  })

  it('pushes deferred object streams before applying bundles on the remote', async () => {
    const sessionPeer = { ...peer, syncSessions: true }
    const localEntry = deletedSessionEntry(localInstanceId, 'local-stream')
    const localManifest = makeSyncSessionManifest(localInstanceId, [localEntry])
    const deferredObject = {
      id: 'spill:local-stream',
      kind: 'spill',
      reference: {
        owner: { sessionId: 'session-local-stream' },
        source: { toolName: 'bash', callId: 'call-1', label: 'result' },
        suggestedName: 'out.txt',
        ref: { locator: '/spill/out.txt', bytes: 4, retrievalHint: 'hint' },
      },
      bytes: 4,
      digest: `sha256:${'f'.repeat(64)}`,
      data: '',
      deferred: true,
    }
    const exportEntries = vi.fn(async () =>
      makeSyncSessionBundle(localInstanceId, [{ ...localEntry, objects: [deferredObject] } as never], [], [deferredObject as never]))
    const streamObjects = vi.fn(async function* () { yield Buffer.from('test') })
    const pushSessionObjects = vi.fn(async () => undefined)
    const sessions = {
      exportManifest: vi.fn(async () => localManifest),
      exportEntries,
      applyBundle: vi.fn(),
      streamObjects,
    }
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY, SYNC_SESSION_OBJECT_STREAM_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => makeSyncSessionManifest(remoteInstanceId, [])),
      fetchSessionEntries: vi.fn(),
      pushSessionObjects,
      applySessionBundle: vi.fn(async () => ({ created: 0, updated: 1, archived: 0, deleted: 0, skipped: 0, unmapped: 0 })),
    }, sessionPeer, sessions as unknown as SyncSessionService)

    const result = await test.coordinator.run(peer.id)

    expect(pushSessionObjects).toHaveBeenCalledOnce()
    expect(exportEntries).toHaveBeenCalledWith(
      [syncSessionEntryKey(localEntry)],
      localManifest.digest,
      [],
      { sharedObjects: false, deferredObjects: true },
    )
    expect(result).toMatchObject({ exportedSessions: 1 })
  })

  it('stops a running sync at the next safe boundary and preserves the watermark', async () => {
    const sessionPeer = { ...peer, syncSessions: true }
    const remoteEntries = Array.from({ length: 12 }, (_, index) => deletedSessionEntry(remoteInstanceId, `remote-stop-${index}`))
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, remoteEntries)
    const entryByKey = new Map(remoteEntries.map((entry) => [syncSessionEntryKey(entry), entry]))
    let fetchCalls = 0
    let releaseSecondFetch: (value: SyncSessionBundle) => void = () => undefined
    const secondFetchGate = new Promise<SyncSessionBundle>((resolve) => { releaseSecondFetch = resolve })
    const fetchSessionEntries = vi.fn(async (_peerId: string, keys: string[]) => {
      fetchCalls += 1
      if (fetchCalls === 1) {
        // 第一批正常返回；第二批在测试释放门控后才返回，
        // 保证 stop() 落在第一批应用完成之后、第二批应用之前。
        return makeSyncSessionBundle(remoteInstanceId, keys.map((key) => entryByKey.get(key)!))
      }
      return secondFetchGate
    })
    const applyBundle = vi.fn(async () => ({ created: 1, updated: 0, archived: 0, deleted: 0, skipped: 0, unmapped: 0, createdSessionIds: [] }))
    const sessions = {
      exportManifest: vi.fn(async () => makeSyncSessionManifest(localInstanceId, [])),
      exportEntries: vi.fn(),
      applyBundle,
      discardPendingBatches: vi.fn(async () => 1),
    }
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries,
      applySessionBundle: vi.fn(),
    }, sessionPeer, sessions as unknown as SyncSessionService)

    const run = test.coordinator.run(peer.id)
    await vi.waitFor(() => expect(fetchSessionEntries).toHaveBeenCalledTimes(2))
    // 第二批的 fetch 已挂起：此时停止，第二批内容不得落地。
    expect(test.coordinator.stop(peer.id)).toBe(true)
    releaseSecondFetch(makeSyncSessionBundle(remoteInstanceId, []))
    const result = await run

    expect(fetchCalls).toBe(2)
    expect(applyBundle).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ importedSessions: 0 })
    expect(test.progress.at(-1)).toMatchObject({ lastRunStatus: 'stopped', watermark: 'previous-watermark' })
    expect(sessions.discardPendingBatches).toHaveBeenCalledWith(peer.id)
    // 停止后再 run 应是全新作业（inFlight 已清理）
    expect(test.coordinator.stop(peer.id)).toBe(false)
  })

  it('a run failure with an over-long message still leaves a terminal status', async () => {
    // 校验器拒绝超过 256 字符的 lastErrorMessage：失败收尾若不降级，
    // 进度会永久卡在 running（桌面端"同步中"假死的根因）。
    const sessionPeer = { ...peer, syncSessions: true }
    const longDetail = 'x'.repeat(300)
    const sessions = {
      exportManifest: vi.fn(async () => makeSyncSessionManifest(localInstanceId, [])),
      exportEntries: vi.fn(),
      applyBundle: vi.fn(),
      discardPendingBatches: vi.fn(async () => 0),
    }
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => { throw new Error(longDetail) }),
    }, sessionPeer, sessions as unknown as SyncSessionService)

    await expect(test.coordinator.run(peer.id)).rejects.toMatchObject({ code: 'sync-failed' })
    const last = test.progress.at(-1)
    expect(last?.lastRunStatus).toBe('failed')
    expect(String(last?.lastErrorMessage).length).toBeLessThanOrEqual(256)
  })

  it('stop without an active run reports false', async () => {
    const test = fakeCoordinator([], [], {})
    expect(test.coordinator.stop(peer.id)).toBe(false)
  })

  it('splits a large remote session plan into bounded fetch/apply chunks', async () => {
    const sessionPeer = { ...peer, syncSessions: true }
    const remoteEntries = Array.from({ length: 10 }, (_, index) => deletedSessionEntry(remoteInstanceId, `remote-chunk-${index}`))
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, remoteEntries)
    const entryByKey = new Map(remoteEntries.map((entry) => [syncSessionEntryKey(entry), entry]))
    const fetchSessionEntries = vi.fn(async (_peerId: string, keys: string[]) =>
      makeSyncSessionBundle(remoteInstanceId, keys.map((key) => entryByKey.get(key)!)))
    const applyBundle = vi.fn(async () => ({ created: 1, updated: 0, archived: 0, deleted: 0, skipped: 0, unmapped: 0 }))
    const sessions = {
      exportManifest: vi.fn(async () => makeSyncSessionManifest(localInstanceId, [])),
      exportEntries: vi.fn(),
      applyBundle,
    }
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries,
      applySessionBundle: vi.fn(),
    }, sessionPeer, sessions as unknown as SyncSessionService)

    const result = await test.coordinator.run(peer.id)

    expect(fetchSessionEntries).toHaveBeenCalledTimes(2)
    expect((fetchSessionEntries.mock.calls[0] as unknown[])[1]).toHaveLength(8)
    expect((fetchSessionEntries.mock.calls[1] as unknown[])[1]).toHaveLength(2)
    const allKeys = fetchSessionEntries.mock.calls.flatMap((call) => (call as unknown[])[1] as string[])
    expect(new Set(allKeys).size).toBe(10)
    expect(applyBundle).toHaveBeenCalledTimes(2)
    expect(result).toMatchObject({ importedSessions: 2 })
  })

  it('shrinks export chunks adaptively when entries carry large payloads', async () => {
    const sessionPeer = { ...peer, syncSessions: true }
    const bigText = 'x'.repeat(3 * 1024 * 1024)
    const localEntry = (id: string) => ({
      metadata: {
        kind: 'session' as const,
        originInstanceId: localInstanceId,
        originEntityId: id,
        localEntityId: id,
        revision: { physicalTimeMs: 100, logicalCounter: 0, writerInstanceId: localInstanceId },
        contentDigest: `sha256:${'c'.repeat(64)}`,
        stateDigest: `sha256:${'d'.repeat(64)}`,
      },
    })
    const localEntries = Array.from({ length: 20 }, (_, index) => localEntry(`local-big-${index}`))
    const localManifest = makeSyncSessionManifest(localInstanceId, localEntries)
    const entryByKey = new Map(localEntries.map((entry) => [syncSessionEntryKey(entry), entry]))
    const exportEntries = vi.fn(async (...args: unknown[]) => {
      const keys = args[0] as string[]
      const entries = keys.map((key) => ({
        ...entryByKey.get(key)!,
        header: { id: 's', version: 1 },
        inheritedEventCount: 0,
        events: [{ seq: 0, type: 'text', text: bigText }],
        workspace: { originInstanceId: localInstanceId, originWorkspaceId: 'w', nodeOrigin: { originInstanceId: localInstanceId, originEntityId: 'n' }, remotePath: '/r' },
        workspacePosition: 0,
        archived: false,
        pinned: false,
        objects: [],
        sourceLocalSessionId: 's',
      }))
      return makeSyncSessionBundle(localInstanceId, entries as never)
    })
    const applySessionBundle = vi.fn(async () => ({ created: 0, updated: 1, archived: 0, deleted: 0, skipped: 0, unmapped: 0 }))
    const sessions = {
      exportManifest: vi.fn(async () => localManifest),
      exportEntries,
      applyBundle: vi.fn(),
    }
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => makeSyncSessionManifest(remoteInstanceId, [])),
      fetchSessionEntries: vi.fn(),
      applySessionBundle,
    }, sessionPeer, sessions as unknown as SyncSessionService)

    const result = await test.coordinator.run(peer.id)

    const keyCounts = exportEntries.mock.calls.map((call) => (call as unknown[])[0] as string[]).map((keys) => keys.length)
    expect(keyCounts[0]).toBe(8)
    expect(keyCounts.slice(1).every((count) => count >= 1 && count <= 4)).toBe(true)
    expect(keyCounts.reduce((sum, count) => sum + count, 0)).toBe(20)
    expect(applySessionBundle).toHaveBeenCalledTimes(keyCounts.length)
    expect(result).toMatchObject({ exportedSessions: keyCounts.length })
  })

  it('retries only the failing chunk when the local delta prefix changed', async () => {
    const sessionPeer = { ...peer, syncSessions: true }
    const remoteEntries = Array.from({ length: 10 }, (_, index) => deletedSessionEntry(remoteInstanceId, `remote-fallback-${index}`))
    const remoteManifest = makeSyncSessionManifest(remoteInstanceId, remoteEntries)
    const entryByKey = new Map(remoteEntries.map((entry) => [syncSessionEntryKey(entry), entry]))
    const fetchSessionEntries = vi.fn(async (_peerId: string, keys: string[]) =>
      makeSyncSessionBundle(remoteInstanceId, keys.map((key) => entryByKey.get(key)!)))
    const applyBundle = vi.fn()
      .mockRejectedValueOnce(new SyncSessionError('session-delta-prefix', 'prefix mismatch'))
      .mockResolvedValue({ created: 1, updated: 0, archived: 0, deleted: 0, skipped: 0, unmapped: 0 })
    const sessions = {
      exportManifest: vi.fn(async () => makeSyncSessionManifest(localInstanceId, [])),
      exportEntries: vi.fn(),
      applyBundle,
    }
    const test = fakeCoordinator([], [], {
      fetchNodeManifest: vi.fn(async () => ({
        protocolVersion: 1,
        instanceId: remoteInstanceId,
        records: [],
        capabilities: [SYNC_SESSION_MANIFEST_CAPABILITY],
      })),
      fetchSessionManifest: vi.fn(async () => remoteManifest),
      fetchSessionEntries,
      applySessionBundle: vi.fn(),
    }, sessionPeer, sessions as unknown as SyncSessionService)

    const result = await test.coordinator.run(peer.id)

    expect(fetchSessionEntries).toHaveBeenCalledTimes(3)
    expect((fetchSessionEntries.mock.calls[0] as unknown[])[1]).toHaveLength(8)
    expect((fetchSessionEntries.mock.calls[1] as unknown[])[1]).toHaveLength(8)
    expect((fetchSessionEntries.mock.calls[2] as unknown[])[1]).toHaveLength(2)
    expect(applyBundle).toHaveBeenCalledTimes(3)
    expect(result).toMatchObject({ importedSessions: 2 })
  })
})
