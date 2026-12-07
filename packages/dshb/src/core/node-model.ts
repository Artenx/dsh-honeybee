import type { NodeDocker, NodeJumpHop, NodeProfile, NodeSsh, NodeSshAuth, NodeType } from './node-registry.js'

export type NodeConnection = { kind: 'local' } | ({ kind: 'ssh' } & NodeSsh)
export type NodeRuntime = { kind: 'host' } | ({ kind: 'docker' } & NodeDocker)

export interface NodeTwoAxisProfile {
  id: string
  name: string
  connection: NodeConnection
  runtime: NodeRuntime
  createdAt: string
  updatedAt: string
}

export class NodeModelError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NodeModelError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new NodeModelError(`invalid node ${field}`)
  }
  return value
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length > 64 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new NodeModelError(`invalid node ${field}`)
  }
  return value
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined
  return text(value, field, max)
}

function port(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 65535) {
    throw new NodeModelError(`invalid node ${field}`)
  }
  return value
}

function validateAuth(value: unknown): NodeSshAuth {
  if (!isRecord(value) || (value.kind !== 'password' && value.kind !== 'key' && value.kind !== 'agent')) {
    throw new NodeModelError('invalid node ssh auth')
  }
  return {
    kind: value.kind,
    ...(value.keyPath === undefined ? {} : { keyPath: optionalText(value.keyPath, 'ssh auth keyPath', 4096) }),
  } as NodeSshAuth
}

function validateJump(value: unknown): NodeJumpHop[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 8) throw new NodeModelError('invalid node ssh jump')
  return value.map((item) => {
    if (!isRecord(item)) throw new NodeModelError('invalid node ssh jump')
    return {
      host: text(item.host, 'ssh jump host', 255),
      ...(item.port === undefined ? {} : { port: port(item.port, 'ssh jump port') }),
      ...(item.username === undefined ? {} : { username: optionalText(item.username, 'ssh jump username', 128) }),
      ...(item.keyPath === undefined ? {} : { keyPath: optionalText(item.keyPath, 'ssh jump keyPath', 4096) }),
    }
  })
}

function validateSsh(value: unknown): NodeSsh {
  if (!isRecord(value)) throw new NodeModelError('invalid node ssh connection')
  return {
    host: text(value.host, 'ssh host', 255),
    port: port(value.port, 'ssh port'),
    username: text(value.username, 'ssh username', 128),
    auth: validateAuth(value.auth),
    ...(value.jump === undefined ? {} : { jump: validateJump(value.jump) }),
    ...(value.hostKeyFingerprint === undefined
      ? {}
      : { hostKeyFingerprint: optionalText(value.hostKeyFingerprint, 'ssh host-key fingerprint', 512) }),
  }
}

function validateDocker(value: unknown): NodeDocker {
  if (!isRecord(value) || (value.mode !== 'existing' && value.mode !== 'managed')) {
    throw new NodeModelError('invalid node docker runtime')
  }
  const resources = value.resources
  if (resources !== undefined && !isRecord(resources)) throw new NodeModelError('invalid node docker resources')
  const cpus = resources?.cpus
  const memoryMB = resources?.memoryMB
  if (cpus !== undefined && (typeof cpus !== 'number' || !Number.isFinite(cpus) || cpus <= 0)) {
    throw new NodeModelError('invalid node docker cpus')
  }
  if (memoryMB !== undefined && (typeof memoryMB !== 'number' || !Number.isFinite(memoryMB) || memoryMB <= 0)) {
    throw new NodeModelError('invalid node memory')
  }
  if (value.restart !== undefined && value.restart !== 'no' && value.restart !== 'always' && value.restart !== 'unless-stopped' && value.restart !== 'on-failure') {
    throw new NodeModelError('invalid node docker restart policy')
  }
  return {
    mode: value.mode,
    ...(value.containerId === undefined ? {} : { containerId: optionalText(value.containerId, 'docker containerId', 512) }),
    ...(value.image === undefined ? {} : { image: optionalText(value.image, 'docker image', 4096) }),
    ...(resources === undefined ? {} : {
      resources: {
        ...(cpus === undefined ? {} : { cpus }),
        ...(memoryMB === undefined ? {} : { memoryMB }),
      },
    }),
    ...(value.restart === undefined ? {} : { restart: value.restart }),
  }
}

function validateConnection(value: unknown): NodeConnection {
  if (!isRecord(value)) throw new NodeModelError('invalid node connection')
  if (value.kind === 'local') return { kind: 'local' }
  if (value.kind === 'ssh') return { kind: 'ssh', ...validateSsh(value) }
  throw new NodeModelError('invalid node connection kind')
}

