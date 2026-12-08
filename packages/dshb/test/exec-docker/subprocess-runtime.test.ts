import { describe, expect, it, vi } from 'vitest'
import { DockerSubprocessRuntime } from '../../src/exec-docker/process-provider.js'

describe('Docker subprocess runtime', () => {
  it('exposes stdout, stderr and collected output for ripgrep', async () => {
    const client = {
      exec: vi.fn(async () => ({ code: 0, stdout: 'match\n', stderr: 'warn\n' })),
    }
    const runtime = new DockerSubprocessRuntime(client as never)
    const handle = runtime.spawn({
      argv: ['/host/ripgrep/bin/rg', '--json', 'pattern'],
      cwd: '/root',
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      graceMs: 1000,
      env: { DSH_SESSION_ID: 'session-1', GIT_DIR: undefined as unknown as string },
    })
    const outcome = await handle.done
    expect(outcome).toEqual({ exitCode: 0, signal: null })
    expect(client.exec).toHaveBeenCalledWith(['rg', '--json', 'pattern'], '/root', { DSH_SESSION_ID: 'session-1' })
    expect(handle.collected.stdout?.readFrom(0)).toEqual({ text: 'match\n', nextOffset: 6, lossy: false })
    expect(handle.collected.stderr?.readFrom(0)).toEqual({ text: 'warn\n', nextOffset: 5, lossy: false })
    await expect(handle.waitForExit()).resolves.toBe(true)
  })

  it('keeps the Host process alive when exec fails before any stream consumer', async () => {
    const client = {
      exec: vi.fn(async () => {
        throw new Error('ssh/docker exec failed')
      }),
    }
    const runtime = new DockerSubprocessRuntime(client as never)
    const handle = runtime.spawn({
      argv: ['bash', '-c', 'echo hi'],
      cwd: '/root',
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      graceMs: 1000,
    })

    await expect(handle.done).rejects.toThrow('ssh/docker exec failed')
    // A failed exec destroys stdout/stderr with the error. Without the no-op
    // 'error' listeners this tick would emit an unhandled 'error' event and
    // terminate the process that also hosts the DSH web server.
    await new Promise((resolve) => setTimeout(resolve, 100))
  })
})
