import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { isLoopbackRequest } from '../../auth/loopback.js'
import { SyncNodeManifestError, type SyncNodeService } from './node-sync.js'
import {
  MAX_SESSION_OBJECT_STREAM_BYTES,
  SYNC_PROTOCOL_VERSION,
  SYNC_SESSION_BUNDLE_OBJECTS_CAPABILITY,
  SYNC_SESSION_EVENT_TAIL_CAPABILITY,
  SYNC_SESSION_MANIFEST_CAPABILITY,
  SYNC_SESSION_OBJECT_STREAM_CAPABILITY,
  SYNC_CATALOG_CAPABILITY,
} from './protocol.js'
import { SyncSessionError, type SyncSessionEventPrefix, type SyncSessionService, validateObjectPayload } from './session-sync.js'
import type { SyncStateStore } from './stores.js'
import { exportSyncCatalog } from './catalog.js'

// 与 MAX_SYNC_TRANSFER_BYTES 对齐的请求体硬上限：超限直接断开（resolve null → 400），
// 避免对端（或恶意请求）把宿主堆吃满。协调器分批后正常请求远小于该值。
const MAX_APPLY_BODY_BYTES = 128 * 1024 * 1024

/**
 * 从 mirror 本地路径推导 DSH home（`<home>/dshb/mirrors/<node>/<slug>`）。
 * 分隔符按两种平台形态识别（'/' 与 '\'），Windows 镜像路径同样命中；
 * 不含该标记时返回 undefined。
 */
function homeFromMirrorPath(localPath: string): string | undefined {
  const normalized = localPath.replaceAll('\\', '/')
  const index = normalized.lastIndexOf('/dshb/mirrors/')
  if (index <= 0) return undefined
  return localPath.slice(0, index)
}

/**
 * 与 dsh-session-persistence-jsonl 的 projectKey 逐字符一致：路径分隔符
 * （'/'、'\'、':'）折叠为 '-'，安全字符原样保留，其余字符转 '~XXXX' 十六
 * 进制转义；去掉前导 '-' 后截断到 251 字符并包上 '--'。旧实现按 '/' 切分
 * 拼接，POSIX 典型路径结果相同，但 Windows 路径（':' 与 '\' 相邻）永远对不上。
 */
