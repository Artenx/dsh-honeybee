import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdirSync, readdirSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { resolveHostRunner } from '../exec-docker/host-runner.js'
import { removeManagedContainers } from '../exec-docker/provision.js'
import { NodeRegistry, type NodeProfile, type NodeType } from './node-registry.js'
import { normalizeNodeProfile } from './node-model.js'
import { readSshConfig, resolveSshConfigEntry } from './ssh-config.js'
import type { KnownHostsStore } from './known-hosts.js'
import { testNode, type SshHandshakeTester, type DockerNodeTester } from './test.js'
import type { WorkspaceBindingsStore } from './workspace-bindings.js'
import { SyncNodeInUseError, type SyncNodeService } from './sync/node-sync.js'

interface WorldsLike {
  ensure(nodeId: string): Promise<{
    ensureDir(path: string): Promise<void>
    fs: { listDir(path: string): Promise<Array<{ name: string; path: string; isDirectory: boolean; isFile: boolean }>> }
  } | undefined>
}

function resolveWorlds(ctx: Context, runtime: 'host' | 'docker'): WorldsLike | undefined {
  if (runtime === 'docker') {
    return ctx.get('dshbDockerWorldsGeneric') as WorldsLike | undefined
  }
  return ctx.get('dshbWorlds') as WorldsLike | undefined
}

const MAX_BODY = 64 * 1024

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    if ((req.headers['content-type'] ?? '') !== 'application/json') {
      resolve(null)
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY) {
        resolve(null)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
      } catch {
        resolve(null)
      }
    })
    req.on('error', () => resolve(null))
  })
}

function pathSegments(req: IncomingMessage): string[] {
  const path = new URL(req.url ?? '/', 'http://x').pathname
  return path.split('/').filter(Boolean)
}

const VALID_TYPES: NodeType[] = ['local-host', 'local-docker', 'remote-ssh', 'remote-docker']

interface DockerProvisionerLike {
  provision(nodeId: string): Promise<unknown>
  status(nodeId: string): { state: string; error?: string; containerId?: string; updatedAt: string } | undefined
  refresh?(nodeId: string): Promise<unknown>
  forget?(nodeId: string): void
}

interface WorkspaceRegistryLike {
  list(): Array<{ path: string; title: string }>
}

function maybeProvision(ctx: Context, node: NodeProfile): boolean {
  const model = normalizeNodeProfile(node)
  if (model.runtime.kind !== 'docker' || !model.runtime.image) return false
  const provisioner = ctx.get('dshbDockerProvisioner') as DockerProvisionerLike | undefined
  if (!provisioner) return false
  void provisioner.provision(node.id).catch(() => {})
  return true
}

