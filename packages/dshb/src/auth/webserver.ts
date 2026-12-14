import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import type { WebFallback, WebResourceRoute, WebRoute, WebUpgradeRoute } from '@deepseek-ai/dsh-host-webserver'
import type { Context } from '@deepseek-ai/cordis'
import { sharedCredentialStore } from './credentials.js'
import { AuthGate, rewriteToLoopback } from './gate.js'

export default class AuthedWebServer extends WebServer {
  private readonly gate = new AuthGate(sharedCredentialStore())

  constructor(ctx: Context, config: { host: string; port: number }) {
    super(ctx, config)
  }

  override register(route: WebRoute | WebResourceRoute): () => void {
    // 0.3.0 起命名路由也可以是 resource；resource 自带 auth 规则，由上游
    // webserver/authorize 决断，保持原契约直接注册。
    if ('resource' in route) return super.register(route)
    return super.register({ ...route, handler: (req, res) => this.guarded(route, req, res) })
  }

  override registerFallback(fallback: WebRoute['handler'] | WebFallback): () => void {
    if (typeof fallback === 'function') {
      return super.registerFallback((req, res) =>
        this.guarded({ kind: 'exact', path: '/', handler: fallback }, req, res),
      )
    }
    if ('resource' in fallback) return super.registerFallback(fallback)
    return super.registerFallback({
      ...fallback,
      handler: (req, res) =>
        this.guarded({ kind: 'exact', path: '/', handler: fallback.handler }, req, res),
    })
  }

  override registerUpgrade(route: WebUpgradeRoute): () => void {
    return super.registerUpgrade({
      ...route,
      handler: (req, socket, head) => this.guardedUpgrade(route, req, socket, head),
    })
  }

  private async guarded(route: WebRoute, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const decision = await this.gate.decide(req)
    if (decision === 'allow') {
      rewriteToLoopback(req, this.port)
      return route.handler(req, res)
    }
    if (decision === 'exempt') {
      return route.handler(req, res)
    }
    if (decision === 'redirect-login') {
      res.writeHead(302, { location: '/login' })
      res.end()
      return
    }
    if (decision === 'forbidden') {
      res.writeHead(403, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'forbidden' }))
      return
    }
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, error: 'unauthorized' }))
  }

  private async guardedUpgrade(
    route: WebUpgradeRoute,
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    const decision = await this.gate.decide(req)
    if (decision === 'allow' || decision === 'exempt') {
      if (decision === 'allow') rewriteToLoopback(req, this.port)
      return route.handler(req, socket, head)
    }
    socket.write(decision === 'forbidden'
      ? 'HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'
      : 'HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
    socket.destroy()
  }
}
