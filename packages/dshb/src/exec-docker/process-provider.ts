import { PassThrough } from 'node:stream'
import type { DockerBackend } from './docker-backend.js'
import type { ShellExecRequest, ShellExecSpec, ShellProcess, ShellRunResult } from '@deepseek-ai/dsh-shell'
import { SubprocessExecutableNotFoundError, type CollectedOutput, type SubprocessHandle, type SubprocessOutcome, type SubprocessSpawnSpec, type SubprocessTerminalEnvironment, type SubprocessTerminalHandle, type SubprocessTerminalSpawnSpec } from '@deepseek-ai/dsh-subprocess'

export class DockerShellExecutor {
  constructor(private readonly client: DockerBackend) {}

  resolve(request: ShellExecRequest): ShellExecSpec {
    return {
      command: request.command,
      workdir: request.workdir ?? '/',
      timeoutMs: request.timeoutMs ?? 60_000,
      stdoutMaxBytes: request.stdoutMaxBytes ?? 1024 * 1024,
      signal: request.signal,
      stdin: request.stdin,
      env: request.env,
      sandboxPolicy: request.sandboxPolicy,
    } as ShellExecSpec
  }

  async run(spec: ShellExecSpec): Promise<ShellRunResult> {
    const result = await this.client.exec(['bash', '-c', spec.command], spec.workdir, (spec.env ?? {}) as Record<string, string>, spec.stdin !== undefined ? Buffer.from(spec.stdin) : undefined)
    const collect = (text: string): CollectedOutput => ({ text, truncated: false })
    return {
      exitCode: result.code,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: spec.timeoutMs,
      stdout: collect(result.stdout),
      stderr: collect(result.stderr),
    } as unknown as ShellRunResult
  }

  start(spec: ShellExecSpec): ShellProcess {
    const promise = this.run(spec)
    return {
      pid: -1,
      done: promise,
      kill: () => {
        void promise
      },
    } as unknown as ShellProcess
  }
}

function normalizeDockerArgv(argv: readonly string[]): string[] {
  const next = [...argv]
  const executable = next[0]
  if (typeof executable === 'string' && executable.startsWith('/')) {
    if (executable.endsWith('/rg')) next[0] = 'rg'
    else if (executable.endsWith('/git')) next[0] = 'git'
    else next[0] = executable.slice(executable.lastIndexOf('/') + 1)
  }
  return next
}

function normalizeDockerEnv(env: Readonly<Record<string, string | undefined>> = {}): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && value !== 'undefined') result[key] = value
  }
  return result
}

function createCollectedReader(getBuffer: () => Buffer) {
  return {
    readFrom(fromByte: number) {
      const buffer = getBuffer()
      const offset = Math.max(0, Math.min(fromByte, buffer.byteLength))
      return { text: buffer.subarray(offset).toString('utf8'), nextOffset: buffer.byteLength, lossy: false }
    },
  }
}

export class DockerSubprocessRuntime {
  constructor(private readonly client: DockerBackend) {}

  async terminalEnvironment(signal?: AbortSignal): Promise<SubprocessTerminalEnvironment> {
    signal?.throwIfAborted()
    const script = `user=$(id -un); shell=$(getent passwd "$user" 2>/dev/null | cut -d: -f7); if [ -z "$shell" ]; then shell=$(awk -F: -v user="$user" '$1 == user {print $7; exit}' /etc/passwd); fi; printf "%s" "$shell"`
    const result = await this.client.exec(['sh', '-c', script], '/')
    signal?.throwIfAborted()
    const defaultShell = result.stdout.trim().split('\n')[0]
    return { platform: 'posix', ...(defaultShell ? { defaultShell } : {}) }
  }

  async resolveExecutable(command: string, env: Readonly<Record<string, string>> = {}, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted()
    const result = await this.client.exec(['sh', '-c', 'command -v "$1"', 'sh', command], '/', { ...env })
    signal?.throwIfAborted()
    const path = result.stdout.trim().split('\n')[0]
    if (result.code !== 0 || !path) throw new SubprocessExecutableNotFoundError(`executable not found in Docker node: ${command}`)
    return path
  }

  spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    // A failed exec destroys both streams with its error before any consumer can
    // attach a listener; without a listener Node emits an unhandled 'error' event
    // and the whole Host process exits. Keep the error internals swallowed here:
    // consumers still observe the failure through `done`.
    stdout.on('error', () => {})
    stderr.on('error', () => {})
    let stdoutBuffer = Buffer.alloc(0)
    let stderrBuffer = Buffer.alloc(0)
    const promise = this.client.exec(normalizeDockerArgv(spec.argv), spec.cwd, normalizeDockerEnv(spec.env))
    const done = (async () => {
      try {
        const result = await promise
        stdoutBuffer = Buffer.concat([stdoutBuffer, Buffer.from(result.stdout)])
        stderrBuffer = Buffer.concat([stderrBuffer, Buffer.from(result.stderr)])
        stdout.end(Buffer.from(result.stdout))
        stderr.end(Buffer.from(result.stderr))
        return { exitCode: result.code, signal: null as NodeJS.Signals | null }
      } catch (error) {
        stdout.destroy(error instanceof Error ? error : new Error(String(error)))
        stderr.destroy(error instanceof Error ? error : new Error(String(error)))
        throw error
      }
    })()
    const handle: SubprocessHandle = {
      stdin: undefined,
      stdout,
      stderr,
      control: undefined,
      collected: {
        stdout: createCollectedReader(() => stdoutBuffer),
        stderr: createCollectedReader(() => stderrBuffer),
      },
      done,
      terminate: () => {
        stdout.destroy()
        stderr.destroy()
      },
      waitForExit: async () => {
        await done.catch(() => {})
        return true
      },
    }
    return handle as unknown as SubprocessHandle
  }

  async spawnTerminal(spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> {
    if (spec.signal?.aborted) throw spec.signal.reason
    const pty = await this.client.pty(spec.argv as string[], spec.cwd, spec.cols, spec.rows, spec.env, spec.terminalType)
    if (spec.signal?.aborted) {
      pty.kill()
      throw spec.signal.reason
    }
    let settled = false
    const done = new Promise<SubprocessOutcome>((resolve, reject) => {
      const finish = (): void => {
        if (settled) return
        settled = true
        resolve({ exitCode: null, signal: null })
      }
      pty.stream.once('end', finish)
      pty.stream.once('close', finish)
      pty.stream.once('error', reject)
    })
    const handle: SubprocessTerminalHandle = {
      pid: -1,
      output: pty.stream as unknown as import('node:stream').Readable,
      done,
      write: (data) => new Promise<void>((resolve, reject) => {
        pty.stream.write(data, (error) => error ? reject(error) : resolve())
      }),
      resize: async (cols, rows) => pty.resize(cols, rows),
      inspectForeground: async () => undefined,
      inspectActivity: async () => ({ state: 'unknown', revision: 0 }),
      signalForeground: async () => { throw new Error('foreground signaling is unsupported for Docker terminals') },
      terminate: async () => {
        pty.kill()
        await done.catch(() => {})
      },
    }
    return handle
  }
}
