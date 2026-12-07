import type { DockerBackend } from './docker-backend.js'

interface SshExecutorLike {
  exec(argv: string[], cwd: string, env?: Record<string, string>, stdinData?: Buffer): Promise<{ code: number; stdout: string; stderr: string }>
  pty(argv: string[], cwd: string, env: Record<string, string>, cols: number, rows: number, terminalType?: string): Promise<{ channel: NodeJS.ReadWriteStream; resize: (cols: number, rows: number) => void; kill: () => void }>
}

export class RemoteDockerCli implements DockerBackend {
  constructor(
    private readonly ssh: SshExecutorLike,
    private readonly containerId: string,
  ) {}

  async exec(argv: string[], cwd: string, env: Record<string, string> = {}, stdinData?: Buffer): Promise<{ code: number; stdout: string; stderr: string }> {
    const envFlags = Object.entries(env)
      .filter(([, value]) => value !== undefined && value !== 'undefined')
      .map(([key, value]) => ['-e', `${key}=${value}`])
      .flat()
    return this.ssh.exec(['docker', 'exec', '-w', cwd, ...envFlags, this.containerId, ...argv], '/', {}, stdinData)
  }

  async execShell(command: string, cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
    return this.ssh.exec(['docker', 'exec', '-w', cwd, this.containerId, 'sh', '-c', command], '/')
  }

  async readFile(path: string): Promise<Buffer> {
    const quoted = `'${path.replace(/'/g, "'\\''")}'`
    const result = await this.ssh.exec(['docker', 'exec', this.containerId, 'sh', '-c', `base64 ${quoted}`], '/')
    if (result.code !== 0) throw new Error(result.stderr || `failed to read file: ${path}`)
    return Buffer.from(result.stdout, 'base64')
  }

  async readFileRange(path: string, offset: number, length: number): Promise<Buffer> {
    if (length === 0) return Buffer.alloc(0)
    const quoted = `'${path.replace(/'/g, "'\\''")}'`
    const command = `set -o pipefail; dd if=${quoted} iflag=skip_bytes,count_bytes skip=${offset} count=${length} status=none | base64`
    const result = await this.ssh.exec(['docker', 'exec', this.containerId, 'sh', '-c', command], '/')
    if (result.code !== 0) throw new Error(result.stderr || `failed to read file range: ${path}`)
    return Buffer.from(result.stdout, 'base64')
  }

  async writeFile(path: string, content: Buffer | string): Promise<void> {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const b64 = data.toString('base64')
    await this.ssh.exec(['docker', 'exec', this.containerId, 'sh', '-c', `printf '%s' '${b64}' | base64 -d > '${path.replace(/'/g, "'\\''")}'`], '/')
  }

  async listDir(path: string): Promise<Array<{ name: string; isDir: boolean; isFile: boolean; isSymlink: boolean; size: number; mtime: number }>> {
    const result = await this.ssh.exec(['docker', 'exec', this.containerId, 'ls', '-1pa', path], '/')
    return result.stdout
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => {
        const name = line.replace(/[/@*]$/, '').trim()
        if (!name || name === '.' || name === '..') return null
        const isDir = line.endsWith('/')
        const isSymlink = line.endsWith('@')
        return { name, isDir, isFile: !isDir && !isSymlink, isSymlink, size: 0, mtime: 0 }
      })
      .filter((e): e is NonNullable<typeof e> => e !== null)
  }

  async stat(path: string): Promise<{ size: number; mtime: number; isDirectory: boolean; isFile: boolean; isSymlink: boolean } | undefined> {
    const result = await this.ssh.exec(['docker', 'exec', this.containerId, 'stat', '-L', '-c', '%s %Y %F', path], '/')
    const line = result.stdout.trim()
    if (!line) return undefined
    const parts = line.split(/\s+/)
    if (parts.length < 3) return undefined
    const size = Number(parts[0])
    const mtime = Number(parts[1]) * 1000
    const ftype = parts.slice(2).join(' ')
    return { size, mtime, isDirectory: ftype.includes('directory'), isFile: ftype.includes('regular'), isSymlink: ftype.includes('symbolic link') }
  }

  async lstat(path: string): Promise<{ size: number; mtime: number; isDirectory: boolean; isFile: boolean; isSymlink: boolean } | undefined> {
    const result = await this.ssh.exec(['docker', 'exec', this.containerId, 'stat', '-c', '%s %Y %F', path], '/')
    const line = result.stdout.trim()
    if (!line) return undefined
    const parts = line.split(/\s+/)
    if (parts.length < 3) return undefined
    const size = Number(parts[0])
    const mtime = Number(parts[1]) * 1000
    const ftype = parts.slice(2).join(' ')
    return { size, mtime, isDirectory: ftype.includes('directory'), isFile: ftype.includes('regular'), isSymlink: ftype.includes('symbolic link') }
  }

  async mkdir(path: string): Promise<void> {
    await this.ssh.exec(['docker', 'exec', this.containerId, 'mkdir', '-p', path], '/')
  }

  async remove(path: string): Promise<void> {
    await this.ssh.exec(['docker', 'exec', this.containerId, 'rm', '-f', path], '/')
  }

  async rename(src: string, dest: string): Promise<void> {
    await this.ssh.exec(['docker', 'exec', this.containerId, 'mv', src, dest], '/')
  }

  async ensureRg(): Promise<void> {
    const result = await this.ssh.exec(['docker', 'exec', this.containerId, 'sh', '-c', 'command -v rg || echo __missing__'], '/')
    if (result.stdout.includes('__missing__')) {
      await this.ssh.exec(['docker', 'exec', this.containerId, 'sh', '-c', 'apk add --no-cache ripgrep 2>/dev/null || apt-get install -y ripgrep 2>/dev/null || true'], '/')
    }
  }

  async pty(argv: string[], cwd: string, cols: number, rows: number, env: Record<string, string> = {}, terminalType = 'xterm-256color'): Promise<{ stream: NodeJS.ReadWriteStream; resize: (c: number, r: number) => void; kill: () => void }> {
    const envFlags = Object.entries(env)
      .filter(([, value]) => value !== undefined && value !== 'undefined')
      .map(([key, value]) => ['-e', `${key}=${value}`])
      .flat()
    const pty = await this.ssh.pty(
      ['docker', 'exec', '-it', '-w', cwd, ...envFlags, this.containerId, ...argv],
      '/',
      {},
      cols,
      rows,
      terminalType,
    )
    return { stream: pty.channel, resize: pty.resize, kill: pty.kill }
  }
}
