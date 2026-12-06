import { Client, type ConnectConfig } from 'ssh2'
import type { ClientChannel } from 'ssh2'
import { once } from 'node:events'
import { classifySshError } from '../../exec-ssh/connection.js'
import { SyncPeerManager, SyncPeerNotFoundError, type SyncPeerSecrets } from './peer-manager.js'
import { isRecord, type SyncCatalog, type SyncPeer } from './model.js'
import { SyncHostKeyChallengeError, SyncHostKeyChallenges, inspectSyncHostKey } from './host-key.js'
import type { SyncNodeApplyResult, SyncNodeManifest } from './node-sync.js'
import {
  MAX_SESSION_OBJECT_STREAM_BYTES,
  MAX_SYNC_DATA_CHUNK_BYTES,
  MAX_SYNC_TRANSFER_BYTES,
  SYNC_PROTOCOL_VERSION,
  SyncFrameDecoder,
  SyncProtocolError,
  encodeSyncControlFrame,
  encodeSyncDataFrame,
  type SyncFrame,
} from './protocol.js'
import { REMOTE_SYNC_HELPER_COMMAND } from './remote-helper.js'
import type { SyncSessionApplyResult, SyncSessionBundle, SyncSessionEventPrefix, SyncSessionManifest, SyncSessionObject } from './session-sync.js'
import { validateSyncCatalog } from './catalog.js'

const SSH_READY_TIMEOUT_MS = 30_000
const SSH_READ_IDLE_TIMEOUT_MS = 60_000
const DEFAULT_REMOTE_WEB_PORT = 3080

export type SyncSshErrorCategory = 'auth' | 'network' | 'hostkey' | 'timeout' | 'helper' | 'protocol'

export class SyncSshProbeError extends Error {
  constructor(readonly category: SyncSshErrorCategory) {
    super(`SSH sync probe failed: ${category}`)
    this.name = 'SyncSshProbeError'
  }
}

export class SyncSessionDeltaPrefixError extends Error {
  constructor() {
    super('remote session event prefix changed during transfer')
    this.name = 'SyncSessionDeltaPrefixError'
  }
}

export interface SyncRemoteHandshake {
  protocolVersion: number
  instanceId: string
  capabilities: string[]
}

export interface SyncRemoteNodeManifest extends SyncNodeManifest {
  capabilities?: string[]
}

export class SyncSshSession {
  private readonly decoder = new SyncFrameDecoder()
  private readonly closeSignal = new AbortController()
  private reading = false
  private closed = false
  private inputEnded = false
  private nextDataSequence = 0
  private pendingError: Error | undefined

  constructor(
    private readonly client: Client,
    private readonly channel: ClientChannel,
    private readonly onClosed?: () => void,
  ) {
    channel.on('error', (error: Error) => { this.pendingError = error })
    channel.on('exit', (code: number | null) => {
      if (code !== null && code !== 0) this.pendingError = new Error(`remote helper exited with code ${code}`)
    })
    channel.on('close', () => { this.closeSignal.abort() })
  }

  async sendControl(value: Record<string, unknown>): Promise<void> {
    await this.write(encodeSyncControlFrame(value))
  }

  async sendData(sequence: number, data: Buffer): Promise<void> {
    if (sequence !== this.nextDataSequence) throw new SyncProtocolError('outgoing data sequence is out of order')
    await this.write(encodeSyncDataFrame(sequence, data))
    this.nextDataSequence += 1
  }

  endInput(): void {
    if (this.closed || this.inputEnded) return
    this.inputEnded = true
    this.channel.end()
  }

  async *readFrames(idleTimeoutMs = SSH_READ_IDLE_TIMEOUT_MS): AsyncGenerator<SyncFrame> {
    if (this.reading) throw new SyncProtocolError('SSH sync channel can only be read once')
    this.reading = true
    const channel = this.channel
    const decoder = this.decoder
    let idleDeadline: NodeJS.Timeout | undefined
    const armIdleDeadline = (): void => {
      clearTimeout(idleDeadline)
      idleDeadline = setTimeout(() => {
        this.pendingError = new Error(`SSH channel idle for more than ${Math.round(idleTimeoutMs / 1000)}s`)
        // Full teardown: destroying the channel alone may leave the stdout
        // stream open, which would keep a plain for-await suspended forever.
        this.close()
      }, idleTimeoutMs)
    }
    // channel.destroy() does not reliably end ssh2's stdout stream; racing the
    // iterator against the close signal guarantees this generator settles.
    // A channel close resolves with a sentinel instead of rejecting: a normal
    // helper exit closes the channel around the same moment stdout reaches EOF,
    // and only a pendingError (idle timeout, helper crash) makes it an error.
    const CLOSE: unique symbol = Symbol('channel-close')
    const closed: Promise<IteratorResult<Buffer> | typeof CLOSE> = new Promise((resolve) => {
      this.closeSignal.signal.addEventListener('abort', () => resolve(CLOSE), { once: true })
    })
    const iterator = (channel.stdout as AsyncIterable<Buffer>)[Symbol.asyncIterator]()
    try {
      armIdleDeadline()
      for (;;) {
        const next = await Promise.race([iterator.next(), closed])
        if (next === CLOSE || next.done) {
          if (this.pendingError) throw new SyncProtocolError(`SSH channel error: ${this.pendingError.message}`)
          break
        }
        armIdleDeadline()
        for (const frame of decoder.push(Buffer.from(next.value))) yield frame
      }
      decoder.finish()
    } catch (error) {
      if (error instanceof SyncProtocolError) throw error
      const detail = this.pendingError ? this.pendingError.message : error instanceof Error ? error.message : 'unknown error'
      throw new SyncProtocolError(`SSH channel read failed: ${detail}`)
    } finally {
      clearTimeout(idleDeadline)
      void iterator.return?.().catch(() => {})
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.channel.destroy()
    this.client.end()
    try {
      this.onClosed?.()
    } catch {}
  }

  private async write(frame: Buffer): Promise<void> {
    if (this.closed || this.inputEnded) throw new SyncProtocolError('SSH sync channel input is closed')
    if (this.channel.write(frame)) return
    // A frozen connection never drains; bound the wait so writes cannot hang.
    const drainDeadline = setTimeout(() => this.closeSignal.abort(), SSH_READ_IDLE_TIMEOUT_MS)
    try {
      await once(this.channel, 'drain', { signal: this.closeSignal.signal })
    } catch (error) {
      if (this.closeSignal.signal.aborted) throw new SyncProtocolError('SSH channel closed before write could drain')
      throw error
    } finally {
      clearTimeout(drainDeadline)
    }
  }
}

export function buildSyncSshConnectConfig(
  peer: SyncPeer,
  secrets: SyncPeerSecrets,
  challenges: SyncHostKeyChallenges,
  onChallenge: (error: SyncHostKeyChallengeError) => void,
): ConnectConfig {
  return {
    host: peer.host,
    port: peer.port,
    username: peer.username,
    hostHash: 'sha256',
    readyTimeout: SSH_READY_TIMEOUT_MS,
    keepaliveInterval: 15_000,
    hostVerifier: (sha256Hex: string): boolean => {
      try {
        const decision = inspectSyncHostKey(peer, sha256Hex, challenges)
        if (!decision.trusted) onChallenge(decision.challenge)
        return decision.trusted
      } catch (error) {
        if (error instanceof SyncHostKeyChallengeError) onChallenge(error)
        return false
      }
    },
    ...(peer.authKind === 'password'
      ? { password: secrets.password }
      : { privateKey: secrets.privateKey, ...(secrets.passphrase ? { passphrase: secrets.passphrase } : {}) }),
  }
}

export class SyncSshTransport {
  private readonly hostKeyChallenges = new SyncHostKeyChallenges()
  /** 每对端当前打开的 SSH 会话：手动停止同步时立即关闭通道，等待中的 readFrames 随即返回。 */
  private readonly openSessions = new Map<string, Set<SyncSshSession>>()
  /** 同步数据面的 direct-tcpip 通道；interactive relay 通道不在此表，停止同步不会断开远端会话页。 */
  private readonly openSyncChannels = new Map<string, Set<{ client: Client; stream: ClientChannel }>>()
  /** wss 中继数据面（可选注入）：会话 manifest/entries 优先经 direct-tcpip 通道读取，失败降级 helper。 */
  private relayDataPlane: {
    relayInternal(peerId: string, method: 'GET' | 'POST', path: string, body?: Buffer): Promise<{ status: number; body: Buffer }>
  } | undefined

