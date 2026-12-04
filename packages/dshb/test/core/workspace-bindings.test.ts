import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceBindingsStore } from '../../src/core/workspace-bindings.js'

const homes: string[] = []

afterEach(() => {
  for (const _home of homes.splice(0)) delete process.env.DSH_HOME
})

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'dshb-bindings-'))
  process.env.DSH_HOME = home
  homes.push(home)
  return home
}

function writeFile(home: string, relative: string, content: string): void {
  mkdirSync(join(home, 'dshb'), { recursive: true, mode: 0o700 })
  writeFileSync(join(home, 'dshb', relative), content, 'utf8')
}

describe('workspace bindings store', () => {
  it('treats a missing store as empty', () => {
    makeHome()
    const store = new WorkspaceBindingsStore()
    expect(store.list()).toEqual([])
    expect(store.resolve('/mirror/whatever')).toBeUndefined()
  })

  it('adds, lists, and removes bindings', () => {
    makeHome()
    const store = new WorkspaceBindingsStore()
    store.add({ mirrorPath: '/mirror/a/', nodeId: 'node-a', remotePath: '/srv/a/', workspaceId: 'ws-a' })
    store.add({ mirrorPath: '/mirror/b', nodeId: 'node-b', remotePath: '/srv/b' })
    expect(store.list()).toHaveLength(2)
    store.remove('/mirror/a')
    expect(store.list()).toHaveLength(1)
    expect(store.list()[0]).toMatchObject({ mirrorPath: '/mirror/b', remotePath: '/srv/b' })
  })

  it('resolves the longest mirror prefix and maps the suffix onto the remote root', () => {
    makeHome()
    const store = new WorkspaceBindingsStore()
    store.add({ mirrorPath: '/mirror/node-a', nodeId: 'node-a', remotePath: '/srv/a' })
    store.add({ mirrorPath: '/mirror/node-a/deep', nodeId: 'node-a-deep', remotePath: '/srv/deep' })

    expect(store.resolve('/mirror/node-a')).toEqual({ nodeId: 'node-a', remotePath: '/srv/a' })
    expect(store.resolve('/mirror/node-a/sub/file.txt')).toEqual({ nodeId: 'node-a', remotePath: '/srv/a/sub/file.txt' })
    expect(store.resolve('/mirror/node-a/deep/file.txt')).toEqual({ nodeId: 'node-a-deep', remotePath: '/srv/deep/file.txt' })
    expect(store.resolve('/mirror/other/file.txt')).toBeUndefined()
  })

  it('rejects a corrupt bindings file instead of silently acting empty', () => {
    makeHome()
    const home = process.env.DSH_HOME as string
    writeFile(home, 'workspace-bindings.json', '{"mirrorPath": truncated')
    const store = new WorkspaceBindingsStore()
    expect(() => store.list()).toThrow()
    expect(() => store.resolve('/mirror/a')).toThrow()
    // 坏文件必须保留在磁盘上，等用户手动恢复；不能被 save() 覆盖。
    expect(() => store.add({ mirrorPath: '/mirror/a', nodeId: 'node-a', remotePath: '/srv/a' })).toThrow()
  })

  it('rejects a non-array bindings payload', () => {
    makeHome()
    const home = process.env.DSH_HOME as string
    writeFile(home, 'workspace-bindings.json', '{"mirrorPath": "/mirror/a"}')
    const store = new WorkspaceBindingsStore()
    expect(() => store.list()).toThrow()
  })

  it('persists bindings across store instances', () => {
    makeHome()
    const first = new WorkspaceBindingsStore()
    first.add({ mirrorPath: '/mirror/a', nodeId: 'node-a', remotePath: '/srv/a', workspaceId: 'ws-a' })
    const second = new WorkspaceBindingsStore()
    expect(second.list()).toHaveLength(1)
    expect(second.resolve('/mirror/a/file.txt')).toEqual({ nodeId: 'node-a', remotePath: '/srv/a/file.txt' })
  })
})
