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
})