  constructor(private readonly peerManager: SyncPeerManager) {}

  /** 注入 wss 中继数据面（RemoteRelayService）；index.ts 在两者都就绪后调用。 */
  setRelayDataPlane(relay: NonNullable<SyncSshTransport['relayDataPlane']>): void {
    this.relayDataPlane = relay
  }

  private trackSession(peerId: string, session: SyncSshSession): void {
    const sessions = this.openSessions.get(peerId) ?? new Set<SyncSshSession>()
    sessions.add(session)
    this.openSessions.set(peerId, sessions)
  }

  private untrackSession(peerId: string, session: SyncSshSession): void {
    const sessions = this.openSessions.get(peerId)
    sessions?.delete(session)
    if (sessions !== undefined && sessions.size === 0) this.openSessions.delete(peerId)
  }

  private trackSyncChannel(peerId: string, channel: { client: Client; stream: ClientChannel }): void {
    const channels = this.openSyncChannels.get(peerId) ?? new Set<{ client: Client; stream: ClientChannel }>()
    channels.add(channel)
    this.openSyncChannels.set(peerId, channels)
    const untrack = (): void => {
      channels.delete(channel)
      if (channels.size === 0) this.openSyncChannels.delete(peerId)
    }
    channel.stream.once('close', untrack)
    channel.client.once('close', untrack)
  }

  /** 立即关闭该对端的全部活跃 SSH 会话与 relay 直连通道（幂等）。 */
  stopActiveSessions(peerId: string): number {
    const sessions = this.openSessions.get(peerId)
    let closed = 0
    for (const session of [...(sessions ?? [])]) {
      try {
        session.close()
        closed += 1
      } catch {}
    }
    const channels = this.openSyncChannels.get(peerId)
    for (const channel of [...(channels ?? [])]) {
      try {
        channel.stream.destroy()
        closed += 1
      } catch {}
      try {
        channel.client.end()
      } catch {}
    }
    return closed
  }

  /**
   * 拉取远端超限会话的原始会话文件（session.v4.jsonl.zstd 字节）。
   * 仅经 wss 中继数据面：file 端点由远端 dshb 按 mirror 映射定位文件。
   */
  async fetchSessionFileViaInternal(peerId: string, sessionId: string, remotePath: string): Promise<Buffer> {
    if (this.relayDataPlane === undefined) {
      throw new SyncSshProbeError('helper')
    }
    const { body } = await this.relayDataPlane.relayInternal(peerId, 'POST', '/api/dshb/sync/internal/sessions/file',
      Buffer.from(JSON.stringify({ sessionId, remotePath }), 'utf8'))
    return body
  }

  async probe(peerId: string): Promise<SyncRemoteHandshake> {
    const { peer, session } = await this.openSession(peerId)
    try {
      const handshake = await this.requestHandshake(session, peer.remoteWebPort ?? DEFAULT_REMOTE_WEB_PORT)
      if (handshake.protocolVersion !== SYNC_PROTOCOL_VERSION) throw new SyncSshProbeError('protocol')
      return handshake
    } catch (error) {
      if (
        error instanceof SyncHostKeyChallengeError ||
        error instanceof SyncPeerNotFoundError ||
        error instanceof SyncSshProbeError
      ) {
        throw error
      }
      if (error instanceof SyncProtocolError) throw new SyncSshProbeError('protocol')
      throw new SyncSshProbeError('helper')
    } finally {
      session.close()
    }
  }

