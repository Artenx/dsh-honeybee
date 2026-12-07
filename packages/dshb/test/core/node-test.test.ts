import { describe, expect, it, vi } from 'vitest'
import { testNode } from '../../src/core/test.js'
import type { NodeProfile } from '../../src/core/node-registry.js'

describe('节点连接测试', () => {
  it('Docker 测试接收完整节点档案', async () => {
    const node: NodeProfile = {
      id: 'n1234567890ab',
      name: 'local-container',
      type: 'local-docker',
      docker: { mode: 'managed', image: 'alpine:latest' },
      createdAt: '2026-12-06T00:00:00.000Z',
      updatedAt: '2026-12-06T00:00:00.000Z',
    }
    const setStatus = vi.fn()
    const registry = {
      get: vi.fn(() => node),
      setStatus,
      getSecrets: vi.fn(async () => undefined),
    }
    const dockerTester = {
      test: vi.fn(async () => ({ ok: true, reachable: true })),
    }

    const report = await testNode(registry as never, node.id, undefined, undefined, dockerTester)

    expect(report).toEqual({ ok: true, reachable: true })
    expect(dockerTester.test).toHaveBeenCalledWith(node)
    expect(setStatus).toHaveBeenCalledWith(node.id, expect.objectContaining({ reachable: true }))
  })
})
