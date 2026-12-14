import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { WebFallback, WebResourceRoute, WebRoute, WebUpgradeRoute } from '@deepseek-ai/dsh-host-webserver'
import type WebServer from '@deepseek-ai/dsh-host-webserver'
import { AuthGate, rewriteToLoopback } from './gate.js'
import type { CredentialStore } from './credentials.js'

type ResourceFallback = Pick<WebResourceRoute, 'resource' | 'auth'>
type CompatibleFallback = WebRoute['handler'] | WebFallback

function isResourceFallback(fallback: CompatibleFallback): fallback is ResourceFallback {
  return typeof fallback === 'object'
    && fallback !== null
    && 'resource' in fallback
    && typeof fallback.resource === 'function'
}

export function decorateWebServer(
  webServer: WebServer,
  store: CredentialStore,
  gate = new AuthGate(store),
): () => void {
  const origRegister = webServer.register.bind(webServer) as
    (route: WebRoute | WebResourceRoute) => () => void
  const fallbackServer = webServer as unknown as {
    registerFallback: (fallback: CompatibleFallback) => () => void
    fallback?: CompatibleFallback & { __dshbGated?: true }
  }
  const origRegisterFallback = fallbackServer.registerFallback.bind(webServer)
  const origRegisterUpgrade = webServer.registerUpgrade.bind(webServer)

  const gatedRegister = (route: WebRoute | WebResourceRoute): (() => void) => {
    // 0.3.0 resource 路由携带由上游 webserver/authorize 决断的 auth 规则，
    // 保持原契约直接注册，不能把它改写成 handler。
    if ('resource' in route) return origRegister(route)
    return origRegister({
      ...route,
      handler: (req, res) => guarded(route, req, res),
    })
  }
  webServer.register = gatedRegister

  const gatedRegisterFallback = (fallback: CompatibleFallback): (() => void) => {
    // Newer DSH releases register SPA fallbacks as resources. Their resource
    // callback owns index authorization and must keep its original contract.
    if (isResourceFallback(fallback)) return origRegisterFallback(fallback)
    if (typeof fallback === 'object' && fallback !== null && 'handler' in fallback) {
      return origRegisterFallback({
        ...fallback,
        handler: (req, res) =>
          guarded({ kind: 'exact', path: '/', handler: fallback.handler }, req, res),
      })
    }
    return origRegisterFallback((req, res) =>
      guarded({ kind: 'exact', path: '/', handler: fallback }, req, res),
    )
  }
  fallbackServer.registerFallback = gatedRegisterFallback

  const gatedRegisterUpgrade = (route: WebUpgradeRoute): (() => void) => {
    return origRegisterUpgrade({
      ...route,
      handler: (req, socket, head) => guardedUpgrade(route, req, socket, head),
    })
  }
  webServer.registerUpgrade = gatedRegisterUpgrade

  // DSH 0.1.5+: the frontend-static plugin may have claimed the fallback seat
  // *before* this decoration runs (plugin apply order is not guaranteed). The
  // registerFallback wrap above only gates fallbacks registered later, so also
  // wrap an already-claimed seat in place. Idempotent via the __dshbGated mark.
  const origFallback = fallbackServer.fallback
  let wrappedFallback: (WebRoute['handler'] & { __dshbGated?: true }) | undefined
  if (typeof origFallback === 'function' && !origFallback.__dshbGated) {
    wrappedFallback = (req, res) =>
      guarded({ kind: 'exact', path: '/', handler: origFallback }, req, res)
    wrappedFallback.__dshbGated = true
    fallbackServer.fallback = wrappedFallback
  }

  async function guarded(
    route: WebRoute,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const decision = await gate.decide(req)
    if (decision === 'allow') {
      rewriteToLoopback(req, webServer.port)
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

  async function guardedUpgrade(
    route: WebUpgradeRoute,
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    const decision = await gate.decide(req)
    if (decision === 'allow' || decision === 'exempt') {
      if (decision === 'allow') rewriteToLoopback(req, webServer.port)
      return route.handler(req, socket, head)
    }
    socket.write(decision === 'forbidden'
      ? 'HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'
      : 'HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
    socket.destroy()
  }

  return () => {
    if (webServer.register === gatedRegister) webServer.register = origRegister
    if (fallbackServer.registerFallback === gatedRegisterFallback) fallbackServer.registerFallback = origRegisterFallback
    if (webServer.registerUpgrade === gatedRegisterUpgrade) webServer.registerUpgrade = origRegisterUpgrade
    if (wrappedFallback !== undefined && fallbackServer.fallback === wrappedFallback) fallbackServer.fallback = origFallback
  }
}