  /** 建立 peer 的 SSH 连接（含 host-key 校验与凭据）；调用方负责 client.end()。 */
  private async connectClient(peerId: string): Promise<{ peer: SyncPeer; client: Client }> {
    const { peer, secrets } = await this.peerManager.connectionData(peerId)
    if (peer.authKind === 'password' && !secrets.password) throw new SyncSshProbeError('auth')
    if (peer.authKind === 'key' && !secrets.privateKey) throw new SyncSshProbeError('auth')

    const client = new Client()
    let challenge: SyncHostKeyChallengeError | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false
        const finish = (error?: unknown): void => {
          if (settled) return
          settled = true
          clearTimeout(readyDeadline)
          if (error) reject(error)
          else resolve()
        }

        // ssh2's readyTimeout can be defeated by stalls behind transparent
        // proxies; this deadline guarantees the connect promise settles.
        const readyDeadline = setTimeout(() => {
          const timeout = new Error('Timed out while waiting for SSH handshake')
          ;(timeout as Error & { level?: string }).level = 'client-timeout'
          finish(timeout)
          client.end()
        }, SSH_READY_TIMEOUT_MS * 2)
        client.once('ready', () => finish())
        client.on('error', (error: Error) => finish(challenge ?? error))
        const config = buildSyncSshConnectConfig(peer, secrets, this.hostKeyChallenges, (error) => {
          challenge = error
        })

        try {
          client.connect(config)
        } catch (error) {
          finish(error)
        }
      })
      return { peer, client }
    } catch (error) {
      try {
        client.end()
      } catch {}
      throw error
    }
  }

  /**
   * 打开到远端回环 TCP 目标的 direct-tcpip 通道（元数据同步的远端会话
   * wss 通道用）。通道复用 peer 的 host-key 校验与凭据；调用方负责
   * client.end() 与流销毁。
   */
  async openDirectChannel(
    peerId: string,
    targetHost: string,
    targetPort: number,
    scope: 'sync' | 'interactive' = 'interactive',
  ): Promise<{ peer: SyncPeer; client: Client; stream: ClientChannel }> {
    const { peer, client } = await this.connectClient(peerId)
    try {
      const stream = await new Promise<ClientChannel>((resolve, reject) => {
        const deadline = setTimeout(() => {
          reject(new Error('Timed out while waiting for the direct-tcpip channel'))
          client.end()
        }, SSH_READY_TIMEOUT_MS)
        client.forwardOut('127.0.0.1', 0, targetHost, targetPort, (error, opened) => {
          clearTimeout(deadline)
          if (error) reject(error)
          else resolve(opened!)
        })
      })
      const channel = { peer, client, stream }
      if (scope === 'sync') this.trackSyncChannel(peerId, channel)
      return channel
    } catch (error) {
      try {
        client.end()
      } catch {}
      if (error instanceof SyncHostKeyChallengeError || error instanceof SyncPeerNotFoundError || error instanceof SyncSshProbeError) {
        throw error
      }
      const category = classifySshError(error)
      if (category === 'auth' || category === 'network' || category === 'timeout') throw new SyncSshProbeError(category)
      if (category === 'hostkey') throw new SyncSshProbeError('hostkey')
      throw new SyncSshProbeError('helper')
    }
  }

  async openSession(peerId: string): Promise<{ peer: SyncPeer; session: SyncSshSession }> {
    let sessionOpened = false
    const { peer, client } = await this.connectClient(peerId)
    try {
      const channel = await new Promise<ClientChannel>((resolve, reject) => {
        const execDeadline = setTimeout(() => {
          reject(new Error('Timed out while waiting for the sync helper channel'))
          client.end()
        }, SSH_READY_TIMEOUT_MS)
        client.exec(REMOTE_SYNC_HELPER_COMMAND, (error, opened) => {
          clearTimeout(execDeadline)
          if (error) reject(error)
          else resolve(opened)
        })
      })
      const session = new SyncSshSession(client, channel, () => this.untrackSession(peer.id, session))
      sessionOpened = true
      this.trackSession(peer.id, session)
      return { peer, session }
    } catch (error) {
      if (error instanceof SyncHostKeyChallengeError || error instanceof SyncPeerNotFoundError || error instanceof SyncSshProbeError) {
        throw error
      }
      const category = classifySshError(error)
      if (category === 'auth' || category === 'network' || category === 'timeout') {
        throw new SyncSshProbeError(category)
      }
      if (category === 'hostkey') throw new SyncSshProbeError('hostkey')
      if (error instanceof SyncProtocolError) throw new SyncSshProbeError('protocol')
      throw new SyncSshProbeError('helper')
    } finally {
      if (!sessionOpened) {
        try {
          client.end()
        } catch {}
      }
    }
  }

  async fetchNodeManifest(peerId: string): Promise<SyncRemoteNodeManifest> {
    const value = await this.fetchDataOperation(peerId, 'node-manifest')
    if (!isRecord(value) || value.ok !== true || !isRecord(value.manifest)) throw new SyncSshProbeError('helper')
    const manifest = value.manifest
    if (manifest.protocolVersion !== SYNC_PROTOCOL_VERSION || typeof manifest.instanceId !== 'string' || !Array.isArray(manifest.records)) {
      throw new SyncSshProbeError('protocol')
    }
    const capabilities = value.capabilities === undefined ? undefined : value.capabilities
    if (capabilities !== undefined && (!Array.isArray(capabilities) || !capabilities.every((item) => typeof item === 'string'))) {
      throw new SyncSshProbeError('protocol')
    }
    return { ...manifest, ...(capabilities ? { capabilities } : {}) } as unknown as SyncRemoteNodeManifest
  }

  async applyNodeManifest(
    peerId: string,
    records: SyncNodeManifest['records'],
    sourceName: string,
  ): Promise<SyncNodeApplyResult> {
    const requestBody = Buffer.from(JSON.stringify({ records, sourceName }), 'utf8')
    if (requestBody.length > MAX_SYNC_TRANSFER_BYTES) throw new SyncSshProbeError('protocol')
    const { peer, session } = await this.openSession(peerId)
    try {
      await session.sendControl({
        kind: 'request',
        protocolVersion: SYNC_PROTOCOL_VERSION,
        operation: 'node-apply',
        port: peer.remoteWebPort ?? DEFAULT_REMOTE_WEB_PORT,
      })
      for (let offset = 0, sequence = 0; offset < requestBody.length; offset += MAX_SYNC_DATA_CHUNK_BYTES, sequence += 1) {
        await session.sendData(sequence, requestBody.subarray(offset, Math.min(offset + MAX_SYNC_DATA_CHUNK_BYTES, requestBody.length)))
      }
      await session.sendControl({ kind: 'request-end' })
      session.endInput()

      let response: Record<string, unknown> | undefined
      for await (const frame of session.readFrames()) {
        if (frame.kind !== 'control' || response) throw new SyncProtocolError('unexpected node apply response frame')
        response = frame.value
      }
      if (!response || response.kind === 'error') throw new SyncSshProbeError('helper')
      if (response.kind !== 'response' || response.status !== 200 || response.body === null || typeof response.body !== 'object') {
        throw new SyncSshProbeError('helper')
      }
      const body = response.body as Record<string, unknown>
      if (body.ok !== true || body.result === null || typeof body.result !== 'object') throw new SyncSshProbeError('helper')
      const result = body.result as Record<string, unknown>
      for (const key of ['created', 'updated', 'deleted', 'pendingRemoval', 'skipped'] as const) {
        if (!Number.isSafeInteger(result[key]) || (result[key] as number) < 0) throw new SyncSshProbeError('protocol')
      }
      return result as unknown as SyncNodeApplyResult
    } catch (error) {
      if (error instanceof SyncSshProbeError) throw error
      if (error instanceof SyncProtocolError) throw new SyncSshProbeError('protocol')
      throw new SyncSshProbeError('helper')
    } finally {
      session.close()
    }
  }

  async fetchSessionBundle(peerId: string): Promise<SyncSessionBundle> {
    const value = await this.fetchDataOperation(peerId, 'session-bundle')
    if (!isRecord(value) || value.ok !== true || !isRecord(value.bundle)) throw new SyncSshProbeError('helper')
    const bundle = value.bundle
    if (bundle.protocolVersion !== 1 || typeof bundle.instanceId !== 'string' ||
      !Array.isArray(bundle.entries) || !Array.isArray(bundle.skipped) || typeof bundle.digest !== 'string') {
      throw new SyncSshProbeError('protocol')
    }
    return bundle as unknown as SyncSessionBundle
  }

  async fetchSessionManifest(peerId: string): Promise<SyncSessionManifest> {
    // wss 数据面优先：一次 direct-tcpip 通道代替「SSH 握手 + 远端 helper 进程」。
    if (this.relayDataPlane !== undefined) {
      try {
        const { body } = await this.relayDataPlane.relayInternal(peerId, 'GET', '/api/dshb/sync/internal/sessions/manifest')
        const value = JSON.parse(body.toString('utf8')) as unknown
        if (!isRecord(value) || value.ok !== true || !isRecord(value.manifest)) throw new SyncSshProbeError('helper')
        const manifest = value.manifest
        if (manifest.protocolVersion !== 1 || typeof manifest.instanceId !== 'string' ||
          !Array.isArray(manifest.entries) || !Array.isArray(manifest.skipped) || typeof manifest.digest !== 'string') {
          throw new SyncSshProbeError('protocol')
        }
        return manifest as unknown as SyncSessionManifest
      } catch (error) {
        // 中继层错误（通道不可达/凭据失败等）降级 helper 协议；数据/协议错误照常抛出。
        if (!((error as Error | undefined)?.name === 'RemoteRelayError')) throw error
      }
    }
    const value = await this.fetchDataOperation(peerId, 'session-manifest')
    if (!isRecord(value) || value.ok !== true || !isRecord(value.manifest)) throw new SyncSshProbeError('helper')
    const manifest = value.manifest
    if (manifest.protocolVersion !== 1 || typeof manifest.instanceId !== 'string' ||
      !Array.isArray(manifest.entries) || !Array.isArray(manifest.skipped) || typeof manifest.digest !== 'string') {
      throw new SyncSshProbeError('protocol')
    }
    return manifest as unknown as SyncSessionManifest
  }

  async fetchCatalog(peerId: string): Promise<SyncCatalog> {
    const value = await this.fetchDataOperation(peerId, 'catalog')
    if (!isRecord(value) || value.ok !== true || !isRecord(value.catalog)) throw new SyncSshProbeError('helper')
    try {
      return validateSyncCatalog(value.catalog)
    } catch {
      throw new SyncSshProbeError('protocol')
    }
  }

  /** 取得远端铸造的中继凭据（≤10 分钟签名 cookie），供元数据同步的 wss 通道使用。 */
  async fetchRelayTicket(peerId: string, authority: string): Promise<{ name: string; value: string; maxAgeSeconds: number }> {
    const value = await this.fetchDataOperation(peerId, 'relay-ticket', { authority })
    if (!isRecord(value) || value.ok !== true || !isRecord(value.cookie)) throw new SyncSshProbeError('helper')
    const cookie = value.cookie
    if (typeof cookie.name !== 'string' || !cookie.name.startsWith('dsh-auth-') ||
      typeof cookie.value !== 'string' || cookie.value.length < 8 || cookie.value.length > 4096 ||
      !Number.isSafeInteger(cookie.maxAgeSeconds) || (cookie.maxAgeSeconds as number) < 1 ||
      (cookie.maxAgeSeconds as number) > 600) {
      throw new SyncSshProbeError('protocol')
    }
    return { name: cookie.name, value: cookie.value, maxAgeSeconds: cookie.maxAgeSeconds as number }
  }

  async fetchSessionEntries(
    peerId: string,
    keys: readonly string[],
    manifestDigest: string,
    prefixes: readonly SyncSessionEventPrefix[] = [],
    deferredObjects = false,
  ): Promise<SyncSessionBundle> {
    // wss 数据面优先：POST body 小（keys+digest），响应可达数十 MB（64MB relay 上限内）。
    if (this.relayDataPlane !== undefined) {
      try {
        const { body } = await this.relayDataPlane.relayInternal(peerId, 'POST', '/api/dshb/sync/internal/sessions/entries',
          Buffer.from(JSON.stringify({ keys, manifestDigest, prefixes, deferredObjects }), 'utf8'))
        const value = JSON.parse(body.toString('utf8')) as unknown
        if (!isRecord(value) || value.ok !== true || !isRecord(value.bundle)) throw new SyncSshProbeError('helper')
        const bundle = value.bundle
        if (bundle.protocolVersion !== 1 || typeof bundle.instanceId !== 'string' ||
          !Array.isArray(bundle.entries) || !Array.isArray(bundle.skipped) || typeof bundle.digest !== 'string') {
          throw new SyncSshProbeError('protocol')
        }
        return bundle as unknown as SyncSessionBundle
      } catch (error) {
        if (!((error as Error | undefined)?.name === 'RemoteRelayError')) throw error
      }
    }
    const value = await this.fetchDataOperation(peerId, 'session-entries', { keys, manifestDigest, prefixes, deferredObjects })
    if (!isRecord(value) || value.ok !== true || !isRecord(value.bundle)) throw new SyncSshProbeError('helper')
    const bundle = value.bundle
    if (bundle.protocolVersion !== 1 || typeof bundle.instanceId !== 'string' ||
      !Array.isArray(bundle.entries) || !Array.isArray(bundle.skipped) || typeof bundle.digest !== 'string') {
      throw new SyncSshProbeError('protocol')
    }
    return bundle as unknown as SyncSessionBundle
  }

  async applySessionBundle(peerId: string, bundle: SyncSessionBundle, sourceName: string): Promise<SyncSessionApplyResult> {
    const requestBody = Buffer.from(JSON.stringify({ bundle, sourceName, peerId }), 'utf8')
    if (requestBody.length > MAX_SYNC_TRANSFER_BYTES) throw new SyncSshProbeError('protocol')
    const { peer, session } = await this.openSession(peerId)
    try {
      await session.sendControl({
        kind: 'request',
        protocolVersion: SYNC_PROTOCOL_VERSION,
        operation: 'session-apply',
        port: peer.remoteWebPort ?? DEFAULT_REMOTE_WEB_PORT,
      })
      for (let offset = 0, sequence = 0; offset < requestBody.length; offset += MAX_SYNC_DATA_CHUNK_BYTES, sequence += 1) {
        await session.sendData(sequence, requestBody.subarray(offset, Math.min(offset + MAX_SYNC_DATA_CHUNK_BYTES, requestBody.length)))
      }
      await session.sendControl({ kind: 'request-end' })
      session.endInput()

      let response: Record<string, unknown> | undefined
      for await (const frame of session.readFrames()) {
        if (frame.kind !== 'control' || response) throw new SyncProtocolError('unexpected session apply response frame')
        response = frame.value
      }
      if (!response || response.kind === 'error') throw new SyncSshProbeError('helper')
      if (response.kind === 'response' && response.status === 409 && isRecord(response.body) &&
        response.body.code === 'session-delta-prefix') throw new SyncSessionDeltaPrefixError()
      if (response.kind !== 'response' || response.status !== 200 || response.body === null || typeof response.body !== 'object') {
        throw new SyncSshProbeError('helper')
      }
      const body = response.body as Record<string, unknown>
      if (body.ok !== true || body.result === null || typeof body.result !== 'object') throw new SyncSshProbeError('helper')
      const result = body.result as Record<string, unknown>
      for (const key of ['created', 'updated', 'archived', 'deleted', 'skipped', 'unmapped'] as const) {
        if (!Number.isSafeInteger(result[key]) || (result[key] as number) < 0) throw new SyncSshProbeError('protocol')
      }
      return result as unknown as SyncSessionApplyResult
    } catch (error) {
      if (error instanceof SyncSessionDeltaPrefixError) throw error
      if (error instanceof SyncSshProbeError) throw error
      if (error instanceof SyncProtocolError) throw new SyncSshProbeError('protocol')
      throw new SyncSshProbeError('helper')
    } finally {
      session.close()
    }
  }

  async trustObservedHostKey(peerId: string): Promise<void> {
    const { peer } = await this.peerManager.connectionData(peerId)
    const fingerprint = this.hostKeyChallenges.acceptObserved(peer)
    await this.peerManager.pinHostKey(peerId, fingerprint)
  }

  /**
   * 拉取带外对象流：响应以帧流形式逐块 yield，调用方（收件箱）边收边落盘，
   * 内存 O(单帧)。会话在流结束/出错时关闭（生成器 finally）。
   */
  async *fetchSessionObjects(
    peerId: string,
    objects: readonly SyncSessionObject[],
  ): AsyncGenerator<Uint8Array> {
    const body = Buffer.from(JSON.stringify({ objects: [...objects] }), 'utf8')
    if (body.length > MAX_SYNC_TRANSFER_BYTES) throw new SyncSshProbeError('protocol')
    const { peer, session } = await this.openSession(peerId)
    try {
      await session.sendControl({
        kind: 'request',
        protocolVersion: SYNC_PROTOCOL_VERSION,
        operation: 'session-objects',
        port: peer.remoteWebPort ?? DEFAULT_REMOTE_WEB_PORT,
      })
      for (let offset = 0, sequence = 0; offset < body.length; offset += MAX_SYNC_DATA_CHUNK_BYTES, sequence += 1) {
        await session.sendData(sequence, body.subarray(offset, Math.min(offset + MAX_SYNC_DATA_CHUNK_BYTES, body.length)))
      }
      await session.sendControl({ kind: 'request-end' })
      session.endInput()

      let responseStatus: number | undefined
      let bodyMode: string | undefined
      let responseEnded = false
      let totalBytes = 0
      for await (const frame of session.readFrames()) {
        if (frame.kind === 'control') {
          if (frame.value.kind === 'error') throw new SyncSshProbeError('helper')
          if (frame.value.kind === 'response' && responseStatus === undefined) {
            responseStatus = typeof frame.value.status === 'number' ? frame.value.status : undefined
            bodyMode = typeof frame.value.bodyMode === 'string' ? frame.value.bodyMode : undefined
            continue
          }
          if (frame.value.kind === 'response-end' && responseStatus !== undefined && !responseEnded) {
            responseEnded = true
            continue
          }
          throw new SyncProtocolError('unexpected session-objects control frame')
        }
        if (responseStatus === undefined || bodyMode !== 'data' || responseEnded) {
          throw new SyncProtocolError('unexpected session-objects data frame')
        }
        totalBytes += frame.data.length
        if (totalBytes > MAX_SESSION_OBJECT_STREAM_BYTES) {
          throw new SyncProtocolError('session-objects exceeds object stream limit')
        }
        yield frame.data
      }
      if (responseStatus !== 200 || !responseEnded) throw new SyncSshProbeError('helper')
    } catch (error) {
      if (error instanceof SyncSshProbeError) throw error
      if (error instanceof SyncProtocolError) {
        const probe = new SyncSshProbeError('protocol')
        ;(probe as Error & { detail?: string }).detail = error.message
        throw probe
      }
      throw new SyncSshProbeError('helper')
    } finally {
      session.close()
    }
  }

  /**
   * 推送带外对象流：把帧流按 1MB 分块写入请求体，逐块经 SSH 发送；
   * 对端流式落盘收件箱后返回 JSON 摘要。
   */
  async pushSessionObjects(peerId: string, frames: AsyncIterable<Uint8Array>): Promise<void> {
    const { peer, session } = await this.openSession(peerId)
    try {
      await session.sendControl({
        kind: 'request',
        protocolVersion: SYNC_PROTOCOL_VERSION,
        operation: 'session-objects-push',
        port: peer.remoteWebPort ?? DEFAULT_REMOTE_WEB_PORT,
      })
      let sequence = 0
      let totalBytes = 0
      for await (const chunk of frames) {
        if (!(chunk instanceof Uint8Array)) throw new SyncProtocolError('session-objects-push contains a non-byte chunk')
        const data = Buffer.from(chunk)
        totalBytes += data.byteLength
        if (totalBytes > MAX_SESSION_OBJECT_STREAM_BYTES) {
          throw new SyncProtocolError('session-objects-push exceeds object stream limit')
        }
        for (let offset = 0; offset < data.byteLength; offset += MAX_SYNC_DATA_CHUNK_BYTES, sequence += 1) {
          await session.sendData(sequence, data.subarray(offset, Math.min(offset + MAX_SYNC_DATA_CHUNK_BYTES, data.byteLength)))
        }
      }
      await session.sendControl({ kind: 'request-end' })
      session.endInput()

      let response: Record<string, unknown> | undefined
      for await (const frame of session.readFrames()) {
        if (frame.kind !== 'control' || response !== undefined) throw new SyncProtocolError('unexpected session-objects-push frame')
        if (frame.value.kind === 'error') throw new SyncSshProbeError('helper')
        if (frame.value.kind === 'response') response = frame.value
      }
      if (!response || response.status !== 200) throw new SyncSshProbeError('helper')
    } catch (error) {
      if (error instanceof SyncSshProbeError) throw error
      if (error instanceof SyncProtocolError) {
        const probe = new SyncSshProbeError('protocol')
        ;(probe as Error & { detail?: string }).detail = error.message
        throw probe
      }
      throw new SyncSshProbeError('helper')
    } finally {
      session.close()
    }
  }


  private async fetchDataOperation(
    peerId: string,
    operation: 'node-manifest' | 'session-bundle' | 'session-manifest' | 'session-entries' | 'catalog' | 'relay-ticket',
    requestBody?: Record<string, unknown>,
  ): Promise<unknown> {
    const body = requestBody === undefined ? undefined : Buffer.from(JSON.stringify(requestBody), 'utf8')
    if (body && body.length > MAX_SYNC_TRANSFER_BYTES) throw new SyncSshProbeError('protocol')
    const { peer, session } = await this.openSession(peerId)
    try {
      await session.sendControl({
        kind: 'request',
        protocolVersion: SYNC_PROTOCOL_VERSION,
        operation,
        port: peer.remoteWebPort ?? DEFAULT_REMOTE_WEB_PORT,
      })
      if (body) {
        for (let offset = 0, sequence = 0; offset < body.length; offset += MAX_SYNC_DATA_CHUNK_BYTES, sequence += 1) {
          await session.sendData(sequence, body.subarray(offset, Math.min(offset + MAX_SYNC_DATA_CHUNK_BYTES, body.length)))
        }
        await session.sendControl({ kind: 'request-end' })
      }
      session.endInput()

      let responseStatus: number | undefined
      let bodyMode: string | undefined
      let responseEnded = false
      let totalBytes = 0
      const chunks: Buffer[] = []
      for await (const frame of session.readFrames()) {
        if (frame.kind === 'control') {
          if (frame.value.kind === 'error') throw new SyncSshProbeError('helper')
          if (frame.value.kind === 'response' && responseStatus === undefined) {
            responseStatus = typeof frame.value.status === 'number' ? frame.value.status : undefined
            bodyMode = typeof frame.value.bodyMode === 'string' ? frame.value.bodyMode : undefined
            continue
          }
          if (frame.value.kind === 'response-end' && responseStatus !== undefined && !responseEnded) {
            responseEnded = true
            continue
          }
          throw new SyncProtocolError(`unexpected ${operation} control frame`)
        }
        if (responseStatus === undefined || bodyMode !== 'data' || responseEnded) {
          throw new SyncProtocolError(`unexpected ${operation} data frame`)
        }
        totalBytes += frame.data.length
        if (totalBytes > MAX_SYNC_TRANSFER_BYTES) throw new SyncProtocolError(`${operation} exceeds transfer limit`)
        chunks.push(frame.data)
      }
      if (responseStatus !== 200 || !responseEnded) throw new SyncSshProbeError('helper')
      try {
        return JSON.parse(Buffer.concat(chunks, totalBytes).toString('utf8')) as unknown
      } catch {
        throw new SyncProtocolError(`${operation} response is invalid JSON`)
      }
    } catch (error) {
      if (error instanceof SyncSshProbeError) throw error
      if (error instanceof SyncProtocolError) {
        const probe = new SyncSshProbeError('protocol')
        ;(probe as Error & { detail?: string }).detail = error.message
        throw probe
      }
      throw new SyncSshProbeError('helper')
    } finally {
      session.close()
    }
  }

  private async requestHandshake(session: SyncSshSession, port: number): Promise<SyncRemoteHandshake> {
    await session.sendControl({
      kind: 'request',
      protocolVersion: SYNC_PROTOCOL_VERSION,
      operation: 'handshake',
      port,
    })
    session.endInput()

    let response: Record<string, unknown> | undefined
    for await (const frame of session.readFrames()) {
      if (frame.kind !== 'control' || response) throw new SyncProtocolError('unexpected helper frame')
      response = frame.value
    }
    if (!response) throw new SyncProtocolError('helper returned no handshake response')
    return validateHandshakeResponse(response)
  }
}