export async function registerNodeRoutes(
  ctx: Context,
  registry: NodeRegistry,
  bindings: WorkspaceBindingsStore,
  getWorkspaceRegistry?: () => WorkspaceRegistryLike | undefined,
  syncNodes?: SyncNodeService,
): Promise<void> {
  const webServer = ctx.webServer
  ctx.effect(() =>
    webServer.register({
      kind: 'prefix',
      path: '/api/dshb/nodes',
      handler: async (req, res) => {
        const segs = pathSegments(req)
        const resourceId = segs[3]

        if (req.method === 'GET' && segs[4] === 'browse' && resourceId) {
          const node = registry.get(resourceId)
          if (!node) {
            sendJson(res, 404, { ok: false, error: 'node not found' })
            return
          }
          if (syncNodes?.isPendingRemoval(resourceId)) {
            sendJson(res, 409, { ok: false, code: 'node/pending-removal', error: '节点等待工作区解绑后清理' })
            return
          }
          const model = registry.getModel(resourceId) ?? normalizeNodeProfile(node)
          const isLocalHost = model.connection.kind === 'local' && model.runtime.kind === 'host'
          const path = new URL(req.url ?? '/', 'http://x').searchParams.get('path') ?? (isLocalHost ? process.env.HOME ?? '/' : '/')
          try {
            if (isLocalHost) {
              const entries = readdirSync(path, { withFileTypes: true }).map((e) => ({
                name: e.name,
                path: `${path.replace(/\/$/, '')}/${e.name}`,
                isDirectory: e.isDirectory(),
                isFile: e.isFile(),
              }))
              sendJson(res, 200, { ok: true, path, entries })
              return
            }
            const worlds = resolveWorlds(ctx, model.runtime.kind)
            if (!worlds) {
              sendJson(res, 503, { ok: false, error: '远程执行世界不可用' })
              return
            }
            const world = await worlds.ensure(resourceId)
            if (!world) {
              sendJson(res, 503, { ok: false, error: '节点执行世界未就绪' })
              return
            }
            const entries = await world.fs.listDir(path)
            sendJson(res, 200, { ok: true, path, entries })
          } catch (err) {
            sendJson(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err) })
          }
          return
        }

        if (req.method === 'POST' && segs[4] === 'mkdir' && resourceId) {
          const node = registry.get(resourceId)
          if (!node) {
            sendJson(res, 404, { ok: false, error: 'node not found' })
            return
          }
          if (syncNodes?.isPendingRemoval(resourceId)) {
            sendJson(res, 409, { ok: false, code: 'node/pending-removal', error: '节点等待工作区解绑后清理' })
            return
          }
          const body = await readBody(req)
          const path = body && typeof body.path === 'string' ? body.path : undefined
          if (!path) {
            sendJson(res, 400, { ok: false, error: '需要 path' })
            return
          }
          try {
            const model = registry.getModel(resourceId) ?? normalizeNodeProfile(node)
            if (model.connection.kind === 'local' && model.runtime.kind === 'host') {
              mkdirSync(path, { recursive: true })
              sendJson(res, 200, { ok: true, path })
              return
            }
            const worlds = resolveWorlds(ctx, model.runtime.kind)
            if (!worlds) {
              sendJson(res, 503, { ok: false, error: '远程执行世界不可用' })
              return
            }
            const world = await worlds.ensure(resourceId)
            if (!world) {
              sendJson(res, 503, { ok: false, error: '节点执行世界未就绪' })
              return
            }
            await world.ensureDir(path)
            sendJson(res, 200, { ok: true, path })
          } catch (err) {
            sendJson(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err) })
          }
          return
        }

        if (req.method === 'GET' && resourceId === undefined) {
          const provisioner = ctx.get('dshbDockerProvisioner') as DockerProvisionerLike | undefined
          try {
            await syncNodes?.reconcilePendingRemovals()
          } catch {
            sendJson(res, 503, { ok: false, error: '同步删除状态暂不可用' })
            return
          }
          const nodes = registry.list()
          const models = registry.listModels()
          const modelById = new Map(models.map((model) => [model.id, model]))
          const syncViews = syncNodes?.views(nodes.map((node) => node.id))
          const withFlags = await Promise.all(
            nodes.map(async (n) => {
              const sync = syncViews?.get(n.id)
              const model = modelById.get(n.id)
              if (model?.runtime.kind === 'docker') void provisioner?.refresh?.(n.id).catch(() => {})
              return {
                ...n,
                ...(model ? { connection: model.connection, runtime: model.runtime } : {}),
                hasSecret: await registry.hasSecret(n.id),
                status: registry.status(n.id),
                provision: provisioner?.status(n.id),
                ...(sync ? { sync } : {}),
              }
            }),
          )
          sendJson(res, 200, { ok: true, nodes: withFlags })
          return
        }

        if (req.method === 'POST' && resourceId === undefined) {
          const body = await readBody(req)
          if (!body) {
            sendJson(res, 400, { ok: false, error: '请求体必须是 JSON' })
            return
          }
          const type = String(body.type ?? '') as NodeType
          const hasTwoAxis = body.connection !== undefined || body.runtime !== undefined
          const hasLegacy = body.type !== undefined || body.ssh !== undefined || body.docker !== undefined
          if (hasTwoAxis && hasLegacy) {
            sendJson(res, 400, { ok: false, error: '不能同时提交 connection/runtime 与 type/ssh/docker' })
            return
          }
          if (hasTwoAxis && (body.connection === undefined || body.runtime === undefined)) {
            sendJson(res, 400, { ok: false, error: 'connection 与 runtime 必须同时提交' })
            return
          }
          if (!hasTwoAxis && !VALID_TYPES.includes(type)) {
            sendJson(res, 400, { ok: false, error: 'type 必须是 local-host/local-docker/remote-ssh/remote-docker' })
            return
          }
          try {
            const node: NodeProfile = await registry.create({
              name: String(body.name ?? ''),
              type: hasTwoAxis ? undefined : type,
              connection: body.connection as never,
              runtime: body.runtime as never,
              ssh: body.ssh as never,
              docker: body.docker as never,
              secrets: body.secrets as never,
            })
            const model = registry.getModel(node.id)
            const provision = maybeProvision(ctx, node)
            sendJson(res, 201, {
              ok: true,
              node: {
                ...node,
                ...(model ? { connection: model.connection, runtime: model.runtime } : {}),
                hasSecret: await registry.hasSecret(node.id),
              },
              provisioning: provision,
            })
          } catch (err) {
            sendJson(res, 409, { ok: false, error: err instanceof Error ? err.message : String(err) })
          }
          return
        }

        if (resourceId === undefined) {
          sendJson(res, 405, { ok: false, error: 'method not allowed' })
          return
        }

        if (req.method === 'GET' && segs[4] === undefined) {
          const node = registry.get(resourceId)
          if (!node) {
            sendJson(res, 404, { ok: false, error: 'node not found' })
            return
          }
          const model = registry.getModel(resourceId)
          sendJson(res, 200, {
            ok: true,
            node: {
              ...node,
              ...(model ? { connection: model.connection, runtime: model.runtime } : {}),
              hasSecret: await registry.hasSecret(node.id),
              status: registry.status(resourceId),
            },
          })
          return
        }

        if (req.method === 'PATCH' && segs[4] === undefined) {
          const body = await readBody(req)
          if (!body) {
            sendJson(res, 400, { ok: false, error: '请求体必须是 JSON' })
            return
          }
          try {
            const node = await registry.update(resourceId, {
              name: body.name as string | undefined,
              connection: body.connection as never,
              runtime: body.runtime as never,
              ssh: body.ssh as never,
              docker: body.docker as never,
              secrets: body.secrets as never,
            })
            const sshWorlds = ctx.get('dshbSshWorlds') as { remove?: (id: string) => void } | undefined
            const dockerWorlds = ctx.get('dshbDockerWorlds') as { remove?: (id: string) => void } | undefined
            sshWorlds?.remove?.(resourceId)
            dockerWorlds?.remove?.(resourceId)
            const model = registry.getModel(node.id)
            const provision = maybeProvision(ctx, node)
            sendJson(res, 200, {
              ok: true,
              node: {
                ...node,
                ...(model ? { connection: model.connection, runtime: model.runtime } : {}),
                hasSecret: await registry.hasSecret(node.id),
              },
              provisioning: provision,
            })
          } catch (err) {
            sendJson(res, 404, { ok: false, error: err instanceof Error ? err.message : String(err) })
          }
          return
        }

        if (req.method === 'DELETE' && segs[4] === undefined) {
          const node = registry.get(resourceId)
          if (!node) {
            sendJson(res, 404, { ok: false, error: 'node not found' })
            return
          }
          const model = registry.getModel(resourceId) ?? normalizeNodeProfile(node)

          const attached = bindings.list().filter((binding) => binding.nodeId === resourceId)
          let workspaceRegistry: WorkspaceRegistryLike | undefined
          try {
            workspaceRegistry = getWorkspaceRegistry?.()
          } catch { /* protect deletion when the workspace registry is unavailable */ }
          let active = attached
          if (workspaceRegistry?.list) {
            try {
              const workspaces = workspaceRegistry.list()
              const byPath = new Map(workspaces.map((workspace) => [workspace.path, workspace.title]))
              active = attached.filter((binding) => byPath.has(binding.mirrorPath))
              if (active.length > 0) {
                const titles = active.map((binding) => byPath.get(binding.mirrorPath) ?? binding.mirrorPath)
                sendJson(res, 409, {
                  ok: false,
                  code: 'node/in-use',
                  error: `节点仍被工作区使用：${titles.join('、')}。请先移除或迁移这些工作区。`,
                  workspaces: titles,
                })
                return
              }
            } catch {
              active = attached
            }
          }
          if (active.length > 0) {
            sendJson(res, 409, {
              ok: false,
              code: 'node/in-use',
              error: `节点仍绑定 ${active.length} 个工作区，请先移除或迁移工作区。`,
            })
            return
          }

          try {
            const removeNode = async (): Promise<void> => {
              if (model.runtime.kind === 'docker') {
                const runner = await resolveHostRunner(ctx, node)
                if (!runner) throw new Error('Docker 节点执行环境不可用，节点未删除')
                await removeManagedContainers(runner, resourceId, model.runtime.containerId)
              }
              await registry.remove(resourceId)
              const provisioner = ctx.get('dshbDockerProvisioner') as DockerProvisionerLike | undefined
              provisioner?.forget?.(resourceId)
              const sshWorlds = ctx.get('dshbSshWorlds') as { remove?: (id: string) => void } | undefined
              const dockerWorlds = ctx.get('dshbDockerWorlds') as { remove?: (id: string) => void } | undefined
              sshWorlds?.remove?.(resourceId)
              dockerWorlds?.remove?.(resourceId)
            }
            if (syncNodes) await syncNodes.removeLocalNode(resourceId, removeNode)
            else await removeNode()
            sendJson(res, 200, { ok: true })
          } catch (err) {
            if (err instanceof SyncNodeInUseError) {
              sendJson(res, 409, {
                ok: false,
                code: 'node/in-use',
                error: '节点仍被工作区使用，请先移除或迁移这些工作区。',
                workspaces: err.workspaces,
              })
              return
            }
            sendJson(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err) })
          }
          return
        }

        if (req.method === 'POST' && resourceId === 'test-unsaved') {
          const body = await readBody(req)
          if (!body || !body.ssh) {
            sendJson(res, 400, { ok: false, error: '需要 ssh 配置' })
            return
          }
          const sshTester = ctx.get('dshbSshPool') as SshHandshakeTester | undefined
          if (!sshTester) {
            sendJson(res, 503, { ok: false, error: 'SSH 执行通道不可用' })
            return
          }
          const ssh = body.ssh as { host: string; port: number; username: string; auth: never; jump?: never }
          const secrets = (body.secrets ?? {}) as { password?: string; privateKey?: string; passphrase?: string }
          const t = await sshTester.test(
            { host: ssh.host, port: Number(ssh.port) || 22, username: ssh.username, auth: ssh.auth, jump: ssh.jump },
            secrets,
          )
          sendJson(res, 200, { ok: true, report: { ok: t.ok, reachable: t.ok, error: t.error, ...(t.category ? { category: t.category } : {}) } })
          return
        }

        if (req.method === 'POST' && segs[4] === 'test') {
          const body = await readBody(req)
          const sshTester = ctx.get('dshbSshPool') as SshHandshakeTester | undefined
          const dockerTester = ctx.get('dshbDockerTester') as DockerNodeTester | undefined
          const overrides = body && (body.ssh || body.secrets)
            ? { ssh: body.ssh as never, secrets: body.secrets as never }
            : undefined
          const report = await testNode(registry, resourceId, sshTester, overrides, dockerTester)
          sendJson(res, 200, { ok: true, report })
          return
        }

        sendJson(res, 404, { ok: false, error: 'not found' })
      },
    }),
  )
}

export async function registerSshConfigRoutes(ctx: Context, knownHosts: KnownHostsStore): Promise<void> {
  const webServer = ctx.webServer

  ctx.effect(() =>
    webServer.register({
      kind: 'exact',
      path: '/api/dshb/ssh-config',
      handler: (_req, res) => {
        const entries = readSshConfig().map(resolveSshConfigEntry)
        sendJson(res, 200, { ok: true, entries })
      },
    }),
  )

  ctx.effect(() =>
    webServer.register({
      kind: 'prefix',
      path: '/api/dshb/known-hosts',
      handler: async (req, res) => {
        const segs = pathSegments(req)
        const action = segs[3]

        if (req.method === 'GET' && action === undefined) {
          sendJson(res, 200, { ok: true, hosts: knownHosts.list() })
          return
        }

        if (req.method === 'POST' && action === 'forget') {
          const body = await readBody(req)
          if (!body || typeof body.host !== 'string') {
            sendJson(res, 400, { ok: false, error: '需要 host' })
            return
          }
          const port = Number(body.port ?? 22)
          knownHosts.forget(String(body.host), port)
          sendJson(res, 200, { ok: true })
          return
        }

        sendJson(res, 404, { ok: false, error: 'not found' })
      },
    }),
  )
}
