import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { SyncStateStore } from '../../src/core/sync/stores.js'
import { WorkspaceInstructionStore } from '../../src/core/workspace-instructions.js'
import {
  ExportObjectCache,
  makeSyncSessionBundle,
  planSessionTransfers,
  sessionEventListDigest,
  SyncSessionError,
  SyncSessionService,
  syncSessionEntryKey,
  validateSyncSessionManifest,
  validateSyncSessionBundle,
  type WorkspaceRegistryLike,
} from '../../src/core/sync/session-sync.js'
import { SyncSessionJournalStore } from '../../src/core/sync/session-journal.js'
import { SyncPeerImportStore } from '../../src/core/sync/peer-imports.js'
import { syncRecordKey, type SyncOrigin } from '../../src/core/sync/model.js'
import type { NodeProfile } from '../../src/core/node-registry.js'
import type { WorkspaceBinding } from '../../src/core/workspace-bindings.js'
import type { SessionInstructionSnapshot } from '../../src/core/workspace-instructions.js'

const homes: string[] = []
const spillMetaKey = '@deepseek-ai/dsh-spill'
const nodeOrigin: SyncOrigin = {
  originInstanceId: 'i-11111111111111111111111111111111',
  originEntityId: 'n-source',
}

function digest(value: Uint8Array | string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

function toolSession(id: string, cwd: string, image: ImageAttachmentRef, spillRef: { locator: string; bytes: number; retrievalHint: string }): Session {
  const sessionId = SessionId(id)
  const header: SessionHeader = {
    id: sessionId,
    version: SESSION_FORMAT_VERSION,
    createdAt: Date.now(),
    cwd,
    isSeeded: false,
  }
  const session = Session.create(sessionId, undefined, header)
  const callId = ToolCallId(`call-${id}`)
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('tool/call', { turn: 1, step: 1, callId, name: 'web_fetch', arguments: '{}' })
  const message = createToolResultMessage({
    callId,
    isError: false,
    content: [
      { type: 'text', text: `(Omitted 4 bytes. Full formatted result stored at: ${spillRef.locator}. ${spillRef.retrievalHint})` },
      { type: 'image', attachment: image },
    ],
  })
  session.append('tool/result', {
    turn: 1,
    step: 1,
    message,
    meta: {
      [spillMetaKey]: {
        version: 1,
        references: [{
          owner: { sessionId },
          source: { toolName: 'web_fetch', callId, label: 'result' },
          suggestedName: 'web_fetch.txt',
          ref: spillRef,
        }],
      },
    },
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return session
}

class MemorySessionPersistence {
  readonly sessions = new Map<string, { header: SessionHeader; inheritedEventCount: number; events: SessionEvent[]; revision: number }>()
  readonly owned = new Set<string>()
  flushCalls = 0
  readEventPages = 0
  failAppendOnce = false

  add(session: Session): void {
    this.sessions.set(String(session.id), {
      header: session.header,
      inheritedEventCount: Number(session.inheritedEventCount),
      events: [...session.snapshotEvents()],
      revision: 1,
    })
  }

  async flush(): Promise<void> { this.flushCalls += 1 }

  async list() {
    return [...this.sessions.values()].map((value) => this.snapshot(value))
  }

  async stat(id: SessionId) {
    const value = this.sessions.get(String(id))
    return value ? this.snapshot(value) : undefined
  }

  async create(header: SessionHeader, options?: { inheritedEventCount?: number }) {
    if (this.sessions.has(String(header.id))) throw new Error('session already exists')
    this.sessions.set(String(header.id), {
      header,
      inheritedEventCount: options?.inheritedEventCount ?? 0,
      events: [],
      revision: 0,
    })
    return this.open(header.id, 'write')
  }

  async open(id: SessionId, access: 'read' | 'write') {
    const persistence = this
    const key = String(id)
    const value = this.sessions.get(key)
    if (!value) throw new Error('session not found')
    if (access === 'write' && this.owned.has(key)) throw new Error('session already owned')
    if (access === 'write') this.owned.add(key)
    let closed = false
    return {
      id,
      header: value.header,
      inheritedEventCount: value.inheritedEventCount,
      async read(offset = 0, length = Number.MAX_SAFE_INTEGER) {
        persistence.readEventPages += 1
        return { events: value.events.slice(offset, offset + length) }
      },
      async append(events: readonly SessionEvent[]) {
        if (access !== 'write') throw new Error('read handle cannot append')
        if (persistence.failAppendOnce) {
          persistence.failAppendOnce = false
          value.events.push(...events.slice(0, Math.min(2, events.length)))
          value.revision += 1
          throw new Error('simulated interrupted append')
        }
        value.events.push(...events)
        value.revision += 1
      },
      async flush() {},
      async close() {
        if (closed) return
        closed = true
        if (access === 'write') persistence.owned.delete(key)
      },
    }
  }

  mutateEvent(sessionId: string, mutate: (event: SessionEvent) => SessionEvent): void {
    const value = this.sessions.get(sessionId)
    if (!value) throw new Error('session is missing')
    value.events = value.events.map(mutate)
    value.revision += 1
  }

  private snapshot(value: { header: SessionHeader; events: SessionEvent[]; revision: number }) {
    return {
      header: value.header,
      revision: `r${value.revision}`,
      eventCount: value.events.length,
      formatStatus: 'current' as const,
      sizeBytes: Buffer.byteLength(JSON.stringify(value.events), 'utf8'),
    }
  }
}

function findImageBlock(value: unknown): { type: 'image'; attachment: ImageAttachmentRef } | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findImageBlock(item)
      if (found) return found
    }
    return undefined
  }
  if (value === null || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  if (record.type === 'image' && record.attachment && typeof record.attachment === 'object') {
    return record as unknown as { type: 'image'; attachment: ImageAttachmentRef }
  }
  for (const child of Object.values(record)) {
    const found = findImageBlock(child)
    if (found) return found
  }
  return undefined
}

class MemoryWorkspaceRegistry implements WorkspaceRegistryLike {
  private readonly workspaces = new Map<string, MemoryWorkspace>()
  private readonly archived = new Set<string>()
  private readonly pinned = new Set<string>()
  private nextId = 1
  failNextAttachAfterOnce = false
  failNextInsertBeforeOnce = false

  get archivedSessionIds(): readonly SessionId[] { return [...this.archived].map((id) => SessionId(id)) }
  get pinnedSessionIds(): readonly SessionId[] { return [...this.pinned].map((id) => SessionId(id)) }
  list(): MemoryWorkspace[] { return [...this.workspaces.values()] }
  get(id: string): MemoryWorkspace | undefined { return this.workspaces.get(id) }
  add(id: string, path: string, title: string): MemoryWorkspace {
    const workspace = new MemoryWorkspace(id, path, title)
    this.workspaces.set(id, workspace)
    return workspace
  }
  async create(path: string, title = 'Workspace'): Promise<MemoryWorkspace> {
    const existing = this.list().find((workspace) => workspace.path === path)
    if (existing) return existing
    const workspace = new MemoryWorkspace(`workspace-${this.nextId++}`, path, title)
    workspace.failAttachAfterOnce = this.failNextAttachAfterOnce
    this.failNextAttachAfterOnce = false
    workspace.failInsertBeforeOnce = this.failNextInsertBeforeOnce
    this.failNextInsertBeforeOnce = false
    this.workspaces.set(workspace.id, workspace)
    return workspace
  }
  async delete(id: string): Promise<boolean> { return this.workspaces.delete(id) }
  async archiveSession(id: SessionId): Promise<void> { this.archived.add(String(id)) }
  async unarchiveSession(id: SessionId): Promise<void> { this.archived.delete(String(id)) }
  async pinSession(id: SessionId): Promise<void> { this.pinned.add(String(id)) }
  async unpinSession(id: SessionId): Promise<void> { this.pinned.delete(String(id)) }
}

class MemoryWorkspace {
  readonly sessionIds: SessionId[] = []
  failAttachAfterOnce = false
  failInsertBeforeOnce = false

  constructor(readonly id: string, readonly path: string, public title: string) {}

  async setTitle(title: string): Promise<void> { this.title = title }
  async attachSession(id: SessionId): Promise<void> {
    if (!this.sessionIds.some((sessionId) => String(sessionId) === String(id))) this.sessionIds.unshift(id)
    if (this.failAttachAfterOnce) {
      this.failAttachAfterOnce = false
      throw new Error('simulated interruption after workspace membership commit')
    }
  }
  async insertSessionBefore(id: SessionId, before?: SessionId): Promise<void> {
    if (this.failInsertBeforeOnce) {
      this.failInsertBeforeOnce = false
      throw new Error('simulated interruption during workspace ordering')
    }
    const rest = this.sessionIds.filter((sessionId) => String(sessionId) !== String(id))
    const index = before === undefined ? -1 : rest.findIndex((sessionId) => String(sessionId) === String(before))
    if (index < 0) rest.push(id)
    else rest.splice(index, 0, id)
    this.sessionIds.splice(0, this.sessionIds.length, ...rest)
  }
}

class MemoryBindings {
  readonly values: WorkspaceBinding[] = []
  constructor(private readonly home: string) {}
  list(): WorkspaceBinding[] { return this.values.map((binding) => ({ ...binding })) }
  add(binding: WorkspaceBinding): void {
    const index = this.values.findIndex((entry) => entry.mirrorPath === binding.mirrorPath)
    if (index >= 0) this.values.splice(index, 1)
    this.values.push({ ...binding })
  }
  remove(path: string): void {
    const index = this.values.findIndex((entry) => entry.mirrorPath === path)
    if (index >= 0) this.values.splice(index, 1)
  }
  mirrorRoot(nodeId: string, slug: string): string { return join(this.home, 'mirrors', nodeId, slug) }
}

class MemoryAttachments {
  readonly objects = new Map<string, Uint8Array>()
  saves = 0
  imageReads = 0
  addImage(ref: ImageAttachmentRef, data: Uint8Array): void { this.objects.set(ref.attachmentId, data) }
  async readImage(ref: ImageAttachmentRef): Promise<{ ref: ImageAttachmentRef; data: Uint8Array }> {
    this.imageReads += 1
    const data = this.objects.get(ref.attachmentId)
    if (!data) throw new Error('image is missing')
    return { ref, data }
  }
  async saveImage(input: { data: Uint8Array; mediaType: ImageAttachmentRef['mediaType']; name?: string }): Promise<ImageAttachmentRef> {
    const ref: ImageAttachmentRef = {
      attachmentId: `image-${digest(input.data)}` as ImageAttachmentRef['attachmentId'],
      mediaType: input.mediaType,
      bytes: input.data.byteLength,
      width: 1,
      height: 1,
      ...(input.name === undefined ? {} : { name: input.name }),
    }
    this.objects.set(ref.attachmentId, input.data)
    this.saves += 1
    return ref
  }
  async *readFileStream(ref: FileAttachmentRef): AsyncIterable<Uint8Array> {
    const data = this.objects.get(ref.attachmentId)
    if (!data) throw new Error('file is missing')
    yield data
  }
  async saveFileStream(input: { data: AsyncIterable<Uint8Array>; name?: string }): Promise<FileAttachmentRef> {
    const chunks: Uint8Array[] = []
    for await (const chunk of input.data) chunks.push(chunk)
    const data = Buffer.concat(chunks)
    const ref: FileAttachmentRef = {
      attachmentId: `file-${digest(data)}` as FileAttachmentRef['attachmentId'],
      name: input.name ?? 'file.bin',
      bytes: data.byteLength,
    }
    this.objects.set(ref.attachmentId, data)
    this.saves += 1
    return ref
  }
}

class MemorySpills {
  readonly objects = new Map<string, { owner: string; data: Buffer; ref: { locator: string; bytes: number; retrievalHint: string } }>()
  readonly transfers = new Map<string, { digest: string; ref: { locator: string; bytes: number; retrievalHint: string } }>()
  saves = 0
  add(owner: string, ref: { locator: string; bytes: number; retrievalHint: string }, text: string): void {
    this.objects.set(`${owner}\0${ref.locator}`, { owner, data: Buffer.from(text), ref })
  }
  async *readTextStream(input: { owner: { sessionId: string }; ref: { locator: string; bytes?: number } }): AsyncIterable<Uint8Array> {
    const entry = this.objects.get(`${input.owner.sessionId}\0${input.ref.locator}`)
    if (!entry || (input.ref.bytes !== undefined && entry.ref.bytes !== input.ref.bytes)) throw new Error('spill owner/reference mismatch')
    yield entry.data
  }
  async saveTextStream(input: {
    owner: { sessionId: SessionId }
    source: { toolName: string; callId: string; label: string }
    suggestedName: string
    transferId: string
    bytes: number
    digest: string
    content: AsyncIterable<Uint8Array>
  }): Promise<{ locator: string; bytes: number; retrievalHint: string }> {
    const chunks: Uint8Array[] = []
    for await (const chunk of input.content) chunks.push(chunk)
    const data = Buffer.concat(chunks)
    if (data.byteLength !== input.bytes || digest(data) !== input.digest) throw new Error('spill data checksum mismatch')
    const key = `${input.owner.sessionId}\0${input.transferId}`
    const previous = this.transfers.get(key)
    if (previous) {
      if (previous.digest !== input.digest) throw new Error('spill transfer conflict')
      return previous.ref
    }
    const ref = {
      locator: `/spill/${input.owner.sessionId}/${createHash('sha256').update(input.transferId).digest('hex')}`,
      bytes: data.byteLength,
      retrievalHint: 'Use read with offset/limit, or grep this path to search within it.',
    }
    this.transfers.set(key, { digest: input.digest, ref })
    this.objects.set(`${input.owner.sessionId}\0${ref.locator}`, { owner: String(input.owner.sessionId), data, ref })
    this.saves += 1
    return ref
  }
}

class MemoryInstructions {
  readonly values = new Map<string, SessionInstructionSnapshot>()
  get(id: string): SessionInstructionSnapshot | undefined { return this.values.get(id) }
  restore(snapshot: SessionInstructionSnapshot): SessionInstructionSnapshot {
    const current = this.values.get(snapshot.sessionId)
    if (current && JSON.stringify(current) !== JSON.stringify(snapshot)) throw new Error('instruction snapshot mismatch')
    this.values.set(snapshot.sessionId, snapshot)
    return snapshot
  }
}

interface TestEnvironment {
  home: string
  state: SyncStateStore
  persistence: MemorySessionPersistence
  workspaces: MemoryWorkspaceRegistry
  bindings: MemoryBindings
  attachments: MemoryAttachments
  spills: MemorySpills
  instructions: MemoryInstructions
  journal: SyncSessionJournalStore
  service: SyncSessionService
}

interface EnvironmentOptions {
  mapNode?: boolean
  omitPinning?: boolean
  sessionTitle?: string
  sessionBlank?: boolean
}

function createEnvironment(kind: 'source' | 'target', options: EnvironmentOptions = {}): TestEnvironment {
  const home = mkdtempSync(join(tmpdir(), `dshb-sync-session-${kind}-`))
  homes.push(home)
  const state = new SyncStateStore(home)
  const persistence = new MemorySessionPersistence()
  const workspaces = new MemoryWorkspaceRegistry()
  const bindings = new MemoryBindings(home)
  const attachments = new MemoryAttachments()
  const spills = new MemorySpills()
  const instructions = new MemoryInstructions()
  const workspaceInstructions = new WorkspaceInstructionStore(home)
  const journal = new SyncSessionJournalStore(home)
  const peerImports = new SyncPeerImportStore(home)
  const workspaceRegistry: WorkspaceRegistryLike = options.omitPinning
    ? {
        list: () => workspaces.list(),
        get: (id) => workspaces.get(id),
        create: (path, title) => workspaces.create(path, title),
        archiveSession: (id) => workspaces.archiveSession(id),
        unarchiveSession: (id) => workspaces.unarchiveSession(id),
        get archivedSessionIds() { return workspaces.archivedSessionIds },
      }
    : workspaces
  const nodeId = kind === 'source' ? 'node-source' : 'node-target'
  const node = { id: nodeId, name: nodeId, type: 'remote-ssh', createdAt: '', updatedAt: '' } satisfies NodeProfile
  const registry = { get: (id: string) => id === nodeId ? node : undefined }
  const nodeMapping = options.mapNode ?? true
  const localNodeIdForOrigin = (origin: SyncOrigin): string | undefined =>
    nodeMapping && origin.originInstanceId === nodeOrigin.originInstanceId && origin.originEntityId === nodeOrigin.originEntityId
      ? nodeId
      : undefined
  const syncNodes = {
    originForLocalNode: (id: string) => id === nodeId ? nodeOrigin : undefined,
    localNodeIdForOrigin,
    isPendingRemoval: () => false,
    withAvailableRemoteNode: async (origin: SyncOrigin, operation: (id: string) => Promise<unknown>) => {
      const id = localNodeIdForOrigin(origin)
      const mappedNode = id ? registry.get(id) : undefined
      if (!mappedNode || (mappedNode.type !== 'remote-ssh' && mappedNode.type !== 'remote-docker')) return undefined
      return operation(id!)
    },
  }
  const service = new SyncSessionService(
    state,
    syncNodes as never,
    registry as never,
    bindings as never,
    () => workspaceRegistry,
    () => persistence as never,
    () => attachments as never,
    () => spills as never,
    instructions as never,
    journal,
    () => 1_800_000_000_000,
    home,
    workspaceInstructions,
    options.sessionTitle || options.sessionBlank !== undefined
      ? () => ({ ...(options.sessionTitle ? { title: options.sessionTitle } : {}), ...(options.sessionBlank ? { blank: true } : {}) })
      : undefined,
    peerImports,
  )
  return { home, state, persistence, workspaces, bindings, attachments, spills, instructions, journal, peerImports, workspaceInstructions, service }
}

function addSourceSession(env: TestEnvironment, options: { id?: string; title?: string; spillLocator?: string } = {}): SessionId {
  const id = SessionId(options.id ?? 'session-source')
  const workspace = env.workspaces.add('workspace-source', `${env.home}/mirror/source`, options.title ?? 'Source project')
  const remotePath = '/remote/project'
  env.bindings.add({ mirrorPath: workspace.path, nodeId: 'node-source', remotePath, workspaceId: workspace.id })
  const imageData = Buffer.from('normalized image bytes')
  const image: ImageAttachmentRef = {
    attachmentId: 'source-image' as ImageAttachmentRef['attachmentId'],
    mediaType: 'image/png',
    bytes: imageData.byteLength,
    width: 1,
    height: 1,
    name: 'screen.png',
  }
  env.attachments.addImage(image, imageData)
  const spillText = 'full spilled tool output\n'
  const spillRef = {
    locator: options.spillLocator ?? `/source-spill/${String(id)}/web_fetch.txt`,
    bytes: Buffer.byteLength(spillText, 'utf8'),
    retrievalHint: 'Use read with offset/limit, or grep this path to search within it.',
  }
  env.spills.add(String(id), spillRef, spillText)
  const session = toolSession(String(id), workspace.path, image, spillRef)
  env.persistence.add(session)
  workspace.sessionIds.push(id)
  return id
}

function addPlainSession(env: TestEnvironment, workspaceId: string, idText: string): SessionId {
  const workspace = env.workspaces.get(workspaceId)
  if (!workspace) throw new Error('workspace is missing')
  const id = SessionId(idText)
  const header: SessionHeader = {
    id,
    version: SESSION_FORMAT_VERSION,
    createdAt: Date.now(),
    cwd: workspace.path,
    isSeeded: false,
  }
  const session = Session.create(id, undefined, header)
  session.append('turn/start', { turn: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  env.persistence.add(session)
  workspace.sessionIds.push(id)
  return id
}

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

describe('session sync', () => {
  it('exports a redacted selection catalog with persistence artifact sizes', async () => {
    const source = createEnvironment('source', { sessionTitle: 'Human readable title' })
    const id = addSourceSession(source)

    const catalog = await source.service.exportCatalog()
    const session = catalog.sessions.find((entry) => entry.origin.originEntityId === String(id))

    expect(catalog.workspaces).toHaveLength(1)
    expect(catalog.workspaces[0]).toMatchObject({
      origin: { originEntityId: 'workspace-source' },
      nodeOrigin,
      remotePath: '/remote/project',
    })
    expect(session).toMatchObject({
      origin: { originEntityId: String(id) },
      workspaceRemotePath: '/remote/project',
      nodeOrigin,
      title: 'Human readable title',
      sizeBytes: expect.any(Number),
    })
    expect(session).not.toHaveProperty('events')
  })

  it('carries the blank-session projection into the catalog', async () => {
    const source = createEnvironment('source', { sessionBlank: true })
    const id = addSourceSession(source)

    const catalog = await source.service.exportCatalog()

    expect(catalog.sessions.find((entry) => entry.sessionId === String(id))?.blank).toBe(true)
  })

  it('marks workspace-archived sessions as archived in the selection catalog', async () => {
    const source = createEnvironment('source')
    const activeId = addSourceSession(source)
    const archivedId = addPlainSession(source, 'workspace-source', 'session-archived')
    await source.workspaces.archiveSession(archivedId)

    const catalog = await source.service.exportCatalog()
    const active = catalog.sessions.find((entry) => entry.sessionId === String(activeId))
    const archived = catalog.sessions.find((entry) => entry.sessionId === String(archivedId))

    expect(active).toBeDefined()
    expect(active?.archived).toBeUndefined()
    expect(archived).toBeDefined()
    expect(archived?.archived).toBe(true)
  })

  it('does not tombstone a session whose file is temporarily unreadable', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const unreadableId = addPlainSession(source, 'workspace-source', 'session-unreadable')
    // 第一次导出让两个会话的同步记录落地。
    await source.service.exportBundle()

    // 模拟会话文件瞬时不可读（损坏/被外部删除/迁移中）：工作区成员与同步记录仍在。
    source.persistence.sessions.delete(String(unreadableId))

    const bundle = await source.service.exportBundle()

    // 缺失的会话显式报告为 skipped，而不是被当作已删除传播给对端。
    expect(bundle.skipped).toContainEqual({ sessionId: String(unreadableId), reason: 'session-file-unreadable' })
    const record = Object.values(source.state.read().records)
      .find((metadata) => metadata.localEntityId === String(unreadableId))
    expect(record?.deleted).toBeFalsy()
    expect(bundle.entries.some((entry) => entry.metadata.localEntityId === String(unreadableId) && entry.metadata.deleted)).toBe(false)
  })

  it('persists the source peer for successfully imported sessions', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const target = createEnvironment('target')
    const peerId = 'p-0123456789abcdef01234567'

    await target.service.applyBundle(await source.service.exportBundle(), 'source peer', peerId)

    const localId = String(target.workspaces.list()[0]?.sessionIds[0])
    expect(target.peerImports.list(peerId)).toContain(localId)
    expect(new SyncPeerImportStore(target.home).list(peerId)).toContain(localId)
  })

  it('does not tombstone unrelated local records during the first bundle apply', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const target = createEnvironment('target')
    const orphanOrigin = { originInstanceId: 'i-local', originEntityId: 'orphan-session' }
    const orphanKey = syncRecordKey('session', orphanOrigin)
    target.state.update((draft) => {
      draft.records[orphanKey] = {
        kind: 'session',
        ...orphanOrigin,
        localEntityId: 'orphan-session',
        revision: { physicalTimeMs: 1, logicalCounter: 0, writerInstanceId: 'i-local' },
        contentDigest: `sha256:${'c'.repeat(64)}`,
      }
    })

    await target.service.applyBundle(await source.service.exportBundle(), 'source peer', 'p-0123456789abcdef01234567')

    expect(target.state.read().records[orphanKey]?.deleted).toBeFalsy()
  })

  it('marks imported copies of conflict-archived origins as archived in the catalog', async () => {
    const source = createEnvironment('source')
    const sourceId = addSourceSession(source)
    const target = createEnvironment('target')
    await target.service.applyBundle(await source.service.exportBundle(), 'source peer', 'p-0123456789abcdef01234567')

    // 源会话变化 → 同步冲突 → 目标把旧副本归档
    source.persistence.mutateEvent(String(sourceId), (event) => event.type === 'turn/start'
      ? { ...event, time: event.time + 1 }
      : event)
    await target.service.applyBundle(await source.service.exportBundle(), 'source peer', 'p-0123456789abcdef01234567')
    const archives = target.service.listArchives()
    expect(archives.length).toBeGreaterThan(0)

    // 归档发生后源会话再变化 → 目标生成同 origin 的新导入副本（新 localId，不在 workspace 归档集合里）
    source.persistence.mutateEvent(String(sourceId), (event) => event.type === 'turn/end'
      ? { ...event, time: event.time + 2 }
      : event)
    const catalog = await target.service.exportCatalog()
    const records = Object.values(target.state.read().records).filter((m) => m.kind === 'session' && !m.deleted)
    for (const record of records) {
      const entry = catalog.sessions.find((s) => s.sessionId === record.localEntityId)
      const originArchived = archives.some((archive) =>
        archive.originInstanceId === record.originInstanceId && archive.originSessionId === record.originEntityId)
      if (entry) expect(entry.archived ?? false).toBe(originArchived)
    }
  })

  it('archives metadata-peer imports and removes their now-empty remote workspace registrations', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const target = createEnvironment('target')
    const bundle = await source.service.exportBundle()
    await target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')
    const localId = target.workspaces.list()[0]?.sessionIds[0]
    expect(localId).toBeDefined()

    const cleanup = await target.service.removeMetadataPeerImports('i-ffffffffffffffffffffffffffffffff', [String(localId)])

    expect(cleanup).toEqual({ sessionsArchived: 1, workspacesRemoved: 1, workspacesDetached: 0 })
    expect(target.workspaces.archivedSessionIds.map(String)).toContain(String(localId))
    expect(target.workspaces.list()).toHaveLength(0)
    expect(Object.values(target.state.read().records).filter((record) => record.kind === 'session')).toHaveLength(0)
    expect(Object.values(target.state.read().workspaces)).toHaveLength(0)
  })

  it('reuses one sync-state snapshot and skips writes for unchanged workspace mappings', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    addPlainSession(source, 'workspace-source', 'session-second')
    await source.service.exportBundle()
    const read = vi.spyOn(source.state, 'read')
    const update = vi.spyOn(source.state, 'update')

    const bundle = await source.service.exportBundle()

    expect(bundle.entries).toHaveLength(2)
    expect(read).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
  })

  it('exports metadata without rereading cached sessions and leaves spill sessions uncached', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    addPlainSession(source, 'workspace-source', 'session-without-spill')
    await source.service.exportBundle()
    const pagesBefore = source.persistence.readEventPages

    const manifest = await source.service.exportManifest()

    expect(validateSyncSessionManifest(manifest)).toEqual(manifest)
    expect(manifest.entries).toHaveLength(2)
    expect(manifest.entries.every((entry) => !('events' in entry) && !('objects' in entry))).toBe(true)
    expect(source.persistence.readEventPages - pagesBefore).toBe(1)
    const invalidManifest = structuredClone(manifest)
    const invalidMetadata = invalidManifest.entries[0]!.metadata as unknown as Record<string, unknown>
    invalidMetadata.deleted = 'false'
    expect(() => validateSyncSessionManifest(invalidManifest)).toThrow('tombstone flag is invalid')

    const plainEntry = manifest.entries.find((entry) => entry.metadata.localEntityId === 'session-without-spill')!
    const spillEntry = manifest.entries.find((entry) => entry.metadata.localEntityId === 'session-source')!
    const selectedSpillPagesBefore = source.persistence.readEventPages
    const selectedSpill = validateSyncSessionBundle(await source.service.exportEntries(
      [syncSessionEntryKey(spillEntry)],
      manifest.digest,
    ))
    expect(selectedSpill.entries[0]?.objects?.some((object) => object.kind === 'spill')).toBe(true)
    expect(source.persistence.readEventPages).toBe(selectedSpillPagesBefore)

    const selectedPagesBefore = source.persistence.readEventPages
    const selected = validateSyncSessionBundle(await source.service.exportEntries(
      [syncSessionEntryKey(plainEntry)],
      manifest.digest,
    ))

    expect(selected.entries).toHaveLength(1)
    expect(selected.entries[0]?.metadata.localEntityId).toBe('session-without-spill')
    expect(source.persistence.readEventPages - selectedPagesBefore).toBe(1)
  })

  it('invalidates a cached digest when header changes without a revision change', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const id = addPlainSession(source, 'workspace-source', 'session-header-change')
    await source.service.exportBundle()
    const firstManifest = await source.service.exportManifest()
    const firstEntry = firstManifest.entries.find((entry) => entry.metadata.localEntityId === String(id))
    const stored = source.persistence.sessions.get(String(id))!
    const revision = stored.revision
    stored.header = { ...stored.header, createdAt: stored.header.createdAt + 1 }
    const pagesBefore = source.persistence.readEventPages

    const updatedManifest = await source.service.exportManifest()
    const updatedEntry = updatedManifest.entries.find((entry) => entry.metadata.localEntityId === String(id))

    expect(stored.revision).toBe(revision)
    expect(source.persistence.readEventPages - pagesBefore).toBe(2)
    expect(updatedEntry?.metadata.contentDigest).not.toBe(firstEntry?.metadata.contentDigest)

    const headerDigest = updatedEntry?.metadata.contentDigest
    source.persistence.mutateEvent(String(id), (event) => ({ ...event, time: event.time + 1 }))
    const eventChangedManifest = await source.service.exportManifest()
    const eventChangedEntry = eventChangedManifest.entries.find((entry) => entry.metadata.localEntityId === String(id))
    expect(eventChangedEntry?.metadata.contentDigest).not.toBe(headerDigest)
  })

  it('does not export a local manifest when applying an empty bundle', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    addPlainSession(source, 'workspace-source', 'session-preflight-cache')
    await source.service.exportBundle()
    const pagesBefore = source.persistence.readEventPages

    await source.service.applyBundle(
      makeSyncSessionBundle('i-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', []),
      'source peer',
      'p-0123456789abcdef01234567',
    )

    expect(source.persistence.readEventPages - pagesBefore).toBe(0)
  })

  it('survives a service restart with the persisted export cache', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const id = addPlainSession(source, 'workspace-source', 'session-restart-cache')
    await source.service.exportBundle()
    const pagesBefore = source.persistence.readEventPages

    const restarted = new SyncSessionService(
      source.state,
      {
        originForLocalNode: (nodeId: string) => nodeId === 'node-source' ? nodeOrigin : undefined,
        localNodeIdForOrigin: () => undefined,
        isPendingRemoval: () => false,
        withAvailableRemoteNode: async () => undefined,
      } as never,
      { get: (nodeId: string) => nodeId === 'node-source' ? { id: 'node-source', type: 'remote-ssh' } : undefined } as never,
      source.bindings as never,
      () => source.workspaces as never,
      () => source.persistence as never,
      () => source.attachments as never,
      () => source.spills as never,
      source.instructions as never,
      source.journal,
      () => 1_800_000_000_000,
      source.home,
    )
    const manifest = await restarted.exportManifest()
    const entry = manifest.entries.find((item) => item.metadata.localEntityId === String(id))

    expect(entry).toBeDefined()
    expect(source.persistence.readEventPages - pagesBefore).toBe(1)
  })

  it('reads each shared attachment only once per bundle export', async () => {
    const source = createEnvironment('source')
    const workspace = source.workspaces.add('workspace-shared', `${source.home}/mirror/shared`, 'Shared attachments')
    source.bindings.add({ mirrorPath: workspace.path, nodeId: 'node-source', remotePath: '/remote/shared', workspaceId: workspace.id })
    const sharedImage: ImageAttachmentRef = {
      attachmentId: 'shared-image' as ImageAttachmentRef['attachmentId'],
      mediaType: 'image/png',
      bytes: Buffer.from('shared image bytes').byteLength,
      width: 1,
      height: 1,
      name: 'shared.png',
    }
    source.attachments.addImage(sharedImage, Buffer.from('shared image bytes'))
    const makeSession = (idText: string): SessionId => {
      const id = SessionId(idText)
      const session = toolSession(String(id), workspace.path, sharedImage, {
        locator: `/spill/${idText}/web_fetch.txt`,
        bytes: 4,
        retrievalHint: 'Use read with offset/limit, or grep this path to search within it.',
      })
      source.persistence.add(session)
      workspace.sessionIds.push(id)
      return id
    }
    makeSession('session-shared-a')
    makeSession('session-shared-b')

    const readsBefore = source.attachments.imageReads
    const bundle = await source.service.exportBundle()

    expect(bundle.entries).toHaveLength(2)
    expect(source.attachments.imageReads - readsBefore).toBe(1)
  })

  it('saves each shared attachment only once per bundle import', async () => {
    const source = createEnvironment('source')
    const workspace = source.workspaces.add('workspace-shared', `${source.home}/mirror/shared`, 'Shared attachments')
    source.bindings.add({ mirrorPath: workspace.path, nodeId: 'node-source', remotePath: '/remote/shared', workspaceId: workspace.id })
    const sharedImage: ImageAttachmentRef = {
      attachmentId: 'shared-import-image' as ImageAttachmentRef['attachmentId'],
      mediaType: 'image/png',
      bytes: Buffer.from('shared import bytes').byteLength,
      width: 1,
      height: 1,
      name: 'shared.png',
    }
    source.attachments.addImage(sharedImage, Buffer.from('shared import bytes'))
    const makeSession = (idText: string): SessionId => {
      const id = SessionId(idText)
      const session = Session.create(id, undefined, {
        id,
        version: SESSION_FORMAT_VERSION,
        createdAt: Date.now(),
        cwd: workspace.path,
        isSeeded: false,
      })
      session.append('turn/start', { turn: 1 })
      session.append('tool/result', {
        turn: 1,
        message: createToolResultMessage({
          callId: ToolCallId(`call-${idText}`),
          isError: false,
          content: [{ type: 'image', attachment: sharedImage }],
        }),
      }, { surfaceOp: 'append' })
      source.persistence.add(session)
      workspace.sessionIds.push(id)
      return id
    }
    makeSession('session-import-a')
    makeSession('session-import-b')
    const bundle = await source.service.exportBundle()

    const target = createEnvironment('target')
    const savesBefore = target.attachments.saves
    const applied = await target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')

    expect(applied.created).toBe(2)
    expect(target.attachments.saves - savesBefore).toBe(1)
  })

  it('transfers an event tail only when the receiver prefix digest matches', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const sourceSessionId = addPlainSession(source, 'workspace-source', 'session-tail')
    const initialBundle = await source.service.exportBundle()
    const target = createEnvironment('target')
    await target.service.applyBundle(initialBundle, 'source peer', 'p-0123456789abcdef01234567')
    const targetManifest = await target.service.exportManifest()
    const targetEntry = targetManifest.entries.find((entry) => entry.metadata.originEntityId === String(sourceSessionId))!

    const stored = source.persistence.sessions.get(String(sourceSessionId))!
    const nextTurn = Session.create(sourceSessionId, undefined, stored.header)
    nextTurn.append('turn/start', { turn: 2 })
    stored.events.push({ ...nextTurn.snapshotEvents()[0]!, seq: stored.events.length })
    stored.revision += 1
    const sourceManifest = await source.service.exportManifest()
    const sourceEntry = sourceManifest.entries.find((entry) => entry.metadata.originEntityId === String(sourceSessionId))!
    const key = syncSessionEntryKey(sourceEntry)
    const prefix = {
      key,
      eventCount: targetEntry.eventCount!,
      eventDigest: targetEntry.eventDigest!,
      inheritedEventCount: targetEntry.inheritedEventCount!,
    }
    const deltaBundle = validateSyncSessionBundle(await source.service.exportEntries(
      [key],
      sourceManifest.digest,
      [prefix],
    ))

    expect(deltaBundle.entries[0]?.eventDelta).toMatchObject({
      baseEventCount: targetEntry.eventCount,
      baseEventDigest: targetEntry.eventDigest,
      fullEventCount: sourceEntry.eventCount,
    })
    expect(deltaBundle.entries[0]?.events?.map((event) => event.seq)).toEqual([targetEntry.eventCount])
    await expect(target.service.applyBundle(
      deltaBundle,
      'offline archive',
      'p-0123456789abcdef01234567',
      { importedVia: 'offline' },
    )).rejects.toMatchObject({ code: 'manifest-invalid' })

    const applied = await target.service.applyBundle(deltaBundle, 'source peer', 'p-0123456789abcdef01234567')
    const current = Object.values(target.state.read().records).find((metadata) =>
      metadata.kind === 'session' && metadata.originEntityId === String(sourceSessionId) && !metadata.deleted,
    )
    const imported = current && target.persistence.sessions.get(current.localEntityId)

    expect(applied).toMatchObject({ created: 1, archived: 1 })
    expect(imported?.events.map((event) => event.seq)).toEqual([0, 1, 2])

    const badPrefixBundle = validateSyncSessionBundle(await source.service.exportEntries(
      [key],
      sourceManifest.digest,
      [{ ...prefix, eventDigest: `sha256:${'0'.repeat(64)}` }],
    ))
    expect(badPrefixBundle.entries[0]?.eventDelta).toBeUndefined()
    expect(badPrefixBundle.entries[0]?.events).toHaveLength(sourceEntry.eventCount)

    const mismatchTarget = createEnvironment('target')
    await mismatchTarget.service.applyBundle(initialBundle, 'source peer', 'p-0123456789abcdef01234567')
    const mismatchManifest = await mismatchTarget.service.exportManifest()
    const mismatchEntry = mismatchManifest.entries.find((entry) => entry.metadata.originEntityId === String(sourceSessionId))!
    mismatchTarget.persistence.mutateEvent(mismatchEntry.metadata.localEntityId, (event) => ({ ...event, time: event.time + 1 }))
    const staleDelta = await source.service.exportEntries([key], sourceManifest.digest, [{
      key,
      eventCount: mismatchEntry.eventCount!,
      eventDigest: mismatchEntry.eventDigest!,
      inheritedEventCount: mismatchEntry.inheritedEventCount!,
    }])
    expect(staleDelta.entries[0]?.eventDelta).toBeDefined()
    await expect(mismatchTarget.service.applyBundle(staleDelta, 'source peer', 'p-0123456789abcdef01234567'))
      .rejects.toMatchObject({ code: 'session-delta-prefix' })
  })

  it('transfers spill content when the local provider lacks stream methods', async () => {
    const source = createEnvironment('source')
    const target = createEnvironment('target')
    const sourceSpillRoot = mkdtempSync(join(tmpdir(), 'dsh-spill-sync-source-'))
    const targetSpillRoot = mkdtempSync(join(tmpdir(), 'dsh-spill-sync-target-'))
    homes.push(sourceSpillRoot, targetSpillRoot)
    const sessionId = 'session-source'
    const ownerDir = join(sourceSpillRoot, `session-${createHash('sha256').update(sessionId).digest('hex').slice(0, 12)}`)
    mkdirSync(ownerDir, { recursive: true, mode: 0o700 })
    const spillText = 'full spilled tool output\n'
    const spillLocator = join(ownerDir, '0123456789ab-web_fetch.txt')
    writeFileSync(spillLocator, spillText, { mode: 0o600 })
    Object.assign(source.spills, { root: sourceSpillRoot })
    Object.defineProperty(source.spills, 'readTextStream', { value: undefined, configurable: true })
    Object.assign(target.spills, { root: targetSpillRoot })
    Object.defineProperty(target.spills, 'readTextStream', { value: undefined, configurable: true })
    Object.defineProperty(target.spills, 'saveTextStream', { value: undefined, configurable: true })

    addSourceSession(source, { spillLocator })
    const bundle = await source.service.exportBundle()
    const applied = await target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')
    const forwarded = await target.service.exportBundle()
    const spill = forwarded.entries[0]?.objects.find((object) => object.kind === 'spill')

    expect(applied.created).toBe(1)
    expect(spill?.kind === 'spill' ? Buffer.from(spill.data, 'base64').toString('utf8') : undefined).toBe(spillText)
    await expect(target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')).resolves.toMatchObject({ skipped: 1 })
  })

  it('exports and imports sessions when the workspace registry has no pin API', async () => {
    const source = createEnvironment('source', { omitPinning: true })
    addSourceSession(source)
    const bundle = await source.service.exportBundle()
    const target = createEnvironment('target', { omitPinning: true })

    await expect(target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567'))
      .resolves.toMatchObject({ created: 1 })
  })

  it('rewrites current delivery markers and preserves inherited markers across origin IDs', async () => {
    const source = createEnvironment('source')
    const workspace = source.workspaces.add('workspace-source', `${source.home}/mirror/source`, 'Source project')
    source.bindings.add({ mirrorPath: workspace.path, nodeId: 'node-source', remotePath: '/remote/project', workspaceId: workspace.id })
    const parentId = addPlainSession(source, workspace.id, 'session-parent')
    const parent = source.persistence.sessions.get(String(parentId))!
    const deliveryMarker = (seq: number, sessionId: SessionId, throughSeq: number): SessionEvent => ({
      type: 'session-log-deepseek/delivery-accepted',
      seq,
      time: Date.now(),
      data: { sessionId, throughSeq },
    } as unknown as SessionEvent)
    parent.events.push(deliveryMarker(parent.events.length, parentId, parent.events.length - 1))
    parent.revision += 1

    const childId = SessionId('session-child')
    const inheritedEvents = structuredClone(parent.events)
    const childEvents = [...inheritedEvents, deliveryMarker(inheritedEvents.length, childId, inheritedEvents.length - 1)]
    source.persistence.sessions.set(String(childId), {
      header: { ...parent.header, id: childId, parentSession: parentId, isSeeded: true },
      inheritedEventCount: inheritedEvents.length,
      events: childEvents,
      revision: 1,
    })
    workspace.sessionIds.push(childId)

    const target = createEnvironment('target')
    const exported = await source.service.exportBundle()
    const bundle = makeSyncSessionBundle(exported.instanceId, exported.entries.map((entry) => ({
      ...entry,
      ...(entry.metadata.originEntityId === String(childId)
        ? { metadata: { ...entry.metadata, originEntityId: 'session-origin-from-another-instance' } }
        : {}),
    })), exported.skipped)
    const applied = await target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')
    const targetChild = [...target.persistence.sessions.values()].find((session) =>
      session.events.some((event) => event.seq === inheritedEvents.length &&
        (event as unknown as { type: string }).type === 'session-log-deepseek/delivery-accepted'),
    )
    const targetMarkers = targetChild?.events.filter((event) =>
      (event as unknown as { type: string }).type === 'session-log-deepseek/delivery-accepted',
    ).map((event) => event as unknown as { seq: number; data: { sessionId: string } })

    expect(applied.created).toBe(2)
    expect(targetChild).toBeDefined()
    expect(targetChild?.header.parentSession).not.toBe(parentId)
    expect(targetChild?.inheritedEventCount).toBe(inheritedEvents.length)
    expect(targetMarkers?.map((event) => ({ seq: event.seq, sessionId: event.data.sessionId }))).toEqual([
      { seq: inheritedEvents.length - 1, sessionId: String(parentId) },
      { seq: inheritedEvents.length, sessionId: String(targetChild?.header.id) },
    ])
  })

  it('retains source parentSession when the parent has no sync-origin mapping', async () => {
    const source = createEnvironment('source')
    const workspace = source.workspaces.add('workspace-source', `${source.home}/mirror/source`, 'Source project')
    source.bindings.add({ mirrorPath: workspace.path, nodeId: 'node-source', remotePath: '/remote/project', workspaceId: workspace.id })
    const sourceSessionId = SessionId('session-child-with-unmapped-parent')
    const parentSessionId = SessionId('session-unmapped-parent')
    const deliveryMarker = (seq: number, sessionId: SessionId, throughSeq: number): SessionEvent => ({
      type: 'session-log-deepseek/delivery-accepted',
      seq,
      time: Date.now(),
      data: { sessionId, throughSeq },
    } as unknown as SessionEvent)
    source.persistence.sessions.set(String(sourceSessionId), {
      header: {
        id: sourceSessionId,
        version: SESSION_FORMAT_VERSION,
        createdAt: Date.now(),
        cwd: workspace.path,
        parentSession: parentSessionId,
        isSeeded: true,
      },
      inheritedEventCount: 2,
      events: [
        { type: 'turn/start', seq: 0, time: Date.now(), data: { turn: 1 } } as SessionEvent,
        deliveryMarker(1, parentSessionId, 0),
        deliveryMarker(2, sourceSessionId, 1),
      ],
      revision: 1,
    })
    workspace.sessionIds.push(sourceSessionId)

    const bundle = await source.service.exportBundle()
    const target = createEnvironment('target')
    const applied = await target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')
    const targetId = target.workspaces.list()[0]?.sessionIds[0]
    const targetSession = targetId && target.persistence.sessions.get(String(targetId))
    const markers = targetSession?.events.filter((event) =>
      (event as unknown as { type: string }).type === 'session-log-deepseek/delivery-accepted',
    ).map((event) => event as unknown as { seq: number; data: { sessionId: string } })

    expect(bundle.entries[0]?.parentOrigin).toBeUndefined()
    expect(applied.created).toBe(1)
    expect(targetSession?.header.parentSession).toBe(parentSessionId)
    expect(markers?.map((event) => ({ seq: event.seq, sessionId: event.data.sessionId }))).toEqual([
      { seq: 1, sessionId: String(parentSessionId) },
      { seq: 2, sessionId: String(targetId) },
    ])
  })

  it('flushes remote-workspace sessions and includes referenced image and spill objects', async () => {
    const source = createEnvironment('source')
    const sessionId = addSourceSession(source)
    source.workspaces.add('workspace-local', `${source.home}/local`, 'Local')
    const localImage: ImageAttachmentRef = {
      attachmentId: 'unused-local-image' as ImageAttachmentRef['attachmentId'],
      mediaType: 'image/png', bytes: 1, width: 1, height: 1,
    }
    const local = toolSession('session-local', `${source.home}/local`, localImage, {
      locator: '/local-spill/no-transfer', bytes: 4, retrievalHint: 'Use the local reader.',
    })
    source.persistence.add(local)
    source.workspaces.get('workspace-local')!.sessionIds.push(local.id)

    const bundle = await source.service.exportBundle()

    expect(source.persistence.flushCalls).toBe(1)
    expect(bundle.entries).toHaveLength(1)
    expect(bundle.entries[0]?.sourceLocalSessionId).toBe(sessionId)
    expect(bundle.entries[0]?.workspace?.remotePath).toBe('/remote/project')
    expect(bundle.entries[0]?.objects.map((object) => object.kind).sort()).toEqual(['image', 'spill'])
    expect(bundle.entries[0]?.metadata.workspaceOrigin).toEqual({
      originInstanceId: bundle.instanceId,
      originEntityId: 'workspace-source',
    })
  })

  it('imports owner-scoped objects with rewritten references and replays idempotently', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const bundle = await source.service.exportBundle()
    const target = createEnvironment('target')

    const applied = await target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')
    const targetSessionId = target.workspaces.list()[0]?.sessionIds[0]
    expect(applied.created).toBe(1)
    expect(targetSessionId).toBeDefined()
    expect(target.attachments.saves).toBe(1)
    expect(target.spills.saves).toBe(1)

    const stored = target.persistence.sessions.get(String(targetSessionId))
    const toolResult = stored?.events.find((event) => event.type === 'tool/result')
    expect(toolResult?.type === 'tool/result' && toolResult.data.meta).toMatchObject({
      [spillMetaKey]: {
        references: [{
          owner: { sessionId: targetSessionId },
          ref: { locator: expect.stringContaining(`/spill/${String(targetSessionId)}/`) },
        }],
      },
    })
    const imageBlock = findImageBlock(toolResult)
    expect(imageBlock?.attachment.attachmentId).not.toBe('source-image')

    await source.workspaces.get('workspace-source')!.setTitle('Renamed project')
    const renamedBundle = await source.service.exportBundle()
    const renamed = await target.service.applyBundle(renamedBundle, 'source peer', 'p-0123456789abcdef01234567')
    expect(renamed.updated).toBe(1)
    expect(target.workspaces.list()[0]?.title).toBe('Renamed project')
    expect(target.workspaces.list()[0]?.sessionIds[0]).toBe(targetSessionId)
    expect(target.service.listArchives()).toHaveLength(0)

    const duplicate = await target.service.applyBundle(renamedBundle, 'source peer', 'p-0123456789abcdef01234567')
    expect(duplicate.skipped).toBe(1)
    expect(target.spills.saves).toBe(1)
    expect(target.attachments.saves).toBe(1)
    const forwarded = await target.service.exportBundle()
    expect(forwarded.entries[0]?.metadata.contentDigest).toBe(renamedBundle.entries[0]?.metadata.contentDigest)
    expect(forwarded.entries[0]?.metadata.stateDigest).toBe(renamedBundle.entries[0]?.metadata.stateDigest)
  })

  it('does not regress a newer workspace mapping when an older descriptor arrives with a newer session', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const initial = await source.service.exportBundle()
    const target = createEnvironment('target')
    await target.service.applyBundle(initial, 'source peer', 'p-0123456789abcdef01234567')

    source.workspaces.get('workspace-source')!.setTitle('Newer workspace title')
    const renamed = await source.service.exportBundle()
    await target.service.applyBundle(renamed, 'source peer', 'p-0123456789abcdef01234567')
    const newerMapping = Object.values(target.state.read().workspaces)[0]!
    const staleWorkspaceNewerSession = makeSyncSessionBundle(initial.instanceId, [{
      ...initial.entries[0]!,
      metadata: {
        ...initial.entries[0]!.metadata,
        revision: { physicalTimeMs: newerMapping.revision.physicalTimeMs + 1_000, logicalCounter: 0, writerInstanceId: initial.instanceId },
      },
    }], initial.skipped)

    await target.service.applyBundle(staleWorkspaceNewerSession, 'source peer', 'p-0123456789abcdef01234567')

    expect(Object.values(target.state.read().workspaces)[0]).toMatchObject({
      revision: newerMapping.revision,
      contentDigest: newerMapping.contentDigest,
      title: 'Newer workspace title',
    })
  })

  it('archives an older branch and restores it as the active session', async () => {
    const source = createEnvironment('source')
    const sourceId = addSourceSession(source)
    const target = createEnvironment('target')
    const firstBundle = await source.service.exportBundle()
    await target.service.applyBundle(firstBundle, 'source peer', 'p-0123456789abcdef01234567')
    const oldLocalId = target.state.read().records[JSON.stringify(['session', firstBundle.entries[0]!.metadata.originInstanceId, firstBundle.entries[0]!.metadata.originEntityId])]?.localEntityId

    source.persistence.mutateEvent(String(sourceId), (event) => event.type === 'turn/start'
      ? { ...event, time: event.time + 1 }
      : event)
    const newerBundle = await source.service.exportBundle()
    await target.service.applyBundle(newerBundle, 'source peer', 'p-0123456789abcdef01234567')

    const [losingBranch] = target.service.listArchives()
    expect(losingBranch?.localSessionId).toBe(oldLocalId)
    const restoredId = await target.service.restoreArchive(losingBranch!.branchId)
    expect(String(restoredId)).toBe(oldLocalId)
    expect(target.state.read().records[JSON.stringify(['session', newerBundle.entries[0]!.metadata.originInstanceId, newerBundle.entries[0]!.metadata.originEntityId])]?.localEntityId)
      .toBe(oldLocalId)
    expect(target.workspaces.archivedSessionIds.map(String)).not.toContain(oldLocalId)
  })

  it('recovers a prepared bundle after a partial append without duplicating transferred objects', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const bundle = await source.service.exportBundle()
    const target = createEnvironment('target')
    target.persistence.failAppendOnce = true

    await expect(target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')).rejects.toThrow()
    await target.service.recoverPending()

    expect(target.workspaces.list()[0]?.sessionIds).toHaveLength(1)
    expect(target.attachments.saves).toBe(1)
    expect(target.spills.saves).toBe(1)
    expect(target.service.pendingPeerIds()).toEqual([])
  })

  it('replays pending membership before exporting an attached session as local-origin', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const bundle = await source.service.exportBundle()
    const target = createEnvironment('target')
    target.workspaces.failNextAttachAfterOnce = true

    await expect(target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')).rejects.toThrow()
    const attachedId = target.workspaces.list()[0]?.sessionIds[0]
    expect(attachedId).toBeDefined()
    await target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')

    const records = Object.values(target.state.read().records).filter((record) =>
      record.kind === 'session' && record.localEntityId === String(attachedId),
    )
    expect(records).toHaveLength(1)
    expect(records[0]?.originInstanceId).toBe(bundle.instanceId)
    expect(target.service.pendingPeerIds()).toEqual([])
  })

  it('reapplies workspace ordering when a journal batch crashed before its final reorder', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const target = createEnvironment('target')
    await target.service.applyBundle(await source.service.exportBundle(), 'source peer', 'p-0123456789abcdef01234567')

    addPlainSession(source, 'workspace-source', 'session-second')
    const bundle = await source.service.exportBundle()
    const targetWorkspace = target.workspaces.list()[0]!
    targetWorkspace.failInsertBeforeOnce = true
    await expect(target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')).rejects.toThrow()

    await target.service.recoverPending()

    const expectedOrder = [...bundle.entries]
      .sort((a, b) => (a.workspacePosition ?? 0) - (b.workspacePosition ?? 0))
      .map((entry) => target.state.read().records[JSON.stringify([
        'session', entry.metadata.originInstanceId, entry.metadata.originEntityId,
      ])]!.localEntityId)
    expect(targetWorkspace.sessionIds.map(String)).toEqual(expectedOrder)
    expect(target.service.pendingPeerIds()).toEqual([])
  })

  it('continues recovering other journal batches when one batch has no bundle', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const bundle = await source.service.exportBundle()
    const target = createEnvironment('target')
    target.persistence.failAppendOnce = true
    await expect(target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')).rejects.toThrow()
    target.journal.begin('p-aaaaaaaaaaaaaaaaaaaaaaaa', 'missing bundle', `sha256:${'c'.repeat(64)}`, ['missing-record'])

    await expect(target.service.recoverPending()).rejects.toThrow(/One or more sync session batches remain pending/)

    expect(target.workspaces.list()[0]?.sessionIds).toHaveLength(1)
    expect(target.attachments.saves).toBe(1)
    expect(target.spills.saves).toBe(1)
  })

  it('removes orphaned journal staging while preserving registered recovery batches', () => {
    const home = mkdtempSync(join(tmpdir(), 'dshb-sync-journal-cleanup-'))
    homes.push(home)
    const journal = new SyncSessionJournalStore(home)
    const orphanId = `b-${'a'.repeat(32)}`
    const orphanPath = join(home, 'dshb', 'sync-session-staging', orphanId)
    mkdirSync(orphanPath, { recursive: true })
    const activeId = journal.beginWithBundle(
      'p-0123456789abcdef01234567',
      'source peer',
      `sha256:${'b'.repeat(64)}`,
      [],
      { protocolVersion: 1 },
    )
    const activePath = join(home, 'dshb', 'sync-session-staging', activeId)

    journal.cleanupOrphanedStaging()

    expect(existsSync(orphanPath)).toBe(false)
    expect(existsSync(activePath)).toBe(true)
  })

  it('preserves offline provenance across journal recovery and allows same-instance replay', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const bundle = await source.service.exportBundle()
    const target = createEnvironment('target')
    target.persistence.failAppendOnce = true

    await expect(target.service.applyBundle(bundle, 'offline archive', 'p-000000000000000000000000', {
      importedVia: 'offline',
      allowSameInstance: true,
    })).rejects.toThrow()
    await target.service.recoverPending()

    const sourceEntry = bundle.entries[0]!
    const stateKey = JSON.stringify(['session', sourceEntry.metadata.originInstanceId, sourceEntry.metadata.originEntityId])
    expect(target.state.read().records[stateKey]?.importedVia).toBe('offline')
    expect(target.service.pendingPeerIds()).toEqual([])

    const localBundle = await target.service.exportBundle()
    const replay = await target.service.applyBundle(localBundle, 'offline archive', 'p-000000000000000000000000', {
      importedVia: 'offline',
      allowSameInstance: true,
    })
    expect(replay.skipped).toBe(1)
  })

  it('preserves a newer local tombstone when a pull bundle contains an older live session', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const liveBundle = await source.service.exportBundle()
    const liveMetadata = liveBundle.entries[0]!.metadata
    const target = createEnvironment('target')
    const tombstoneMetadata = {
      ...liveMetadata,
      revision: { ...liveMetadata.revision, physicalTimeMs: liveMetadata.revision.physicalTimeMs + 1 },
      contentDigest: digest(JSON.stringify({
        deleted: true,
        kind: 'session',
        originEntityId: liveMetadata.originEntityId,
        originInstanceId: liveMetadata.originInstanceId,
      })),
      deleted: true,
    }
    const tombstoneBundle = makeSyncSessionBundle(liveBundle.instanceId, [{ metadata: tombstoneMetadata }])

    await target.service.applyBundle(tombstoneBundle, 'source peer', 'p-0123456789abcdef01234567')
    const localBundle = await target.service.exportBundle()
    const plan = planSessionTransfers('pull', localBundle.entries, liveBundle.entries)
    const applied = await target.service.applyBundle(liveBundle, 'source peer', 'p-0123456789abcdef01234567')

    expect(localBundle.entries).toMatchObject([{ metadata: { deleted: true, originEntityId: liveMetadata.originEntityId } }])
    expect(plan.toLocal).toHaveLength(0)
    expect(plan.skipped).toBe(1)
    expect(applied.skipped).toBe(1)
    expect(target.persistence.sessions.size).toBe(0)
    expect(Object.values(target.state.read().records).find((record) => record.originEntityId === liveMetadata.originEntityId)?.deleted).toBe(true)
    expect(target.service.pendingPeerIds()).toEqual([])
  })

  it('counts bundle-level skips without reporting them as unmapped workspaces', async () => {
    const target = createEnvironment('target')
    const bundle = makeSyncSessionBundle('i-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', [], [
      { sessionId: 'session-too-large', reason: 'session-payload-too-large' },
    ])

    const applied = await target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')

    expect(applied.skipped).toBe(1)
    expect(applied.unmapped).toBe(0)
  })

  it('skips sessions whose remote workspace has no local node mapping', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const bundle = await source.service.exportBundle()
    const target = createEnvironment('target', { mapNode: false })

    const applied = await target.service.applyBundle(bundle, 'source peer', 'p-0123456789abcdef01234567')

    expect(applied.created).toBe(0)
    expect(applied.skipped).toBe(1)
    expect(applied.unmapped).toBe(1)
    expect(target.workspaces.list()).toHaveLength(0)
    expect(target.service.pendingPeerIds()).toEqual([])
  })

  it('rejects tampered, duplicated, oversized and self-origin bundles', async () => {
    const source = createEnvironment('source')
    addSourceSession(source)
    const bundle = await source.service.exportBundle()

    const tampered = { ...bundle, digest: `sha256:${'0'.repeat(64)}` }
    expect(() => validateSyncSessionBundle(tampered)).toThrow(SyncSessionError)
    try {
      validateSyncSessionBundle(tampered)
    } catch (error) {
      expect((error as SyncSessionError).code).toBe('manifest-digest')
    }

    const duplicated = makeSyncSessionBundle(bundle.instanceId, [bundle.entries[0]!, bundle.entries[0]!])
    expect(() => validateSyncSessionBundle(duplicated)).toThrow(/duplicate/)

    const oversized = {
      protocolVersion: 1,
      instanceId: bundle.instanceId,
      entries: new Array(10_001).fill(null),
      digest: `sha256:${'0'.repeat(64)}`,
    }
    expect(() => validateSyncSessionBundle(oversized)).toThrow(/too many records/)

    const target = createEnvironment('target')
    const selfBundle = makeSyncSessionBundle(target.state.instanceId(), bundle.entries, bundle.skipped)
    await expect(target.service.applyBundle(selfBundle, 'source peer')).rejects.toThrow(/this instance/)

    const shared = validateSyncSessionBundle(await source.service.exportEntries(
      [syncSessionEntryKey(bundle.entries[0]!)],
      undefined,
      [],
      { sharedObjects: true },
    ))
    if (shared.objects !== undefined && shared.objects.length > 0) {
      const tamperedShared = { ...shared, digest: `sha256:${'0'.repeat(64)}` }
      expect(() => validateSyncSessionBundle(tamperedShared)).toThrow(SyncSessionError)
      const corruptedShared = {
        ...shared,
        objects: [{ ...shared.objects[0]!, data: Buffer.from('corrupted-payload').toString('base64') }, ...shared.objects.slice(1)],
      }
      expect(() => validateSyncSessionBundle(corruptedShared)).toThrow(SyncSessionError)
    }
  })

  it('derives deterministic conflict-free transfers from revisions', () => {
    const base = { originInstanceId: 'i-11111111111111111111111111111111', originEntityId: 'session-x' }
    const local = {
      metadata: { kind: 'session' as const, ...base, localEntityId: 'a', revision: { physicalTimeMs: 1, logicalCounter: 0, writerInstanceId: 'w' }, contentDigest: `sha256:${'1'.repeat(64)}` },
    }
    const remote = {
      metadata: { kind: 'session' as const, ...base, localEntityId: 'b', revision: { physicalTimeMs: 2, logicalCounter: 0, writerInstanceId: 'w' }, contentDigest: `sha256:${'2'.repeat(64)}` },
    }
    expect(planSessionTransfers('bidirectional', [local], [remote]).toLocal).toHaveLength(1)
    expect(planSessionTransfers('pull', [local], [remote]).toLocal).toHaveLength(1)
    expect(planSessionTransfers('pull', [local], []).toLocal).toHaveLength(0)

    const equalRevision = { metadata: { ...local.metadata, localEntityId: 'c', contentDigest: `sha256:${'3'.repeat(64)}` } }
    expect(() => planSessionTransfers('bidirectional', [local], [equalRevision])).toThrow(/Equal session revisions/)
  })
})

