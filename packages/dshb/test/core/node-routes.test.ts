import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { registerNodeRoutes } from '../../src/core/routes.js'

function requestRoute(route: { handler: (req: never, res: never) => unknown }, method: string, url: string, body?: unknown) {
  const request = new (class extends EventEmitter {
    readonly headers = { 'content-type': 'application/json' }
  })()
  Object.defineProperty(request, 'method', { value: method })
  Object.defineProperty(request, 'url', { value: url })
  const response = {
    status: 0,
    body: '',
    writeHead(status: number) { this.status = status },
    end(value?: string) { this.body = value ?? '' },
  }
  const result = Promise.resolve(route.handler(request as never, response as never))
  if (body !== undefined) request.emit('data', Buffer.from(JSON.stringify(body)))
  request.emit('end')
  return result.then(() => ({ status: response.status, body: JSON.parse(response.body || '{}') as Record<string, unknown> }))
}

describe('node routes', () => {
  it('invalidates cached execution worlds after a node update', async () => {
    const node = {
      id: 'n1234567890ab',
      name: 'build',
      type: 'remote-ssh',
      ssh: { host: '193.112.17.199', port: 22, username: 'root', auth: { kind: 'password' } },
      createdAt: '2026-12-04T00:00:00.000Z',
      updatedAt: '2026-12-04T00:00:00.000Z',
    }
    const registry = {
      get: vi.fn(() => node),
      getModel: vi.fn(() => undefined),
      update: vi.fn(async () => node),
      hasSecret: vi.fn(async () => ({ hasPassword: true, hasKey: false, hasPassphrase: false })),
    }
    const bindings = { list: vi.fn(() => []) }
    const sshRemove = vi.fn()
    const dockerRemove = vi.fn()
    const routes: Array<{ handler: (req: never, res: never) => unknown }> = []
    const ctx = {
      webServer: {
        register(route: { handler: (req: never, res: never) => unknown }) {
          routes.push(route)
          return () => {}
        },
      },
      effect(register: () => () => void) { register() },
      get(name: string) {
        if (name === 'dshbSshWorlds') return { remove: sshRemove }
        if (name === 'dshbDockerWorlds') return { remove: dockerRemove }
        return undefined
      },
    }

    await registerNodeRoutes(ctx as never, registry as never, bindings as never)
    const response = await requestRoute(routes[0], 'PATCH', `/api/dshb/nodes/${node.id}`, {
      ssh: { host: node.ssh.host },
    })

    expect(response.status).toBe(200)
    expect(registry.update).toHaveBeenCalledWith(node.id, expect.objectContaining({ ssh: { host: node.ssh.host } }))
    expect(sshRemove).toHaveBeenCalledWith(node.id)
    expect(dockerRemove).toHaveBeenCalledWith(node.id)
  })

  it('accepts two-axis input and returns both models', async () => {
    const legacyNode = {
      id: 'n1234567890ac',
      name: 'build',
      type: 'remote-docker',
      ssh: { host: '10.0.0.8', port: 22, username: 'root', auth: { kind: 'agent' } },
      docker: { mode: 'managed', image: 'node:24' },
      createdAt: '2026-12-04T00:00:00.000Z',
      updatedAt: '2026-12-04T00:00:00.000Z',
    }
    const model = {
      id: legacyNode.id,
      name: legacyNode.name,
      connection: { kind: 'ssh', ...legacyNode.ssh },
      runtime: { kind: 'docker', ...legacyNode.docker },
      createdAt: legacyNode.createdAt,
      updatedAt: legacyNode.updatedAt,
    }
    const registry = {
      create: vi.fn(async () => legacyNode),
      getModel: vi.fn(() => model),
      hasSecret: vi.fn(async () => ({ hasPassword: false, hasKey: false, hasPassphrase: false })),
    }
    const bindings = { list: vi.fn(() => []) }
    const routes: Array<{ handler: (req: never, res: never) => unknown }> = []
    const ctx = {
      webServer: {
        register(route: { handler: (req: never, res: never) => unknown }) {
          routes.push(route)
          return () => {}
        },
      },
      effect(register: () => () => void) { register() },
      get() { return undefined },
    }

    await registerNodeRoutes(ctx as never, registry as never, bindings as never)
    const response = await requestRoute(routes[0], 'POST', '/api/dshb/nodes', {
      name: 'build',
      connection: { kind: 'ssh', ...legacyNode.ssh },
      runtime: { kind: 'docker', ...legacyNode.docker },
    })

    expect(response.status).toBe(201)
    expect(registry.create).toHaveBeenCalledWith(expect.objectContaining({
      connection: expect.objectContaining({ kind: 'ssh' }),
      runtime: expect.objectContaining({ kind: 'docker' }),
    }))
    const body = response.body.node as Record<string, unknown>
    expect(body.type).toBe('remote-docker')
    expect(body.connection).toMatchObject({ kind: 'ssh' })
    expect(body.runtime).toMatchObject({ kind: 'docker' })
  })

  it('returns the node list without waiting for container refresh', async () => {
    const node = {
      id: 'n1234567890ad',
      name: 'container',
      type: 'remote-docker',
      ssh: { host: '10.0.0.8', port: 22, username: 'root', auth: { kind: 'agent' } },
      docker: { mode: 'managed', containerId: 'container-id', image: 'node:24' },
      createdAt: '2026-12-04T00:00:00.000Z',
      updatedAt: '2026-12-04T00:00:00.000Z',
    }
    const model = {
      id: node.id,
      name: node.name,
      connection: { kind: 'ssh', ...node.ssh },
      runtime: { kind: 'docker', ...node.docker },
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    }
    const refresh = vi.fn(() => new Promise<unknown>(() => {}))
    const registry = {
      list: vi.fn(() => [node]),
      listModels: vi.fn(() => [model]),
      hasSecret: vi.fn(async () => ({ hasPassword: false, hasKey: false, hasPassphrase: false })),
      status: vi.fn(() => ({ reachable: true })),
    }
    const bindings = { list: vi.fn(() => []) }
    const routes: Array<{ handler: (req: never, res: never) => unknown }> = []
    const ctx = {
      webServer: {
        register(route: { handler: (req: never, res: never) => unknown }) {
          routes.push(route)
          return () => {}
        },
      },
      effect(register: () => () => void) { register() },
      get(name: string) {
        if (name === 'dshbDockerProvisioner') {
          return { refresh, status: () => ({ state: 'ready', containerId: 'container-id', updatedAt: node.updatedAt }) }
        }
        return undefined
      },
    }

    await registerNodeRoutes(ctx as never, registry as never, bindings as never)
    const response = await requestRoute(routes[0], 'GET', '/api/dshb/nodes')

    expect(response.status).toBe(200)
    expect(response.body.nodes).toHaveLength(1)
    expect(refresh).toHaveBeenCalledWith(node.id)
  })
})
