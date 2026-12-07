import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { credentialKey, type CredentialKey } from '@deepseek-ai/dsh-credentials'
import type { Context } from '@deepseek-ai/cordis'
import {
  fromLegacyNode,
  isRemoteNode,
  legacyNodeFields,
  normalizeNodeProfile,
  nodeTypeOf,
  type NodeConnection,
  type NodeRuntime,
  type NodeTwoAxisProfile,
} from './node-model.js'

export type NodeType = 'local-host' | 'local-docker' | 'remote-ssh' | 'remote-docker'

export interface NodeSshAuth {
  kind: 'password' | 'key' | 'agent'
  keyPath?: string
}

export interface NodeJumpHop {
  host: string
  port?: number
  username?: string
  keyPath?: string
}

export interface NodeSsh {
  host: string
  port: number
  username: string
  auth: NodeSshAuth
  jump?: NodeJumpHop[]
  hostKeyFingerprint?: string
}

export interface NodeDocker {
  mode: 'existing' | 'managed'
  containerId?: string
  image?: string
  resources?: { cpus?: number; memoryMB?: number }
  restart?: 'no' | 'always' | 'unless-stopped' | 'on-failure'
}

export interface NodeProfile {
  id: string
  name: string
  type: NodeType
  ssh?: NodeSsh
  docker?: NodeDocker
  createdAt: string
  updatedAt: string
}

export interface NodeSecrets {
  password?: string
  privateKey?: string
  passphrase?: string
}

export interface NodeStatus {
  reachable?: boolean
  lastCheckedAt?: string
  error?: string
}

export interface NodeTestReport {
  ok: boolean
  reachable?: boolean
  error?: string
  category?: string
}

export interface NodeCreateInput {
  name: string
  type?: NodeType
  connection?: NodeConnection
  runtime?: NodeRuntime
  ssh?: Omit<NodeSsh, 'hostKeyFingerprint'> & { hostKeyFingerprint?: string }
  docker?: NodeDocker
  secrets?: NodeSecrets
}

export interface NodeUpdateInput {
  name?: string
  connection?: NodeConnection
  runtime?: NodeRuntime
  ssh?: Partial<Omit<NodeSsh, 'hostKeyFingerprint'>>
  docker?: Partial<NodeDocker>
  secrets?: NodeSecrets
}

export interface CredentialLike {
  readRecord(key: CredentialKey): Promise<unknown>
  modifyRecord(key: CredentialKey, mutate: (current: unknown) => Promise<unknown>): Promise<unknown>
  deleteRecord(key: CredentialKey): Promise<void>
}

function newId(): string {
  return `n${randomBytes(6).toString('hex')}`
}

export function slugifyName(name: string): string {
  return name.trim().slice(0, 64) || 'node'
}

function isLowerHyphenatedId(value: string): boolean {
  return /^[a-z][a-z0-9-]*$/.test(value)
}

function sameName(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest()
  const hb = createHash('sha256').update(b).digest()
  return timingSafeEqual(ha, hb)
}

