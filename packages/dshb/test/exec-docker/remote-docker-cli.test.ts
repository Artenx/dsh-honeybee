import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { RemoteDockerCli } from '../../src/exec-docker/remote-docker-cli.js'

describe('RemoteDockerCli portability', () => {
  it('lists directories without GNU ls options and filters dot entries', async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: './\n../\nfoo/\nbar\nlink@\n', stderr: '' }))
    const cli = new RemoteDockerCli({ exec }, 'container-id')

    const entries = await cli.listDir('/tmp')

    expect(exec).toHaveBeenCalledWith(['docker', 'exec', 'container-id', 'ls', '-1pa', '/tmp'], '/')
    expect(entries.map((entry) => entry.name)).toEqual(['foo', 'bar', 'link'])
    expect(entries[0]).toMatchObject({ isDir: true, isFile: false })
    expect(entries[2]).toMatchObject({ isDir: false, isFile: false, isSymlink: true })
  })

  it('uses POSIX sh for container shell commands', async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }))
    const cli = new RemoteDockerCli({ exec }, 'container-id')

    await cli.execShell('echo ok', '/')

    expect(exec).toHaveBeenCalledWith(['docker', 'exec', '-w', '/', 'container-id', 'sh', '-c', 'echo ok'], '/')
  })

  it('opens an interactive Docker exec through the SSH PTY', async () => {
    const channel = new PassThrough()
    const resize = vi.fn()
    const kill = vi.fn()
    const ssh = {
      exec: vi.fn(),
      pty: vi.fn(async () => ({ channel, resize, kill })),
    }
    const cli = new RemoteDockerCli(ssh, 'container-id')

    const terminal = await cli.pty(['bash'], '/workspace', 100, 30, { FOO: 'bar' }, 'xterm-256color')

    expect(ssh.pty).toHaveBeenCalledWith(
      ['docker', 'exec', '-it', '-w', '/workspace', '-e', 'FOO=bar', 'container-id', 'bash'],
      '/',
      {},
      100,
      30,
      'xterm-256color',
    )
    expect(terminal.stream).toBe(channel)
    terminal.resize(120, 40)
    terminal.kill()
    expect(resize).toHaveBeenCalledWith(120, 40)
    expect(kill).toHaveBeenCalledOnce()
  })
})