describe('会话摘要流式计算与旧实现逐字节等价', () => {
  function canonicalJson(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value)
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
    const object = value as Record<string, unknown>
    const entries = Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
    return `{${entries.join(',')}}`
  }

  it('sessionEventListDigest 与整体 canonicalJson 哈希一致（含 undefined 字段与多字节字符）', () => {
    const events = [
      { seq: 0, type: 'turn/start', turn: 1, note: undefined, text: '中文与emoji😀', nested: { b: undefined, a: 1 } },
      { seq: 1, type: 'step/start', turn: 1, step: 1 },
      { seq: 2, type: 'message', content: ['', 'x'.repeat(1024), null, true, 3.14] },
    ] as never as SessionEvent[]
    expect(sessionEventListDigest(events)).toBe(digest(canonicalJson(events)))
    expect(sessionEventListDigest([])).toBe(digest('[]'))
  })

  it('导出条目的 contentDigest 与事件列表摘要都与参考实现一致', async () => {
    const env = createEnvironment('source')
    addSourceSession(env)
    const bundle = await env.service.exportBundle()
    const entry = bundle.entries[0]
    expect(entry).toBeDefined()
    if (!entry || entry.metadata.deleted || !entry.events) return

    const imageDigests = new Map<string, { digest: string }>()
    const fileDigests = new Map<string, { digest: string; name: string }>()
    const spillDigests = new Map<string, { digest: string; bytes: number }>()
    for (const object of entry.objects ?? []) {
      if (object.kind === 'image') imageDigests.set(JSON.stringify([object.ref.attachmentId]), object)
      else if (object.kind === 'file') fileDigests.set(JSON.stringify([object.ref.attachmentId]), object)
      else spillDigests.set(JSON.stringify([object.reference.ref.locator]), object)
    }
    const normalize = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(normalize)
      if (value === null || typeof value !== 'object') return value
      const record = value as Record<string, unknown>
      if (record.type === 'image' && typeof record.attachment === 'object' && record.attachment !== null) {
        const object = imageDigests.get(JSON.stringify([(record.attachment as { attachmentId: string }).attachmentId]))
        return object
          ? { type: 'image', digest: object.digest, ...((record.attachment as { name?: string }).name ? { name: (record.attachment as { name?: string }).name } : {}) }
          : { type: 'image', missing: (record.attachment as { attachmentId: string }).attachmentId }
      }
      if (record.type === 'file' && typeof record.attachment === 'object' && record.attachment !== null) {
        const object = fileDigests.get(JSON.stringify([(record.attachment as { attachmentId: string }).attachmentId]))
        return object
          ? { type: 'file', digest: object.digest, name: (record.attachment as { name: string }).name }
          : { type: 'file', missing: (record.attachment as { attachmentId: string }).attachmentId }
      }
      const output: Record<string, unknown> = {}
      for (const [key, child] of Object.entries(record)) {
        if (key === spillMetaKey && typeof child === 'object' && child !== null && Array.isArray((child as { references?: unknown }).references)) {
          output[key] = {
            version: (child as { version: unknown }).version,
            references: (child as { references: Array<Record<string, unknown>> }).references.map((reference) => {
              const spill = spillDigests.get(JSON.stringify([(reference.ref as { locator: string }).locator]))
              return spill
                ? { source: reference.source, suggestedName: reference.suggestedName, digest: spill.digest, bytes: spill.bytes }
                : { source: reference.source, suggestedName: reference.suggestedName, missing: (reference.ref as { locator: string }).locator }
            }),
          }
        } else if (key === 'text' && typeof child === 'string') {
          let text = child
          for (const object of entry.objects ?? []) {
            if (object.kind !== 'spill') continue
            const ref = object.reference.ref
            text = text.replaceAll(
              `Full formatted result stored at: ${ref.locator}. ${ref.retrievalHint}`,
              `Full formatted result stored at: ${object.digest}.`,
            )
          }
          output[key] = text
        } else {
          output[key] = normalize(child)
        }
      }
      return output
    }

    const { id: _id, cwd: _cwd, parentSession: _parent, ...stableHeader } = entry.header
    void _id
    void _cwd
    void _parent
    const reference = digest(canonicalJson({
      header: stableHeader,
      inheritedEventCount: entry.inheritedEventCount,
      events: entry.events.map(normalize),
      workspace: {
        originInstanceId: entry.workspace!.originInstanceId,
        originWorkspaceId: entry.workspace!.originWorkspaceId,
        nodeOrigin: entry.workspace!.nodeOrigin,
        remotePath: entry.workspace!.remotePath,
      },
      parentOrigin: undefined,
      instructionSnapshot: undefined,
    }))
    expect(entry.metadata.contentDigest).toBe(reference)

    const manifest = await env.service.exportManifest()
    const manifestEntry = manifest.entries.find((candidate) => syncSessionEntryKey(candidate) === syncSessionEntryKey(entry))
    expect(manifestEntry?.eventDigest).toBe(sessionEventListDigest(entry.events))
  })
})