function validateHandshakeResponse(value: Record<string, unknown>): SyncRemoteHandshake {
  if (value.kind === 'error') throw new SyncSshProbeError('helper')
  if (value.kind !== 'response' || value.status !== 200 || value.body === null || typeof value.body !== 'object') {
    throw new SyncSshProbeError('helper')
  }
  const body = value.body as Record<string, unknown>
  if (
    typeof body.protocolVersion !== 'number' ||
    typeof body.instanceId !== 'string' ||
    !Array.isArray(body.capabilities) ||
    !body.capabilities.every((capability) => typeof capability === 'string')
  ) {
    throw new SyncSshProbeError('protocol')
  }
  return {
    protocolVersion: body.protocolVersion,
    instanceId: body.instanceId,
    capabilities: body.capabilities,
  }
}

//#region 远端配置探测（SSH 登录后自动发现 DSH_HOME / profile / Web 端口）

export interface SyncRemoteProbeDraft {
  host: string
  port: number
  username: string
  authKind: 'password' | 'key'
}

export interface SyncRemoteProbeProfile {
  name: string
  dshbInstalled: boolean
  home: string
}

export interface SyncRemoteProbeHandshake {
  port: number
  instanceId: string
}

export interface SyncRemoteProbeResult {
  homes: string[]
  profiles: SyncRemoteProbeProfile[]
  /** 握手命中的全部端口（同机多实例时可能有多个；配置端口的命中排最前）。 */
  handshakes: SyncRemoteProbeHandshake[]
  webPort?: number
  instanceId?: string
  processHints: string[]
  hostKeyFingerprint: string
}