function projectKey(cwd: string): string {
  let readable = ''
  let separatorRun = false
  for (const ch of cwd) {
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += `~${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

function pathSegments(req: IncomingMessage): string[] {
  return new URL(req.url ?? '/', 'http://x').pathname.split('/').filter(Boolean)
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    if (req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      resolve(null)
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const fail = (): void => {
      if (settled) return
      settled = true
      resolve(null)
    }
    req.on('data', (chunk: Buffer) => {
      if (settled) return
      size += chunk.length
      if (size > MAX_APPLY_BODY_BYTES) {
        fail()
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      try {
        const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          fail()
          return
        }
        settled = true
        resolve(value as Record<string, unknown>)
      } catch {
        fail()
      }
    })
    req.on('error', fail)
  })
}

/**
 * 会话对象带外流端点（POST /api/dshb/sync/internal/sessions/objects）：
 * - 拉取模式（application/json 请求体 {objects: 描述符[]}）：把本地对象编码为
 *   "JSON 头行 + 原始字节" 帧流响应，磁盘到网络流式读出，内存 O(帧)。
 * - 推送模式（application/x-dshb-object-stream 请求体）：请求帧流直接落盘
 *   收件箱（边收边校验摘要），返回 JSON 摘要。
 * 两种模式全程流式，单对象体积上限 MAX_SESSION_OBJECT_STREAM_BYTES（64GB），
 * 不受 JSON bundle 传输上限约束。
 */
async function handleSessionObjects(
  sessionSync: SyncSessionService,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!isLoopbackRequest(req.socket.remoteAddress, req.headers.host)) {
    sendJson(res, 403, { ok: false, error: 'loopback access required' })
    return
  }
  const contentType = req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase()
  if (contentType === 'application/x-dshb-object-stream') {
    try {
      const received = await sessionSync.ingestObjectStream(req)
      sendJson(res, 200, { ok: true, received })
    } catch (error) {
      const code = error instanceof SyncSessionError ? error.code : 'object-stream-failed'
      sendJson(res, 422, { ok: false, code, error: error instanceof SyncSessionError ? error.message : 'object stream ingest failed' })
    }
    return
  }
  if (contentType !== 'application/json') {
    sendJson(res, 400, { ok: false, code: 'object-request-invalid', error: 'json or object-stream content type is required' })
    return
  }
  const body = await readJsonBody(req)
  if (!body || !Array.isArray(body.objects) || body.objects.length > 10_000 ||
    body.objects.some((object) => {
      try {
        return validateObjectPayload(object).deferred !== true
      } catch {
        return true
      }
    })) {
    sendJson(res, 400, { ok: false, code: 'object-request-invalid', error: 'deferred session object descriptors are required' })
    return
  }
  const objects = (body.objects as unknown[]).map((object) => validateObjectPayload(object))
  res.writeHead(200, { 'content-type': 'application/x-dshb-object-stream', 'cache-control': 'no-store' })
  try {
    for await (const chunk of sessionSync.streamObjects(objects)) {
      if (!res.write(chunk)) {
        await new Promise<void>((resolve, reject) => {
          res.once('drain', resolve)
          res.once('error', reject)
        })
      }
    }
    res.end()
  } catch {
    res.destroy()
  }
}

export function registerSyncInternalRoutes(
  ctx: Context,
  state: SyncStateStore,
  nodeSync?: SyncNodeService,
  sessionSync?: SyncSessionService,
): void {
  const capabilities = [
    'peer-handshake',
    ...(nodeSync ? ['node-sync'] : []),
    ...(sessionSync ? ['session-sync', SYNC_SESSION_MANIFEST_CAPABILITY, SYNC_SESSION_EVENT_TAIL_CAPABILITY, SYNC_SESSION_BUNDLE_OBJECTS_CAPABILITY, SYNC_SESSION_OBJECT_STREAM_CAPABILITY] : []),
    ...(nodeSync && sessionSync ? [SYNC_CATALOG_CAPABILITY] : []),
  ]
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/api/dshb/sync/internal/handshake',
      handler: (req: IncomingMessage, res: ServerResponse) => {
        if (!isLoopbackRequest(req.socket.remoteAddress, req.headers.host)) {
          sendJson(res, 403, { ok: false, error: 'loopback access required' })
          return
        }
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'method not allowed' })
          return
        }
        try {
          sendJson(res, 200, {
            ok: true,
            protocolVersion: SYNC_PROTOCOL_VERSION,
            instanceId: state.instanceId(),
            capabilities,
          })
        } catch {
          sendJson(res, 503, { ok: false, error: 'sync identity unavailable' })
        }
      },
    }),
  )

  if (nodeSync) ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: '/api/dshb/sync/internal/nodes',
      handler: async (req, res) => {
        if (!isLoopbackRequest(req.socket.remoteAddress, req.headers.host)) {
          sendJson(res, 403, { ok: false, error: 'loopback access required' })
          return
        }
        const segments = pathSegments(req)
        const action = segments[5]
        if (segments.length !== 6) {
          sendJson(res, 404, { ok: false, error: 'not found' })
          return
        }
        if (req.method === 'GET' && action === 'manifest') {
          try {
            sendJson(res, 200, { ok: true, manifest: await nodeSync.exportManifest(), capabilities })
          } catch {
            sendJson(res, 500, { ok: false, error: 'node manifest export failed' })
          }
          return
        }
        if (req.method === 'POST' && action === 'apply') {
          const body = await readJsonBody(req)
          if (!body || !Array.isArray(body.records) || typeof body.sourceName !== 'string') {
            sendJson(res, 400, { ok: false, error: 'records and sourceName are required' })
            return
          }
          try {
            sendJson(res, 200, { ok: true, result: await nodeSync.applyManifest(body.records, body.sourceName) })
          } catch (error) {
            const status = error instanceof SyncNodeManifestError ? 400 : 500
            sendJson(res, status, { ok: false, error: status === 400 ? 'node manifest rejected' : 'node manifest apply failed' })
          }
          return
        }
        sendJson(res, 404, { ok: false, error: 'not found' })
      },
    }),
  )

  if (nodeSync && sessionSync) ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/api/dshb/sync/internal/catalog',
      handler: async (req, res) => {
        if (!isLoopbackRequest(req.socket.remoteAddress, req.headers.host)) {
          sendJson(res, 403, { ok: false, error: 'loopback access required' })
          return
        }
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'method not allowed' })
          return
        }
        try {
          sendJson(res, 200, { ok: true, catalog: await exportSyncCatalog(nodeSync, sessionSync) })
        } catch {
          sendJson(res, 500, { ok: false, error: 'sync catalog export failed' })
        }
      },
    }),
  )

  if (!sessionSync) return
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: '/api/dshb/sync/internal/sessions',
      handler: async (req, res) => {
        if (!isLoopbackRequest(req.socket.remoteAddress, req.headers.host)) {
          sendJson(res, 403, { ok: false, error: 'loopback access required' })
          return
        }
        const segments = pathSegments(req)
        const action = segments[5]
        if (segments.length !== 6) {
          sendJson(res, 404, { ok: false, error: 'not found' })
          return
        }
        if (req.method === 'GET' && action === 'bundle') {
          try {
            sendJson(res, 200, { ok: true, bundle: await sessionSync.exportBundle() })
          } catch (error) {
            const code = error instanceof SyncSessionError ? error.code : 'session-export-failed'
            const status = code === 'bundle-too-large' ? 413 : 500
            sendJson(res, status, { ok: false, code, error: error instanceof SyncSessionError ? error.message : 'session bundle export failed' })
          }
          return
        }
        if (req.method === 'GET' && action === 'manifest') {
          try {
            sendJson(res, 200, { ok: true, manifest: await sessionSync.exportManifest() })
          } catch (error) {
            const code = error instanceof SyncSessionError ? error.code : 'session-export-failed'
            const status = code === 'bundle-too-large' ? 413 : 500
            sendJson(res, status, { ok: false, code, error: error instanceof SyncSessionError ? error.message : 'session manifest export failed' })
          }
          return
        }
        if (req.method === 'POST' && action === 'entries') {
          const body = await readJsonBody(req)
          const prefixesValid = body?.prefixes === undefined || (Array.isArray(body.prefixes) &&
            body.prefixes.every((prefix) => prefix !== null && typeof prefix === 'object' && !Array.isArray(prefix)))
          if (!body || !Array.isArray(body.keys) || !body.keys.every((key) => typeof key === 'string') ||
            typeof body.manifestDigest !== 'string' || !prefixesValid) {
            sendJson(res, 400, { ok: false, code: 'session-request-invalid', error: 'keys, manifestDigest, and valid prefixes are required' })
            return
          }
          try {
            sendJson(res, 200, {
              ok: true,
              bundle: await sessionSync.exportEntries(
                body.keys as string[],
                body.manifestDigest,
                (body.prefixes ?? []) as SyncSessionEventPrefix[],
                { deferredObjects: body.deferredObjects === true },
              ),
            })
          } catch (error) {
            const code = error instanceof SyncSessionError ? error.code : 'session-export-failed'
            const status = code === 'bundle-too-large' ? 413 : 500
            sendJson(res, status, { ok: false, code, error: error instanceof SyncSessionError ? error.message : 'session entries export failed' })
          }
          return
        }
        if (req.method === 'POST' && action === 'objects') {
          await handleSessionObjects(sessionSync, req, res)
          return
        }
        if (req.method === 'POST' && action === 'file') {
          // 超限会话降级路径：按会话 ID 返回原始 session.v4.jsonl.zstd 字节。
          // 会话存储目录由 mirror localPath 推导（与 dsh persistence 的 '--cwd--' 命名一致）。
          const body = await readJsonBody(req)
          const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
          const remotePath = typeof body?.remotePath === 'string' ? body.remotePath : ''
          // session 目录段由 dsh 的 encodeSegment 保证只含安全字符；这里同口径校验，
          // 防止把任意路径段拼进磁盘路径。
          if (!/^session-[A-Za-z0-9._-]*$/.test(sessionId) || !remotePath.startsWith('/')) {
            sendJson(res, 400, { ok: false, code: 'session-request-invalid', error: 'sessionId and remotePath are required' })
            return
          }
          // 同一 remotePath 可能有多个 mirror（不同节点各一个镜像）；
          // 逐个尝试，取存在且非空、header.id 匹配的会话文件。
          const mappings = Object.values(state.read().workspaces).filter(
            (item) => item.remotePath === remotePath)
          if (mappings.length === 0) {
            sendJson(res, 404, { ok: false, code: 'workspace-unmapped', error: 'no local mapping for remote path' })
            return
          }
          let payload: Buffer | undefined
          for (const mapping of mappings) {
            const home = homeFromMirrorPath(mapping.localPath)
            if (home === undefined) continue
            const sessionDir = join(home, 'sessions', projectKey(mapping.localPath), sessionId)
            try {
              const data = readFileSync(join(sessionDir, 'session.v4.jsonl.zstd'))
              // 文件是 zstd 分帧压缩的二进制（帧内可能含任意字节），不能按明文 JSONL 校验；
              // 只做非空校验，header.id 的最终校验由接收端解压后完成。
              if (data.length < 64) continue
              payload = data
              break
            } catch {
              // 该镜像里没有此会话或文件损坏：尝试下一个镜像。
            }
          }
          if (payload === undefined) {
            sendJson(res, 404, { ok: false, code: 'session-file-missing',
              error: `session file not found in any mirror (${mappings.length} candidates)` })
            return
          }
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' })
          res.end(payload)
          return
        }
        if (req.method === 'POST' && action === 'apply') {
          const body = await readJsonBody(req)
          if (!body || body.bundle === null || typeof body.bundle !== 'object' ||
            typeof body.sourceName !== 'string' || typeof body.peerId !== 'string' || !/^p-[a-f0-9]{24}$/.test(body.peerId)) {
            sendJson(res, 400, { ok: false, code: 'session-request-invalid', error: 'bundle, sourceName, and peerId are required' })
            return
          }
          try {
            sendJson(res, 200, {
              ok: true,
              result: await sessionSync.applyBundle(body.bundle, body.sourceName, body.peerId),
            })
          } catch (error) {
            const code = error instanceof SyncSessionError ? error.code : 'session-apply-failed'
            const status = code === 'bundle-too-large' ? 413
              : ['manifest-invalid', 'manifest-digest', 'object-invalid', 'session-format'].includes(code) ? 400
                : code === 'workspace-unmapped' || code === 'session-delta-prefix' ? 409 : 500
            sendJson(res, status, { ok: false, code, error: error instanceof SyncSessionError ? error.message : 'session bundle apply failed' })
          }
          return
        }
        sendJson(res, 404, { ok: false, error: 'not found' })
      },
    }),
  )
}
