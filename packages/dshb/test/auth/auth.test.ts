import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import type { IncomingMessage } from 'node:http'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isLoopbackAddress, isLoopbackHost, isLoopbackRequest } from '../../src/auth/loopback.js'
import { CredentialStore, sanitizeUsername } from '../../src/auth/credentials.js'
import { issueSession, verifySession, readCookie, SESSION_COOKIE } from '../../src/auth/session.js'
import { LoginRateLimiter } from '../../src/auth/ratelimit.js'
import { installLoopbackCompat, installUpstreamCompat } from '../../src/auth/loopback-compat.js'
import { rewriteToLoopback } from '../../src/auth/gate.js'

const TMP_HOME = '/tmp/dshb-test-auth'
const TMP_KEY = Buffer.from('a'.repeat(32))

describe('loopback 判定（需求 1.3/1.7）', () => {
  it('IPv4 回环地址', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true)
    expect(isLoopbackAddress('127.0.1.1')).toBe(true)
    expect(isLoopbackAddress('127.255.255.254')).toBe(true)
  })
  it('IPv6 回环与映射', () => {
    expect(isLoopbackAddress('::1')).toBe(true)
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true)
  })
  it('非回环地址', () => {
    expect(isLoopbackAddress('192.168.1.1')).toBe(false)
    expect(isLoopbackAddress('10.0.0.1')).toBe(false)
    expect(isLoopbackAddress(undefined)).toBe(false)
  })
  it('Host 头回环（含端口）', () => {
    expect(isLoopbackHost('127.0.0.1:3080')).toBe(true)
    expect(isLoopbackHost('localhost:3080')).toBe(true)
    expect(isLoopbackHost('[::1]:3080')).toBe(true)
    expect(isLoopbackHost('example.com:3080')).toBe(false)
    expect(isLoopbackHost(undefined)).toBe(false)
  })
  it('回环判定需 TCP + Host 同时回环', () => {
    expect(isLoopbackRequest('127.0.0.1', '127.0.0.1:3080')).toBe(true)
    expect(isLoopbackRequest('127.0.0.1', 'example.com:3080')).toBe(false)
    expect(isLoopbackRequest('192.168.1.1', '127.0.0.1:3080')).toBe(false)
  })
  it('不采信 X-Forwarded-For（函数根本不读该头）', () => {
    expect(isLoopbackRequest('127.0.0.1', '127.0.0.1:3080')).toBe(true)
  })
})

describe('WebServer loopback 兼容', () => {
  it('未传 WebServer 端口时使用当前请求 socket 端口', () => {
    const req = {
      socket: { localPort: 3199 },
      headers: {
        host: 'example.test',
        origin: 'http://example.test:3199',
        referer: 'http://example.test:3199/login',
      },
    } as unknown as IncomingMessage

    rewriteToLoopback(req)

    expect(req.headers.host).toBe('127.0.0.1:3199')
    expect(req.headers.origin).toBe('http://127.0.0.1:3199/')
    expect(req.headers.referer).toBe('http://127.0.0.1:3199/login')
  })
})

describe('scrypt 密码散列（需求 1.4）', () => {
  beforeEach(() => {
    process.env.DSH_HOME = TMP_HOME
    mkdirSync(join(TMP_HOME, 'dshb'), { recursive: true })
  })
  afterEach(() => {
    try { rmSync(TMP_HOME, { recursive: true, force: true }) } catch {}
  })
  it('注册后验证正确密码', () => {
    const store = new CredentialStore()
    store.register('admin', 'correctpass123')
    expect(store.isInitialized()).toBe(true)
    expect(store.verify('correctpass123')).toBe(true)
  })
  it('验证错误密码', () => {
    const store = new CredentialStore()
    store.register('admin', 'correctpass123')
    expect(store.verify('wrongpass')).toBe(false)
  })
  it('未初始化时 verify 返回 false', () => {
    const store = new CredentialStore()
    expect(store.verify('anything')).toBe(false)
  })
  it('用户名净化剔除控制字符', () => {
    expect(sanitizeUsername('ad\x00min\x7f')).toBe('admin')
  })
})