describe('导出附件对象缓存按字节上限淘汰', () => {
  const spillObject = (id: string, bytes: number) => ({
    id,
    kind: 'spill' as const,
    reference: {
      owner: { sessionId: 's' },
      source: { toolName: 'bash', callId: 'c', label: 'result' },
      suggestedName: 'out.txt',
      ref: { locator: `/spill/${id}`, retrievalHint: 'hint' },
    },
    bytes,
    digest: digest(id),
    data: '',
  })

  it('超过上限时淘汰最早条目并保持字节账目正确', () => {
    const cache = new ExportObjectCache()
    cache.set('a', { object: spillObject('a', 40 * 1024 * 1024) as never })
    expect(cache.get('a')).toBeDefined()
    cache.set('b', { object: spillObject('b', 30 * 1024 * 1024) as never })
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('b')).toBeDefined()
    cache.set('c', { object: spillObject('c', 40 * 1024 * 1024) as never })
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('c')).toBeDefined()
    cache.set('c', { object: spillObject('c', 40 * 1024 * 1024) as never })
    expect(cache.get('c')).toBeDefined()
  })
})

describe('超大内容会话的导出降级', () => {
  function fileSession(id: string, cwd: string, file: FileAttachmentRef): Session {
    const sessionId = SessionId(id)
    const header: SessionHeader = { id: sessionId, version: SESSION_FORMAT_VERSION, createdAt: Date.now(), cwd, isSeeded: false }
    const session = Session.create(sessionId, undefined, header)
    const callId = ToolCallId(`call-${id}`)
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('tool/call', { turn: 1, step: 1, callId, name: 'web_fetch', arguments: '{}' })
    const message = createToolResultMessage({ callId, isError: false, content: [{ type: 'file', attachment: file }] })
    session.append('tool/result', { turn: 1, step: 1, message }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    return session
  }

  it('超过传输上限的文件附件让该会话记为 skipped，其余会话正常导出', { timeout: 120_000 }, async () => {
    const env = createEnvironment('source')
    addSourceSession(env, { id: 'session-ok' })
    const id = SessionId('session-big-file')
    const workspace = env.workspaces.add('workspace-big', `${env.home}/mirror/big`, 'Big project')
    env.bindings.add({ mirrorPath: workspace.path, nodeId: 'node-source', remotePath: '/remote/project', workspaceId: workspace.id })
    const bigData = Buffer.alloc(129 * 1024 * 1024, 7)
    const fileRef: FileAttachmentRef = {
      attachmentId: 'big-file' as FileAttachmentRef['attachmentId'],
      name: 'big.bin',
      bytes: bigData.byteLength,
    }
    env.attachments.objects.set(fileRef.attachmentId, bigData)
    const session = fileSession('session-big-file', workspace.path, fileRef)
    env.persistence.add(session)
    workspace.sessionIds.push(id)

    const bundle = await env.service.exportBundle()
    expect(bundle.skipped).toContainEqual({ sessionId: 'session-big-file', reason: 'session-payload-too-large' })
    expect(bundle.entries.some((entry) => entry.metadata.localEntityId === 'session-ok')).toBe(true)
    expect(bundle.entries.some((entry) => entry.metadata.localEntityId === 'session-big-file')).toBe(false)
  })

  it('事件文本总量超过单会话序列化上限的会话记为 skipped，其余会话正常导出', { timeout: 120_000 }, async () => {
    const env = createEnvironment('source')
    addSourceSession(env, { id: 'session-ok' })
    const id = SessionId('session-big-events')
    const workspace = env.workspaces.add('workspace-big-events', `${env.home}/mirror/big-events`, 'Big events project')
    env.bindings.add({ mirrorPath: workspace.path, nodeId: 'node-source', remotePath: '/remote/project', workspaceId: workspace.id })
    const callId = ToolCallId('call-big-events')
    const sessionId = SessionId('session-big-events')
    const header: SessionHeader = { id: sessionId, version: SESSION_FORMAT_VERSION, createdAt: Date.now(), cwd: workspace.path, isSeeded: false }
    const session = Session.create(sessionId, undefined, header)
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('tool/call', { turn: 1, step: 1, callId, name: 'bash', arguments: '{}' })
    const message = createToolResultMessage({
      callId,
      isError: false,
      content: [{ type: 'text', text: 'y'.repeat(97 * 1024 * 1024) }],
    })
    session.append('tool/result', { turn: 1, step: 1, message }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    env.persistence.add(session)
    workspace.sessionIds.push(id)

    const bundle = await env.service.exportBundle()
    expect(bundle.skipped).toContainEqual({ sessionId: 'session-big-events', reason: 'session-payload-too-large' })
    expect(bundle.entries.some((entry) => entry.metadata.localEntityId === 'session-ok')).toBe(true)
    expect(bundle.entries.some((entry) => entry.metadata.localEntityId === 'session-big-events')).toBe(false)
  })
})

describe('停止同步：journal 批次丢弃', () => {
  it('discard 移除批次与暂存，未应用条目不再回放', async () => {
    const env = createEnvironment('source')
    const bundle = makeSyncSessionBundle(env.state.instanceId(), [])
    const batchId = env.journal.beginWithBundle(
      'p-0123456789abcdef01234567',
      'peer',
      bundle.digest,
      ['k1', 'k2'],
      bundle,
    )
    env.journal.writePrepared(batchId, 'k1', { ready: true })
    expect(env.journal.pendingBatches()).toHaveLength(1)
    expect(env.journal.readPrepared(batchId, 'k1')).toEqual({ ready: true })

    env.journal.discard(batchId)
    expect(env.journal.pendingBatches()).toHaveLength(0)
    expect(env.journal.findBatch('p-0123456789abcdef01234567', bundle.digest)).toBeUndefined()
    expect(env.journal.readPrepared(batchId, 'k1')).toBeUndefined()
  })

  it('discardPendingBatches 只丢弃指定对端的批次', async () => {
    const env = createEnvironment('source')
    const bundleA = makeSyncSessionBundle(env.state.instanceId(), [])
    const bundleB = makeSyncSessionBundle(env.state.instanceId(), [], [], [])
    env.journal.beginWithBundle('p-0123456789abcdef01234567', 'a', bundleA.digest, ['ka'], bundleA)
    env.journal.beginWithBundle('p-0fffffffffffffffffffffff', 'b', bundleB.digest, ['kb'], bundleB)
    expect(env.service.discardPendingBatches('p-0123456789abcdef01234567')).toBe(1)
    expect(env.journal.pendingBatches().map((batch) => batch.peerId)).toEqual(['p-0fffffffffffffffffffffff'])
  })
})

describe('工作区指令随会话同步采纳', () => {
  it('导入带指令快照的会话时采纳工作区级指令，旧修订不回退', async () => {
    const source = createEnvironment('source')
    const sessionId = addSourceSession(source, { id: 'session-instr' })
    const workspace = source.workspaces.list()[0]!
    // 源端会话指令快照：携带工作区身份与修订 3
    const instrText = '始终使用 TypeScript 严格模式'
    source.instructions.restore({
      sessionId: String(sessionId),
      workspaceId: workspace.id,
      workspaceRevision: 3,
      digest: createHash('sha256').update(instrText, 'utf8').digest('hex'),
      text: instrText,
      capturedAt: new Date().toISOString(),
    })

    const bundle = await source.service.exportBundle()
    const entry = bundle.entries[0]!
    expect(entry.instructionSnapshot?.text).toBe('始终使用 TypeScript 严格模式')
    expect(entry.instructionSnapshot?.workspaceRevision).toBe(3)

    const target = createEnvironment('target')
    expect(target.workspaceInstructions.get('workspace-*')).toBeUndefined()
    // Exercise the actual wire shape: JSON drops undefined optional fields.
    const wireBundle = JSON.parse(JSON.stringify(bundle)) as unknown
    await target.service.applyBundle(wireBundle, 'source peer', 'p-0123456789abcdef01234567')

    // 采纳：映射后的本地工作区获得注入内容（修订沿用对端计数）
    const localWorkspaceId = target.workspaces.list()[0]!.id
    const adopted = target.workspaceInstructions.get(localWorkspaceId)
    expect(adopted?.text).toBe('始终使用 TypeScript 严格模式')
    expect(adopted?.revision).toBe(3)

    // 对端更旧的快照（修订 1）不得回退本地修订 3。
    target.workspaceInstructions.restoreWorkspace({ workspaceId: localWorkspaceId, text: '旧文本', revision: 1 })
    expect(target.workspaceInstructions.get(localWorkspaceId)?.revision).toBe(3)
    expect(target.workspaceInstructions.get(localWorkspaceId)?.text).toBe('始终使用 TypeScript 严格模式')
  })
})

describe('workspacePosition 不参与状态摘要', () => {
  it('同一会话仅位置变化时修订与状态摘要保持稳定，内容变化才跳新', async () => {
    const source = createEnvironment('source')
    addSourceSession(source, { id: 'session-position' })
    const first = await source.service.exportBundle()
    const entry = first.entries[0]!
    expect(entry.metadata.revision).toBeDefined()

    // 会话在工作区中的位置变化（模拟导入前插位移）——重导出不得跳修订。
    // 前插一个新会话，使既有会话的位置整体 +1。
    const workspace = source.workspaces.list()[0]!
    workspace.sessionIds.unshift(SessionId('position-shifter'))
    const second = await source.service.exportBundle()
    const secondEntry = second.entries.find((candidate) => syncSessionEntryKey(candidate) === syncSessionEntryKey(entry))!
    expect(secondEntry.metadata.revision).toEqual(entry.metadata.revision)
    expect(secondEntry.metadata.stateDigest).toEqual(entry.metadata.stateDigest)
    expect(secondEntry.workspacePosition).toEqual((entry.workspacePosition ?? 0) + 1)

    // 内容变化必须跳新修订（对照）
    source.persistence.mutateEvent('session-position', (event) => ({ ...event, time: (event.time ?? 0) + 1 }))
    const third = await source.service.exportBundle()
    const thirdEntry = third.entries.find((candidate) => syncSessionEntryKey(candidate) === syncSessionEntryKey(entry))!
    expect(thirdEntry.metadata.revision).not.toEqual(entry.metadata.revision)
  })
})

describe('带外对象流', () => {
  function spillSession(id: string, cwd: string, spillRef: { locator: string; bytes: number; retrievalHint: string }): Session {
    const sessionId = SessionId(id)
    const header: SessionHeader = { id: sessionId, version: SESSION_FORMAT_VERSION, createdAt: Date.now(), cwd, isSeeded: false }
    const session = Session.create(sessionId, undefined, header)
    const callId = ToolCallId(`call-${id}`)
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('tool/call', { turn: 1, step: 1, callId, name: 'web_fetch', arguments: '{}' })
    const message = createToolResultMessage({
      callId,
      isError: false,
      content: [{ type: 'text', text: `(Omitted 4 bytes. Full formatted result stored at: ${spillRef.locator}. ${spillRef.retrievalHint})` }],
    })
    session.append('tool/result', {
      turn: 1,
      step: 1,
      message,
      meta: {
        [spillMetaKey]: {
          version: 1,
          references: [{
            owner: { sessionId },
            source: { toolName: 'web_fetch', callId, label: 'result' },
            suggestedName: 'web_fetch.txt',
            ref: spillRef,
          }],
        },
      },
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    return session
  }

  it('deferred 导出只带描述符；流式收发后 apply 水合并清空收件箱', async () => {
    const source = createEnvironment('source')
    const id = SessionId('session-big-spill')
    const workspace = source.workspaces.add('workspace-big-spill', `${source.home}/mirror/big-spill`, 'Big spill project')
    source.bindings.add({ mirrorPath: workspace.path, nodeId: 'node-source', remotePath: '/remote/project', workspaceId: workspace.id })
    const bigText = 'z'.repeat(512 * 1024)
    const spillRef = {
      locator: '/source-spill/big/out.txt',
      bytes: Buffer.byteLength(bigText, 'utf8'),
      retrievalHint: 'Use read with offset/limit, or grep this path to search within it.',
    }
    source.spills.add('session-big-spill', spillRef, bigText)
    source.persistence.add(spillSession('session-big-spill', workspace.path, spillRef))
    workspace.sessionIds.push(id)

    const inlineBundle = await source.service.exportBundle()
    const inlineObject = inlineBundle.entries[0]?.objects?.[0]
    expect(inlineObject?.kind).toBe('spill')
    expect(inlineObject?.deferred).toBeUndefined()
    const key = syncSessionEntryKey(inlineBundle.entries[0]!)

    const deferredBundle = await source.service.exportEntries([key], undefined, [], { deferredObjects: true })
    const deferredObject = deferredBundle.entries[0]?.objects?.[0]
    expect(deferredObject).toMatchObject({ kind: 'spill', deferred: true, data: '', bytes: bigText.length })
    expect(deferredObject?.digest).toBe(digest(Buffer.from(bigText, 'utf8')))

    const target = createEnvironment('target')
    await target.service.ingestObjectStream(source.service.streamObjects([deferredObject!]))
    const applied = await target.service.applyBundle(
      makeSyncSessionBundle(deferredBundle.instanceId, deferredBundle.entries, []),
      'source peer',
      'p-0123456789abcdef01234567',
    )
    expect(applied.created).toBe(1)
    expect(target.spills.transfers.size).toBe(1)
    const [transfer] = target.spills.transfers.values()
    expect(transfer.digest).toBe(deferredObject?.digest)
    await expect(target.service.objectInbox.read(deferredObject!.digest)).rejects.toBeInstanceOf(SyncSessionError)
  })

  it('keeps inbox objects referenced by a pending journal batch', async () => {
    const env = createEnvironment('target')
    const bytes = Buffer.from('pending object')
    const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
    await env.service.objectInbox.write(digest, bytes.length, (async function* () { yield bytes })())
    env.journal.beginWithBundle(
      'p-0123456789abcdef01234567',
      'source peer',
      `sha256:${'b'.repeat(64)}`,
      [],
      { protocolVersion: 1, entries: [{ objects: [{ digest }] }] },
    )
    const file = join(env.service.objectInbox.path, digest.slice('sha256:'.length))
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
    utimesSync(file, old, old)

    expect(env.journal.pendingObjectDigests()).toContain(digest)
    await expect(env.service.objectInbox.sweep(1_000, env.journal.pendingObjectDigests())).resolves.toBe(0)
    expect(existsSync(file)).toBe(true)
    await expect(env.service.objectInbox.sweep(1_000, new Set())).resolves.toBe(1)
  })

  it('收件箱写入器拒绝摘要不符的流并清理临时文件', async () => {
    const env = createEnvironment('source')
    const badDigest = digest(Buffer.from('real content'))
    const writer = await env.service.objectInbox.writerFor(badDigest, 4)
    await writer.write(Buffer.from('evil'))
    await expect(writer.commit()).rejects.toBeInstanceOf(SyncSessionError)
    await expect(env.service.objectInbox.read(badDigest)).rejects.toBeInstanceOf(SyncSessionError)
  })
})
