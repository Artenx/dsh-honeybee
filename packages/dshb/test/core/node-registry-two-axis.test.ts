import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { NodeRegistry } from '../../src/core/node-registry.js'

const TMP_HOME = '/tmp/dshb-test-node-registry-two-axis'
const NODES_PATH = join(TMP_HOME, 'dshb', 'nodes.json')
const mockCredentials = {
  readRecord: async () => undefined,
  modifyRecord: async () => ({ kind: 'grant', payload: {} }),
  deleteRecord: async () => {},
}
const ssh = { host: '10.0.0.8', port: 22, username: 'root', auth: { kind: 'agent' as const } }

function readNodes(): Array<Record<string, unknown>> {
  return JSON.parse(readFileSync(NODES_PATH, 'utf8')) as Array<Record<string, unknown>>
}

describe('节点两轴模型持久化与兼容视图', () => {
  beforeEach(() => {
    process.env.DSH_HOME = TMP_HOME
    mkdirSync(join(TMP_HOME, 'dshb'), { recursive: true, mode: 0o700 })
  })
  afterEach(() => {
    try { rmSync(TMP_HOME, { recursive: true, force: true }) } catch {}
  })

  it('新档案只写入 connection/runtime 并派生旧字段', async () => {
    const reg = new NodeRegistry({ credentials: mockCredentials } as never)
    const created = await reg.create({
      name: 'build',
      connection: { kind: 'ssh', ...ssh },
      runtime: { kind: 'docker', mode: 'managed', image: 'node:24' },
    })

    expect(created.type).toBe('remote-docker')
    expect(created.ssh).toMatchObject(ssh)
    expect(created.docker).toMatchObject({ mode: 'managed', image: 'node:24' })
    const model = reg.getModel(created.id)!
    expect(model.connection).toMatchObject({ kind: 'ssh', host: ssh.host })
    expect(model.runtime).toMatchObject({ kind: 'docker', mode: 'managed' })

    const stored = readNodes().find((n) => n.id === created.id)!
    expect(stored.connection).toBeDefined()
    expect(stored.runtime).toBeDefined()
    expect(stored.type).toBeUndefined()
    expect(stored.ssh).toBeUndefined()
    expect(stored.docker).toBeUndefined()
  })

  it('读取旧档案后按两轴归一化，保存时迁移为两轴', async () => {
    writeFileSync(NODES_PATH, JSON.stringify([
      {
        id: 'local',
        name: '默认环境',
        type: 'local-host',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'n111111111111',
        name: 'legacy',
        type: 'remote-docker',
        ssh,
        docker: { mode: 'existing', containerId: 'abc' },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ]))
    const reg = new NodeRegistry({ credentials: mockCredentials } as never)
    expect(reg.get('n111111111111')!.type).toBe('remote-docker')
    expect(reg.getModel('n111111111111')!.connection.kind).toBe('ssh')

    await reg.update('n111111111111', { name: 'legacy-renamed' })
    const stored = readNodes().find((n) => n.id === 'n111111111111')!
    expect(stored.connection).toBeDefined()
    expect(stored.runtime).toBeDefined()
    expect(stored.type).toBeUndefined()
    expect(stored.docker).toBeUndefined()
  })

  it('同一输入混用两轴与旧字段会被拒绝', async () => {
    const reg = new NodeRegistry({ credentials: mockCredentials } as never)
    await expect(reg.create({
      name: 'mixed',
      type: 'remote-ssh',
      connection: { kind: 'ssh', ...ssh },
      runtime: { kind: 'host' },
    })).rejects.toThrow('cannot mix')
  })

  it('更新 runtime 后派生类型同步变化', async () => {
    const reg = new NodeRegistry({ credentials: mockCredentials } as never)
    const created = await reg.create({
      name: 'build',
      connection: { kind: 'ssh', ...ssh },
      runtime: { kind: 'host' },
    })
    expect(created.type).toBe('remote-ssh')

    const updated = await reg.update(created.id, {
      runtime: { kind: 'docker', mode: 'existing', containerId: 'abc' },
    })
    expect(updated.type).toBe('remote-docker')
    expect(reg.getModel(created.id)!.runtime.kind).toBe('docker')
  })

  it('默认环境节点以两轴 local+host 创建', () => {
    const reg = new NodeRegistry({ credentials: mockCredentials } as never)
    const model = reg.getModel('local')!
    expect(model.connection).toEqual({ kind: 'local' })
    expect(model.runtime).toEqual({ kind: 'host' })
  })

  it('默认环境节点拒绝切换连接方式或运行环境', async () => {
    const reg = new NodeRegistry({ credentials: mockCredentials } as never)
    await expect(reg.update('local', {
      runtime: { kind: 'docker', mode: 'managed' },
    })).rejects.toThrow('默认环境节点不可修改')
  })
})