export const REMOTE_PROBE_BEGIN_MARKER = 'DSHB_PROBE_BEGIN'
export const REMOTE_PROBE_END_MARKER = 'DSHB_PROBE_END'
const REMOTE_PROBE_TIMEOUT_MS = 12_000
const REMOTE_PROBE_MAX_OUTPUT_BYTES = 256 * 1024

/**
 * 生成远端发现脚本：纯 POSIX sh + 远端 node（DSH 所在机器必然有 node）。
 * 三个动作：① 多候选定位 DSH_HOME（含桌面版常见路径）；② 列出 profiles 及
 * dshb 安装标记；③ 握手探测真实 Web 端口（仅远端回环，桌面版 127.0.0.1:3080
 * 即可命中）。输出以 BEGIN/END 标记包裹，逐行 "key value"。
 */
export function buildRemoteProbeScript(dshHome?: string, preferredWebPort?: number): string {
  const homeOverride = dshHome === undefined ? '' : JSON.stringify(dshHome)
  const homeCandidates = (homeOverride ? ` ${homeOverride}` : '')
    + ' "$DSH_HOME" "$HOME/.dsh" "$HOME/Library/Application Support/dsh"'
    + ' "$HOME/Library/Application Support/DeepSeek Harness"'
  return [
    `echo ${REMOTE_PROBE_BEGIN_MARKER}`,
    `for c in${homeCandidates}; do`,
    '  [ -n "$c" ] && [ -d "$c/profiles" ] && echo "home $c"',
    'done',
    `for c in${homeCandidates}; do`,
    '  [ -n "$c" ] && [ -d "$c/profiles" ] || continue',
    '  for p in "$c"/profiles/*/; do',
    '    [ -d "$p" ] || continue',
    '    b=no; [ -d "${p}node_modules/@artenx/dshb" ] && b=yes',
    '    [ -f "${p}package.json" ] || continue',
    '    echo "profile $(basename "$p") $b $c"',
    '  done',
    'done',
    'ps -eo args= 2>/dev/null | grep -E "dsh .*--profile|--profile .*--port|dsh web" | grep -v grep | head -6',
    `node -e '`
    + 'const http=require("http"),fs=require("fs");'
    + 'const seed=process.argv.slice(1).map(Number).filter(Number.isInteger);'
    + 'const ports=new Set(seed);'
    // Linux：把宿主全部 TCP 监听端口纳入候选（docker 映射场景 127.0.0.1:13080 之类
    // 无法从进程参数推断）。macOS 无 /proc，静默跳过、由静态候选兜底。
    + 'for(const f of ["/proc/net/tcp","/proc/net/tcp6"]){'
    + 'try{const t=fs.readFileSync(f,"utf8");'
    + 'for(const line of t.split("\\n").slice(1)){'
    + 'const c=line.trim().split(/\\s+/);'
    + 'if(c[3]==="0A"){const p=parseInt((c[1]||"").split(":")[1],16);'
    + 'if(p>=1024&&p<=65535)ports.add(p)}}}catch(e){}}'
    + 'const list=[...ports];'
    // 已保存的对端配置端口最先探测，静态候选次之，宿主全量监听最后；
    // 本机回环 ECONNREFUSED 立即返回，仅挂起连接吃满 700ms 超时，4 路并发控制最坏耗时。
    + 'const preferred=' + (preferredWebPort !== undefined ? String(preferredWebPort) : 'null') + ';'
    + 'const rank=p=>p===preferred?0:(seed.includes(p)?1:2);'
    + 'list.sort((a,b)=>rank(a)-rank(b));'
    + 'let i=0;let active=0;'
    + 'function done(){active--;if(i>=list.length&&active===0)process.exit(0);probe()}'
    + 'function probe(){'
    + 'while(i<list.length&&active<4){'
    + 'const port=list[i++];'
    + 'let settled=false;'
    + 'function finish(){if(settled)return;settled=true;done()}'
    + 'const req=http.get({host:"127.0.0.1",port,path:"/api/dshb/sync/internal/handshake",timeout:700},res=>{'
    + 'let body="";res.on("data",c=>body+=c);res.on("end",()=>{'
    + 'try{const j=JSON.parse(body);if(j&&j.ok===true&&typeof j.instanceId==="string")'
    + '{console.log("handshake "+port+" "+j.instanceId)}}catch(e){}finish()})});'
    + 'req.on("timeout",()=>{req.destroy();finish()});'
    + 'req.on("error",()=>finish());'
    + 'active++}'
    + '}'
    + 'probe()'
    + "' "
    + (preferredWebPort !== undefined ? ` ${preferredWebPort}` : '')
    + ' 3080 8080 3079 3204 3206 3207 9080'
    // docker 端口映射（docker-proxy -host-port 13080）与裸 dsh --port 均纳入。
    + ` $(ps -eo args= 2>/dev/null | grep -oE "(--port|-host-port) [0-9]+" | awk '{print $2}' | head -8)`,
    `echo ${REMOTE_PROBE_END_MARKER}`,
  ].join('\n')
}

