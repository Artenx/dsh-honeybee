import { describe, expect, it, vi } from 'vitest'
import type { HostCommandRunner } from '../../src/exec-docker/docker-backend.js'
import { provisionContainer, removeManagedContainers } from '../../src/exec-docker/provision.js'

describe('Docker container provisioning cleanup', () => {
  it('clears a stale same-name container and retries docker run', async () => {
    let runConflict = true
    const runner: HostCommandRunner = {
      run: vi.fn(async (argv: string[]) => {
        if (argv[1] === 'pull') return { code: 0, stdout: '', stderr: '' }
        if (argv[1] === 'rm') return { code: 0, stdout: '', stderr: '' }
        if (argv[1] === 'run') {
          if (runConflict) {
            runConflict = false
            return {
              code: 1,
              stdout: '',
              stderr: 'docker: Error response from daemon: Conflict. The container name "/dshb-node" is already in use.',
            }
          }
          return { code: 0, stdout: 'container-id', stderr: '' }
        }
        if (argv[1] === 'inspect') {
          return argv[argv.length - 1] === 'dshb-node'
            ? { code: 1, stdout: '', stderr: 'Error: No such object: dshb-node' }
            : { code: 0, stdout: 'true', stderr: '' }
        }
        return { code: 0, stdout: '', stderr: '' }
      }),
    }

    const result = await provisionContainer(runner, { image: 'alpine:latest', name: 'dshb-node' })

    expect(result.containerId).toBe('container-id')
    expect(runner.run).toHaveBeenCalledWith(['docker', 'rm', '-f', 'dshb-node'])
  })

  it('uses an existing local image without pulling', async () => {
    const runner: HostCommandRunner = {
      run: vi.fn(async (argv: string[]) => {
        if (argv[1] === 'image') return { code: 0, stdout: 'image-id', stderr: '' }
        if (argv[1] === 'pull') return { code: 1, stdout: '', stderr: 'registry unavailable' }
        if (argv[1] === 'run') return { code: 0, stdout: 'container-id', stderr: '' }
        if (argv[1] === 'inspect') {
          return argv[argv.length - 1] === 'dshb-node'
            ? { code: 1, stdout: '', stderr: 'Error: No such object: dshb-node' }
            : { code: 0, stdout: 'true', stderr: '' }
        }
        return { code: 0, stdout: '', stderr: '' }
      }),
    }

    const result = await provisionContainer(runner, { image: 'local/image:tag', name: 'dshb-node', restart: 'always' })

    expect(result.containerId).toBe('container-id')
    expect(runner.run).not.toHaveBeenCalledWith(['docker', 'pull', 'local/image:tag'])
    expect(runner.run).toHaveBeenCalledWith(expect.arrayContaining(['docker', 'run', '--restart', 'always']))
  })

  it('updates resource limits on an existing running container', async () => {
    const runner: HostCommandRunner = {
      run: vi.fn(async (argv: string[]) => {
        if (argv[1] === 'inspect') {
          return { code: 0, stdout: 'container-id\ttrue\tlocal/image:tag\t500000000\t134217728\tno', stderr: '' }
        }
        if (argv[1] === 'update') return { code: 0, stdout: 'container-id', stderr: '' }
        return { code: 1, stdout: '', stderr: 'unexpected command' }
      }),
    }

    const result = await provisionContainer(runner, {
      image: 'local/image:tag',
      name: 'dshb-node',
      cpus: 1,
      memoryMB: 256,
      restart: 'always',
    })

    expect(result.containerId).toBe('container-id')
    expect(runner.run).toHaveBeenCalledWith([
      'docker',
      'update',
      '--cpus',
      '1',
      '--memory',
      '268435456',
      '--restart',
      'always',
      'dshb-node',
    ])
    expect(runner.run).toHaveBeenCalledTimes(2)
  })

  it('treats missing containers as already cleaned during node deletion', async () => {
    const runner: HostCommandRunner = {
      run: vi.fn(async () => ({ code: 1, stdout: '', stderr: 'Error: No such container: missing' })),
    }

    await expect(removeManagedContainers(runner, 'node-id', 'container-id')).resolves.toBeUndefined()
    expect(runner.run).toHaveBeenCalledWith(['docker', 'rm', '-f', 'container-id'])
    expect(runner.run).toHaveBeenCalledWith(['docker', 'rm', '-f', 'dshb-node-id'])
  })
})