function validateRuntime(value: unknown): NodeRuntime {
  if (!isRecord(value)) throw new NodeModelError('invalid node runtime')
  if (value.kind === 'host') return { kind: 'host' }
  if (value.kind === 'docker') return { kind: 'docker', ...validateDocker(value) }
  throw new NodeModelError('invalid node runtime kind')
}

function validateLegacyType(value: unknown): NodeType {
  if (value === 'local-host' || value === 'local-docker' || value === 'remote-ssh' || value === 'remote-docker') return value
  throw new NodeModelError('invalid legacy node type')
}

export function nodeTypeOf(connection: NodeConnection, runtime: NodeRuntime): NodeType {
  if (connection.kind === 'local') return runtime.kind === 'docker' ? 'local-docker' : 'local-host'
  return runtime.kind === 'docker' ? 'remote-docker' : 'remote-ssh'
}

export function isRemoteNode(profile: Pick<NodeTwoAxisProfile, 'connection'>): boolean {
  return profile.connection.kind === 'ssh'
}

export function isDockerNode(profile: Pick<NodeTwoAxisProfile, 'runtime'>): boolean {
  return profile.runtime.kind === 'docker'
}

function sshFields(connection: Extract<NodeConnection, { kind: 'ssh' }>): NodeSsh {
  return {
    host: connection.host,
    port: connection.port,
    username: connection.username,
    auth: connection.auth,
    ...(connection.jump === undefined ? {} : { jump: connection.jump }),
    ...(connection.hostKeyFingerprint === undefined ? {} : { hostKeyFingerprint: connection.hostKeyFingerprint }),
  }
}

function dockerFields(runtime: Extract<NodeRuntime, { kind: 'docker' }>): NodeDocker {
  return {
    mode: runtime.mode,
    ...(runtime.containerId === undefined ? {} : { containerId: runtime.containerId }),
    ...(runtime.image === undefined ? {} : { image: runtime.image }),
    ...(runtime.resources === undefined ? {} : { resources: runtime.resources }),
    ...(runtime.restart === undefined ? {} : { restart: runtime.restart }),
  }
}

export function legacyNodeFields(profile: NodeTwoAxisProfile): Pick<NodeProfile, 'type' | 'ssh' | 'docker'> {
  return {
    type: nodeTypeOf(profile.connection, profile.runtime),
    ...(profile.connection.kind === 'ssh' ? { ssh: sshFields(profile.connection) } : {}),
    ...(profile.runtime.kind === 'docker' ? { docker: dockerFields(profile.runtime) } : {}),
  }
}

export function fromLegacyNode(node: NodeProfile): NodeTwoAxisProfile {
  const type = validateLegacyType(node.type)
  const connection: NodeConnection = type === 'local-host' || type === 'local-docker'
    ? { kind: 'local' }
    : node.ssh === undefined
      ? (() => { throw new NodeModelError('legacy remote node is missing ssh configuration') })()
      : { kind: 'ssh', ...validateSsh(node.ssh) }
  const runtime: NodeRuntime = type === 'local-host' || type === 'remote-ssh'
    ? { kind: 'host' }
    : node.docker === undefined
      ? (() => { throw new NodeModelError('legacy docker node is missing docker configuration') })()
      : { kind: 'docker', ...validateDocker(node.docker) }
  return {
    id: text(node.id, 'id', 128),
    name: text(node.name, 'name', 128),
    connection,
    runtime,
    createdAt: timestamp(node.createdAt, 'createdAt'),
    updatedAt: timestamp(node.updatedAt, 'updatedAt'),
  }
}

export function normalizeNodeProfile(value: unknown): NodeTwoAxisProfile {
  if (!isRecord(value)) throw new NodeModelError('invalid node profile')
  const hasTwoAxis = value.connection !== undefined || value.runtime !== undefined
  const hasLegacy = value.type !== undefined || value.ssh !== undefined || value.docker !== undefined
  if (hasTwoAxis && hasLegacy) {
    throw new NodeModelError('node profile cannot mix legacy and two-axis fields')
  }
  if (hasTwoAxis) {
    if (value.connection === undefined || value.runtime === undefined) {
      throw new NodeModelError('node profile requires connection and runtime')
    }
    return {
      id: text(value.id, 'id', 128),
      name: text(value.name, 'name', 128),
      connection: validateConnection(value.connection),
      runtime: validateRuntime(value.runtime),
      createdAt: timestamp(value.createdAt, 'createdAt'),
      updatedAt: timestamp(value.updatedAt, 'updatedAt'),
    }
  }
  return fromLegacyNode({
    id: text(value.id, 'id', 128),
    name: text(value.name, 'name', 128),
    type: validateLegacyType(value.type),
    ssh: value.ssh as NodeSsh | undefined,
    docker: value.docker as NodeDocker | undefined,
    createdAt: timestamp(value.createdAt, 'createdAt'),
    updatedAt: timestamp(value.updatedAt, 'updatedAt'),
  } as NodeProfile)
}