/** 解析探测输出：仅在 BEGIN/END 标记之间取行，容忍未知行。 */
export function parseRemoteProbeOutput(output: string, hostKeyFingerprint: string, preferredWebPort?: number): SyncRemoteProbeResult {
  const begin = output.indexOf(REMOTE_PROBE_BEGIN_MARKER)
  const end = output.indexOf(REMOTE_PROBE_END_MARKER)
  if (begin < 0 || end < begin) throw new SyncSshProbeError('helper')
  const lines = output.slice(begin + REMOTE_PROBE_BEGIN_MARKER.length, end).split('\n')
    .map((line) => line.trim()).filter(Boolean)
  const result: SyncRemoteProbeResult = { homes: [], profiles: [], handshakes: [], processHints: [], hostKeyFingerprint }
  for (const line of lines) {
    const [head, ...rest] = line.split(/\s+/)
    const value = rest.join(' ')
    if (head === 'home' && value) result.homes.push(value)
    else if (head === 'profile' && rest.length >= 3) {
      const [name, dshb, home] = rest
      result.profiles.push({ name, dshbInstalled: dshb === 'yes', home })
    } else if (head === 'handshake' && rest.length >= 2) {
      const port = Number(rest[0])
      if (Number.isInteger(port) && port >= 1 && port <= 65535
        && !result.handshakes.some((hit) => hit.port === port)) {
        result.handshakes.push({ port, instanceId: rest[1] })
      }
    } else if (line && !line.startsWith('home ') && !line.startsWith('profile ') && !line.startsWith('handshake ')) {
      result.processHints.push(line)
    }
  }
  result.homes = [...new Set(result.homes)]
  result.profiles = result.profiles.filter((profile, index, all) =>
    all.findIndex((candidate) => candidate.name === profile.name && candidate.home === profile.home) === index)
  // 首选端口（已保存对端的配置值）的命中作为自动回填值；其余命中仅提示。
  const preferred = result.handshakes.find((hit) => hit.port === preferredWebPort)
    ?? result.handshakes[0]
  if (preferred) {
    result.webPort = preferred.port
    result.instanceId = preferred.instanceId
  }
  return result
}