export function dshHome(): string {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

function join(...parts: string[]): string {
  return parts.join('/')
}

const LOCAL_NODE_ID = 'local'

export class NodeRegistry {
  private profiles: NodeTwoAxisProfile[] = []
  private loaded = false
  private readonly statuses = new Map<string, NodeStatus>()

  constructor(private readonly ctx: Context) {}

  private get creds(): CredentialLike {
    return this.ctx.credentials as unknown as CredentialLike
  }

  private file(): string {
    return `${dshHome()}/dshb/nodes.json`
  }

  private load(): void {
    if (this.loaded) return
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.file(), 'utf8'))
    } catch {
      this.profiles = []
      this.loaded = true
      this.ensureLocalHost()
      return
    }
    if (!Array.isArray(parsed)) throw new Error('nodes.json must contain an array')
    this.profiles = parsed.map(normalizeNodeProfile)
    this.loaded = true
    this.ensureLocalHost()
  }

  private ensureLocalHost(): void {
    const existing = this.profiles.find((p) => p.id === LOCAL_NODE_ID)
    if (existing) {
      const isLocalHost = nodeTypeOf(existing.connection, existing.runtime) === 'local-host'
      const changed = existing.name !== '默认环境' || !isLocalHost
      if (changed) {
        existing.name = '默认环境'
        existing.connection = { kind: 'local' }
        existing.runtime = { kind: 'host' }
        existing.updatedAt = new Date().toISOString()
        this.save()
      }
      return
    }
    const now = new Date().toISOString()
    this.profiles.unshift({
      id: LOCAL_NODE_ID,
      name: '默认环境',
      connection: { kind: 'local' },
      runtime: { kind: 'host' },
      createdAt: now,
      updatedAt: now,
    })
    this.save()
  }

  private toLegacyView(profile: NodeTwoAxisProfile): NodeProfile {
    return {
      id: profile.id,
      name: profile.name,
      ...legacyNodeFields(profile),
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt,
    }
  }

  private fromInput(input: NodeCreateInput, id: string, name: string, createdAt: string, updatedAt: string): NodeTwoAxisProfile {
    const hasTwoAxis = input.connection !== undefined || input.runtime !== undefined
    const hasLegacy = input.type !== undefined || input.ssh !== undefined || input.docker !== undefined
    if (hasTwoAxis && hasLegacy) throw new Error('node input cannot mix connection/runtime with type/ssh/docker')
    if (hasTwoAxis) {
      if (input.connection === undefined || input.runtime === undefined) {
        throw new Error('node input requires connection and runtime')
      }
      return normalizeNodeProfile({
        id,
        name,
        connection: input.connection,
        runtime: input.runtime,
        createdAt,
        updatedAt,
      })
    }
    return normalizeNodeProfile({
      id,
      name,
      type: input.type,
      ssh: input.ssh as NodeSsh | undefined,
      docker: input.docker,
      createdAt,
      updatedAt,
    })
  }

  private save(): void {
    const file = this.file()
    const dir = file.slice(0, file.lastIndexOf('/'))
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(this.profiles, null, 2), { mode: 0o600 })
    renameSync(tmp, file)
    chmodSync(file, 0o600)
  }

  list(): NodeProfile[] {
    this.load()
    return this.profiles.map((p) => this.toLegacyView(p))
  }

  listModels(): NodeTwoAxisProfile[] {
    this.load()
    return this.profiles.map((p) => structuredClone(p))
  }

  get(id: string): NodeProfile | undefined {
    this.load()
    const found = this.profiles.find((p) => p.id === id)
    return found ? this.toLegacyView(found) : undefined
  }

  getModel(id: string): NodeTwoAxisProfile | undefined {
    this.load()
    const found = this.profiles.find((p) => p.id === id)
    return found ? structuredClone(found) : undefined
  }

  async hasSecret(id: string): Promise<{ hasPassword: boolean; hasKey: boolean; hasPassphrase: boolean }> {
    const key = this.credKey(id)
    if (!key) return { hasPassword: false, hasKey: false, hasPassphrase: false }
    const record = (await this.creds.readRecord(key)) as { payload?: NodeSecrets } | undefined
    const payload = record?.payload
    return {
      hasPassword: Boolean(payload?.password),
      hasKey: Boolean(payload?.privateKey),
      hasPassphrase: Boolean(payload?.passphrase),
    }
  }

  async getSecrets(id: string): Promise<NodeSecrets | undefined> {
    const key = this.credKey(id)
    if (!key) return undefined
    const record = (await this.creds.readRecord(key)) as { payload?: NodeSecrets } | undefined
    return record?.payload
  }

  async create(input: NodeCreateInput): Promise<NodeProfile> {
    return this.createProfile(input, false)
  }

  async createImported(input: NodeCreateInput, preferredId?: string): Promise<NodeProfile> {
    if (input.type === 'local-host' || input.type === 'local-docker' || input.connection?.kind === 'local') {
      throw new Error('sync imports only support remote nodes')
    }
    return this.createProfile(input, true, preferredId)
  }

  private async createProfile(input: NodeCreateInput, allowDuplicateName: boolean, preferredId?: string): Promise<NodeProfile> {
    this.load()
    const name = slugifyName(input.name)
    if (!allowDuplicateName && this.profiles.some((p) => sameName(p.name, name))) {
      throw new Error(`node name "${name}" already exists`)
    }
    const id = preferredId ?? newId()
    if (!isLowerHyphenatedId(id)) throw new Error('internal: invalid generated id')
    if (this.profiles.some((profile) => profile.id === id)) throw new Error(`node ${id} already exists`)
    const now = new Date().toISOString()
    const profile = this.fromInput(input, id, name, now, now)
    if (input.secrets && (input.secrets.password || input.secrets.privateKey || input.secrets.passphrase)) {
      await this.writeSecrets(id, input.secrets)
    }
    this.profiles.push(profile)
    this.save()
    return this.toLegacyView(profile)
  }

  async updateImported(id: string, input: NodeCreateInput): Promise<NodeProfile> {
    if (id === LOCAL_NODE_ID || input.type === 'local-host' || input.type === 'local-docker' || input.connection?.kind === 'local') {
      throw new Error('sync imports only support remote nodes')
    }
    this.load()
    const idx = this.profiles.findIndex((profile) => profile.id === id)
    if (idx < 0) throw new Error(`node ${id} not found`)
    const current = this.profiles[idx]
    const next = this.fromInput(input, id, slugifyName(input.name), current.createdAt, new Date().toISOString())
    if (input.secrets && (input.secrets.password || input.secrets.privateKey || input.secrets.passphrase)) {
      await this.writeSecrets(id, input.secrets)
    }
    this.profiles[idx] = next
    this.statuses.delete(id)
    this.save()
    return this.toLegacyView(next)
  }

  async update(id: string, input: NodeUpdateInput): Promise<NodeProfile> {
    this.load()
    const idx = this.profiles.findIndex((p) => p.id === id)
    if (idx < 0) throw new Error(`node ${id} not found`)
    const current = this.profiles[idx]
    const name = input.name !== undefined ? slugifyName(input.name) : current.name
    const updatedAt = new Date().toISOString()
    const hasTwoAxis = input.connection !== undefined || input.runtime !== undefined
    if (hasTwoAxis && (input.ssh !== undefined || input.docker !== undefined)) {
      throw new Error('node update cannot mix connection/runtime with ssh/docker')
    }
    if (id === LOCAL_NODE_ID && hasTwoAxis) {
      const connection = input.connection ?? current.connection
      const runtime = input.runtime ?? current.runtime
      if (connection.kind !== 'local' || runtime.kind !== 'host') {
        throw new Error('默认环境节点不可修改连接方式或运行环境')
      }
    }
    let next: NodeTwoAxisProfile
    if (hasTwoAxis) {
      next = normalizeNodeProfile({
        id,
        name,
        connection: input.connection ?? current.connection,
        runtime: input.runtime ?? current.runtime,
        createdAt: current.createdAt,
        updatedAt,
      })
    } else {
      const view = this.toLegacyView(current)
      next = fromLegacyNode({
        id,
        name,
        type: view.type,
        ssh: input.ssh ? { ...view.ssh, ...input.ssh } as NodeSsh : view.ssh,
        docker: input.docker ? { ...view.docker, ...input.docker } as NodeDocker : view.docker,
        createdAt: current.createdAt,
        updatedAt,
      })
    }
    this.profiles[idx] = next
    if (input.secrets && (input.secrets.password || input.secrets.privateKey || input.secrets.passphrase)) {
      await this.writeSecrets(id, input.secrets)
    }
    this.save()
    return this.toLegacyView(next)
  }

  async remove(id: string): Promise<void> {
    if (id === LOCAL_NODE_ID) throw new Error('默认环境节点不可删除')
    this.load()
    const idx = this.profiles.findIndex((p) => p.id === id)
    if (idx < 0) return
    this.profiles.splice(idx, 1)
    this.statuses.delete(id)
    this.save()
    const key = this.credKey(id)
    if (key) await this.creds.deleteRecord(key)
  }

  async removeImported(id: string): Promise<void> {
    if (id === LOCAL_NODE_ID) throw new Error('默认环境节点不可删除')
    this.load()
    const idx = this.profiles.findIndex((p) => p.id === id)
    if (idx >= 0) {
      this.profiles.splice(idx, 1)
      this.save()
    }
    this.statuses.delete(id)
    const key = this.credKey(id)
    if (key) await this.creds.deleteRecord(key)
  }

  status(id: string): NodeStatus {
    return this.statuses.get(id) ?? {}
  }

  setStatus(id: string, status: NodeStatus): void {
    this.statuses.set(id, status)
  }

  private credKey(id: string): CredentialKey | undefined {
    try {
      return credentialKey('dshb-core', id)
    } catch {
      return undefined
    }
  }

  private async writeSecrets(id: string, secrets: NodeSecrets): Promise<void> {
    const key = this.credKey(id)
    if (!key) throw new Error('credentials service unavailable')
    await this.creds.modifyRecord(key, async () => ({
      kind: 'grant' as const,
      payload: { ...secrets },
    }))
  }
}
