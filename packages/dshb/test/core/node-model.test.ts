import { describe, expect, it } from 'vitest'
import {
  fromLegacyNode,
  isDockerNode,
  isRemoteNode,
  legacyNodeFields,
  NodeModelError,
  nodeTypeOf,
  normalizeNodeProfile,
  type NodeConnection,
  type NodeRuntime,
  type NodeTwoAxisProfile,
} from '../../src/core/node-model.js'
import type { NodeProfile } from '../../src/core/node-registry.js'

const ssh = {
  host: 'remote.example.com',
  port: 22,
  username: 'sync',
  auth: { kind: 'key' as const, keyPath: '~/.ssh/id_ed25519' },
  jump: [{ host: 'jump.example.com', port: 22, username: 'jump' }],
  hostKeyFingerprint: 'SHA256:abc',
}

const docker = {
  mode: 'managed' as const,
  containerId: 'container-1',
  image: 'alpine:latest',
  resources: { cpus: 2, memoryMB: 512 },
  restart: 'always' as const,
}

function legacy(type: NodeProfile['type'], overrides: Partial<NodeProfile> = {}): NodeProfile {
  return {
    id: 'node-a',
    name: 'Node A',
    type,
    ...(type === 'remote-ssh' || type === 'remote-docker' ? { ssh } : {}),
    ...(type === 'local-docker' || type === 'remote-docker' ? { docker } : {}),
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  }
}

function twoAxis(connection: NodeConnection, runtime: NodeRuntime): NodeTwoAxisProfile {
  return {
    id: 'node-a',
    name: 'Node A',
    connection,
    runtime,
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
  }
}

describe('node two-axis model', () => {
  it('derives all four legacy types from connection and runtime', () => {
    expect(nodeTypeOf({ kind: 'local' }, { kind: 'host' })).toBe('local-host')
    expect(nodeTypeOf({ kind: 'local' }, { kind: 'docker', ...docker })).toBe('local-docker')
    expect(nodeTypeOf({ kind: 'ssh', ...ssh }, { kind: 'host' })).toBe('remote-ssh')
    expect(nodeTypeOf({ kind: 'ssh', ...ssh }, { kind: 'docker', ...docker })).toBe('remote-docker')
  })

  it('reports sync eligibility and docker runtime independently', () => {
    expect(isRemoteNode(twoAxis({ kind: 'local' }, { kind: 'host' }))).toBe(false)
    expect(isRemoteNode(twoAxis({ kind: 'ssh', ...ssh }, { kind: 'host' }))).toBe(true)
    expect(isDockerNode(twoAxis({ kind: 'local' }, { kind: 'host' }))).toBe(false)
    expect(isDockerNode(twoAxis({ kind: 'local' }, { kind: 'docker', ...docker }))).toBe(true)
  })

  it('normalizes legacy profiles and preserves connection/runtime fields', () => {
    const localHost = normalizeNodeProfile(legacy('local-host'))
    expect(localHost.connection).toEqual({ kind: 'local' })
    expect(localHost.runtime).toEqual({ kind: 'host' })
    expect(localHost.id).toBe('node-a')

    const remoteDocker = normalizeNodeProfile(legacy('remote-docker'))
    expect(remoteDocker.connection).toMatchObject({ kind: 'ssh', ...ssh })
    expect(remoteDocker.runtime).toMatchObject({ kind: 'docker', ...docker })
  })

  it('round-trips legacy fields without losing ssh or docker configuration', () => {
    const remoteDocker = fromLegacyNode(legacy('remote-docker'))
    expect(legacyNodeFields(remoteDocker)).toEqual({
      type: 'remote-docker',
      ssh,
      docker,
    })
    expect(nodeTypeOf(remoteDocker.connection, remoteDocker.runtime)).toBe('remote-docker')
  })

  it('accepts two-axis profiles and rejects mixed legacy fields', () => {
    const profile = twoAxis({ kind: 'ssh', ...ssh }, { kind: 'docker', ...docker })
    expect(normalizeNodeProfile(profile)).toEqual(profile)
    expect(() => normalizeNodeProfile({ ...profile, type: 'remote-docker' })).toThrow('cannot mix')
  })

  it('rejects malformed or incomplete legacy profiles', () => {
    expect(() => normalizeNodeProfile(legacy('local-host', { type: 'invalid' as never }))).toThrow(NodeModelError)
    expect(() => normalizeNodeProfile(legacy('remote-ssh', { ssh: undefined }))).toThrow('missing ssh')
    expect(() => normalizeNodeProfile(legacy('local-docker', { docker: undefined }))).toThrow('missing docker')
    expect(() => normalizeNodeProfile({ ...twoAxis({ kind: 'local' }, { kind: 'host' }), connection: undefined })).toThrow('requires connection and runtime')
  })

  it('validates two-axis ssh and docker settings', () => {
    expect(() => normalizeNodeProfile(twoAxis(
      { kind: 'ssh', ...ssh, port: 0 },
      { kind: 'host' },
    ))).toThrow('ssh port')
    expect(() => normalizeNodeProfile(twoAxis(
      { kind: 'local' },
      { kind: 'docker', ...docker, mode: 'invalid' as never },
    ))).toThrow('docker runtime')
    expect(() => normalizeNodeProfile(twoAxis(
      { kind: 'local' },
      { kind: 'docker', ...docker, restart: 'invalid' as never },
    ))).toThrow('restart policy')
  })
})