export class SyncRemoteProbe {
  /** 探测远端：SSH 登录 + 单次 exec 发现脚本；主机密钥自动接受（只读发现，指纹随结果返回）。 */
  async probeRemote(draft: SyncRemoteProbeDraft, secrets: SyncPeerSecrets, preferredWebPort?: number): Promise<SyncRemoteProbeResult> {
    if (draft.authKind === 'password' && !secrets.password) throw new SyncSshProbeError('auth')
    if (draft.authKind === 'key' && !secrets.privateKey) throw new SyncSshProbeError('auth')
    let fingerprint = ''
    const client = new Client()
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false
        const finish = (error?: unknown): void => {
          if (settled) return
          settled = true
          clearTimeout(deadline)
          if (error) reject(error)
          else resolve()
        }
        const deadline = setTimeout(() => {
          const timeout = new Error('Timed out while waiting for SSH handshake')
          ;(timeout as Error & { level?: string }).level = 'client-timeout'
          finish(timeout)
          client.end()
        }, SSH_READY_TIMEOUT_MS)
        client.once('ready', () => finish())
        client.on('error', (error: Error) => finish(error))
        const config: ConnectConfig = {
          host: draft.host,
          port: draft.port,
          username: draft.username,
          hostHash: 'sha256',
          readyTimeout: SSH_READY_TIMEOUT_MS,
          // 只读探测：自动接受指纹并记录，随结果返回供 UI 展示；
          // 保存对端后的真实同步仍走 run/trust-host-key 的显式信任流程。
          hostVerifier: (sha256Hex: string): boolean => {
            fingerprint = sha256Hex
            return true
          },
          ...(draft.authKind === 'password'
            ? { password: secrets.password }
            : { privateKey: secrets.privateKey, ...(secrets.passphrase ? { passphrase: secrets.passphrase } : {}) }),
        }
        try {
          client.connect(config)
        } catch (error) {
          finish(error)
        }
      })
      const stdout = await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = []
        let size = 0
        let settled = false
        const finish = (error?: unknown, text?: string): void => {
          if (settled) return
          settled = true
          clearTimeout(deadline)
          if (error) reject(error)
          else resolve(text ?? '')
        }
        const deadline = setTimeout(() => finish(new Error('Timed out while waiting for the remote probe script')), REMOTE_PROBE_TIMEOUT_MS)
        client.exec(buildRemoteProbeScript(undefined, preferredWebPort), (error, channel) => {
          if (error) { finish(error); return }
          channel.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > REMOTE_PROBE_MAX_OUTPUT_BYTES) { finish(new Error('remote probe output exceeds size limit')); return }
            chunks.push(chunk)
          })
          channel.on('error', (error: Error) => finish(error))
          channel.on('close', (code: number | null) => {
            const text = Buffer.concat(chunks).toString('utf8')
            if (code !== 0 && !text.includes(REMOTE_PROBE_END_MARKER)) finish(new Error(`remote probe script exited with ${code}`))
            else finish(undefined, text)
          })
          channel.stderr.resume()
        })
      })
      return parseRemoteProbeOutput(stdout, fingerprint, preferredWebPort)
    } catch (error) {
      if (error instanceof SyncSshProbeError) throw error
      const category = classifySshError(error)
      if (category === 'auth' || category === 'network' || category === 'timeout') throw new SyncSshProbeError(category)
      if (category === 'hostkey') throw new SyncSshProbeError('hostkey')
      throw new SyncSshProbeError('helper')
    } finally {
      try {
        client.end()
      } catch {}
    }
  }
}
