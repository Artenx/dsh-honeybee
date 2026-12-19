import { createRequire } from 'node:module'
import type { Client as Ssh2Client, ConnectConfig } from 'ssh2'

/**
 * DSH 0.3 的插件加载器会拦截 ESM 依赖解析；ssh2 是 CommonJS 包，某些加载
 * 顺序下 `import { Client } from 'ssh2'` 会拿到不含 Client 的命名空间。
 * 用 createRequire 直接取 CJS exports，并兼容 default 包装。
 */
const ssh2Module = createRequire(import.meta.url)('ssh2') as typeof import('ssh2') & {
  default?: typeof import('ssh2')
}
const Client = ssh2Module.Client ?? ssh2Module.default?.Client
if (typeof Client !== 'function') throw new Error('ssh2 Client export is unavailable')

export interface SshAuthConfig {
  kind: 'password' | 'key' | 'agent'
  keyPath?: string
}

export interface SshJumpHop {
  host: string
  port?: number
  username?: string
  keyPath?: string
}

export interface SshTarget {
  host: string
  port: number
  username: string
  auth: SshAuthConfig
  jump?: SshJumpHop[]
}

export interface SshSecrets {
  password?: string
  privateKey?: string
  passphrase?: string
}

export type SshErrorCategory = 'auth' | 'network' | 'hostkey' | 'timeout' | 'unknown'

export interface SshConnectionError extends Error {
  category: SshErrorCategory
  cause?: unknown
}

const HANDSHAKE_TIMEOUT_MS = 30_000
const KEEPALIVE_INTERVAL_MS = 15_000
const MAX_RETRIES = 5
const BASE_DELAY_MS = 500

export function classifySshError(err: unknown): SshErrorCategory {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase()
  if (msg.includes('all configured authentication methods failed') || msg.includes('auth') || msg.includes('password') || msg.includes('publickey')) return 'auth'
  if (msg.includes('host key') || msg.includes('man-in-the-middle') || msg.includes('fingerprint')) return 'hostkey'
  if (msg.includes('timed out') || msg.includes('timeout') || msg.includes('ready timeout')) return 'timeout'
  if (msg.includes('econnrefused') || msg.includes('econnreset') || msg.includes('enotfound') || msg.includes('connect') || msg.includes('network')) return 'network'
  return 'unknown'
}

export function toConnectionError(err: unknown): SshConnectionError {
  const category = classifySshError(err)
  const message = err instanceof Error ? err.message : String(err)
  const e = new Error(message) as SshConnectionError
  e.category = category
  e.cause = err
  return e
}

export function buildConnectConfig(target: SshTarget, secrets: SshSecrets): ConnectConfig {
  const cfg: ConnectConfig = {
    host: target.host,
    port: target.port,
    username: target.username,
    readyTimeout: HANDSHAKE_TIMEOUT_MS,
    // A frozen half-open TCP connection must be detected: after 3 missed
    // keepalives ssh2 emits close/error so getClient() can rebuild.
    keepaliveInterval: KEEPALIVE_INTERVAL_MS,
    keepaliveCountMax: 3,
  }
  switch (target.auth.kind) {
    case 'password':
      if (secrets.password) cfg.password = secrets.password
      break
    case 'key':
      if (secrets.privateKey) {
        cfg.privateKey = secrets.privateKey
        if (secrets.passphrase) cfg.passphrase = secrets.passphrase
      }
      break
    case 'agent':
      cfg.agent = process.env.SSH_AUTH_SOCK ?? undefined
      break
  }
  return cfg
}

export class SshConnection {
  private client: Ssh2Client | null = null
  private connecting: Promise<Ssh2Client> | null = null
  private closed = false

  constructor(
    private readonly target: SshTarget,
    private readonly secrets: SshSecrets,
  ) {}

  async getClient(): Promise<Ssh2Client> {
    if (this.closed) throw toConnectionError(new Error('connection closed'))
    if (this.client) return this.client
    if (this.connecting) return this.connecting
    this.connecting = this.connectWithRetry()
    try {
      return await this.connecting
    } finally {
      this.connecting = null
    }
  }

  /**
   * Discard the current client after an operation-level fault (for example a
   * timed-out channel or SFTP request on a frozen connection) so the next
   * getClient() performs a fresh handshake instead of reusing a dead socket.
   */
  invalidate(): void {
    if (this.closed) return
    const client = this.client
    this.client = null
    if (client) {
      try {
        client.end()
      } catch {
        // client already torn down
      }
    }
  }

  private async connectWithRetry(): Promise<Ssh2Client> {
    let lastErr: unknown
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (this.closed) throw toConnectionError(new Error('connection closed'))
      try {
        const client = await this.connectOnce()
        this.client = client
        return client
      } catch (err) {
        lastErr = err
        const cat = classifySshError(err)
        if (cat === 'auth' || cat === 'hostkey') throw toConnectionError(err)
        if (attempt < MAX_RETRIES) {
          const delay = BASE_DELAY_MS * Math.pow(2, attempt)
          await new Promise((r) => setTimeout(r, delay))
          continue
        }
      }
    }
    throw toConnectionError(lastErr)
  }

  private connectOnce(): Promise<Ssh2Client> {
    return new Promise((resolve, reject) => {
      const client = new Client()
      let settled = false
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        fn()
      }
      client.once('ready', () => finish(() => {
        // Drop the cached client when the underlying socket dies so the next
        // getClient() reconnects instead of handing out a dead connection.
        client.once('close', () => {
          if (this.client === client) this.client = null
        })
        client.once('error', () => {
          if (this.client === client) this.client = null
        })
        resolve(client)
      }))
      client.on('error', (err: unknown) => {
        try {
          client.end()
        } catch {
          // client already torn down
        }
        finish(() => reject(err))
      })
      client.connect(buildConnectConfig(this.target, this.secrets))
    })
  }

  close(): void {
    this.closed = true
    this.connecting = null
    if (this.client) {
      try {
        this.client.end()
      } catch {}
      this.client = null
    }
  }
}
