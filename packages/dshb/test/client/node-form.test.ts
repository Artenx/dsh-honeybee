import { describe, expect, it } from 'vitest'
import { EMPTY_FORM, buildNodePayload } from '../../src/client/node-form.js'

describe('节点两轴表单', () => {
  it('本地宿主只提交两轴连接与运行环境', () => {
    const payload = buildNodePayload({
      ...EMPTY_FORM,
      name: 'local-host',
      connectionKind: 'local',
      runtimeKind: 'host',
    })
    expect(payload.connection).toEqual({ kind: 'local' })
    expect(payload.runtime).toEqual({ kind: 'host' })
    expect(payload.secrets).toBeUndefined()
    expect(payload.type).toBeUndefined()
    expect(payload.ssh).toBeUndefined()
    expect(payload.docker).toBeUndefined()
  })

  it('SSH Docker 提交连接凭据、容器镜像、资源限制与重启策略', () => {
    const payload = buildNodePayload({
      ...EMPTY_FORM,
      name: ' build ',
      connectionKind: 'ssh',
      runtimeKind: 'docker',
      host: '10.0.0.8',
      port: '2200',
      username: 'root',
      authKind: 'key',
      keyPath: '~/.ssh/id_ed25519',
      privateKey: 'secret-key',
      passphrase: 'secret-pass',
      dockerImage: 'node:24',
      dockerCpus: '2',
      dockerMemory: '1024',
      autoRestart: true,
    })
    expect(payload.name).toBe('build')
    expect(payload.connection).toMatchObject({
      kind: 'ssh',
      host: '10.0.0.8',
      port: 2200,
      username: 'root',
      auth: { kind: 'key', keyPath: '~/.ssh/id_ed25519' },
    })
    expect(payload.runtime).toEqual({
      kind: 'docker',
      mode: 'managed',
      image: 'node:24',
      resources: { cpus: 2, memoryMB: 1024 },
      restart: 'always',
    })
    expect(payload.secrets).toEqual({ privateKey: 'secret-key', passphrase: 'secret-pass' })
    expect(payload.type).toBeUndefined()
  })

  it('关闭自动重启时提交 restart=no', () => {
    const payload = buildNodePayload({
      ...EMPTY_FORM,
      name: 'local-container',
      connectionKind: 'local',
      runtimeKind: 'docker',
      autoRestart: false,
    })
    expect(payload.runtime).toMatchObject({ kind: 'docker', restart: 'no' })
  })
})