describe('HMAC-SHA256 会话 Cookie（需求 1.4）', () => {
  it('签发后验证通过', () => {
    const cookie = issueSession('admin', TMP_KEY)
    expect(verifySession(cookie, TMP_KEY, 'admin')).toBe(true)
  })
  it('篡改后验证失败', () => {
    const cookie = issueSession('admin', TMP_KEY)
    const tampered = cookie.slice(0, -2) + 'xx'
    expect(verifySession(tampered, TMP_KEY, 'admin')).toBe(false)
  })
  it('错误密钥验证失败', () => {
    const cookie = issueSession('admin', TMP_KEY)
    expect(verifySession(cookie, Buffer.from('b'.repeat(32)), 'admin')).toBe(false)
  })
  it('改用户名后旧 cookie 失效', () => {
    const cookie = issueSession('admin', TMP_KEY)
    expect(verifySession(cookie, TMP_KEY, 'newadmin')).toBe(false)
  })
  it('readCookie 从 Cookie 头解析', () => {
    expect(readCookie(`other=1; ${SESSION_COOKIE}=abc.def.ghi; foo=2`, SESSION_COOKIE)).toBe('abc.def.ghi')
    expect(readCookie(undefined, SESSION_COOKIE)).toBe(undefined)
  })
})

describe('移动端页面兼容', () => {
  it('表单控件使用 16px 字号以避免 iOS 聚焦缩放', () => {
    const html = installLoopbackCompat('<html><head></head><body></body></html>')
    expect(html).toContain('input,textarea,select,[contenteditable="true"]{font-size:16px!important}')
  })

  it('模型菜单定位交由上游管理', () => {
    const html = installLoopbackCompat('<html><head></head><body></body></html>')
    expect(html).not.toContain('[class*="7KE1Ra_menu"]')
    expect(html).not.toContain('[class*="_menu"]:has([class*="modelName"])')
  })

  it('注入 Promise.withResolvers polyfill 供旧 WebKit 使用', () => {
    const html = installLoopbackCompat('<html><head></head><body></body></html>')
    expect(html).toContain('Promise.withResolvers = function')
  })

  it('上游认证模式保留移动端兼容并跳过插件认证脚本', () => {
    const html = installUpstreamCompat('<html><head></head><body></body></html>')
    expect(html).toContain("window.__DSHB_AUTH_MODE__='upstream'")
    expect(html).toContain('input,textarea,select,[contenteditable="true"]{font-size:16px!important')
    expect(html).toContain('Promise.withResolvers = function')
    expect(html).not.toContain('/api/auth/status')
    expect(html).not.toContain('__dshbIsLoopbackHooked')
  })

  it('dshb-debug 屏幕错误面板已移除（0.1.51）', () => {
    const html = installLoopbackCompat('<html><head></head><body></body></html>')
    expect(html).not.toContain('dshb-debug-panel')
    expect(html).not.toContain('dshb-debug')
  })
})

describe('登录限速（需求 1.5）', () => {
  it('5 次失败后锁定', () => {
    const limiter = new LoginRateLimiter()
    for (let i = 0; i < 5; i++) {
      limiter.recordFailure('1.2.3.4')
    }
    expect(limiter.isLocked('1.2.3.4')).toBe(true)
  })
  it('锁定前 4 次仍可用', () => {
    const limiter = new LoginRateLimiter()
    for (let i = 0; i < 4; i++) limiter.recordFailure('5.6.7.8')
    expect(limiter.isLocked('5.6.7.8')).toBe(false)
  })
  it('成功后清除计数', () => {
    const limiter = new LoginRateLimiter()
    for (let i = 0; i < 3; i++) limiter.recordFailure('9.0.0.1')
    limiter.recordSuccess('9.0.0.1')
    expect(limiter.isLocked('9.0.0.1')).toBe(false)
  })
  it('不同 IP 独立计数', () => {
    const limiter = new LoginRateLimiter()
    for (let i = 0; i < 5; i++) limiter.recordFailure('1.1.1.1')
    expect(limiter.isLocked('1.1.1.1')).toBe(true)
    expect(limiter.isLocked('2.2.2.2')).toBe(false)
  })
})
