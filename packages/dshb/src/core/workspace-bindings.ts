import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, normalize, posix, sep } from 'node:path'

export interface WorkspaceBinding {
  mirrorPath: string
  nodeId: string
  remotePath: string
  workspaceId?: string
}

export interface BindingHit {
  nodeId: string
  remotePath: string
}

function dshHome(): string {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

/**
 * 归一化宿主侧镜像路径。使用平台相关的 path.normalize，Windows（含正斜杠
 * 输入）与 POSIX 各自得到规范形式；旧实现只处理 '/'，Windows 路径永远
 * 无法命中前缀匹配。
 */
function normalizeMirrorPath(path: string): string {
  const normalized = normalize(path)
  const trimmed = normalized.length > 1 && normalized.endsWith(sep) ? normalized.slice(0, -1) : normalized
  return trimmed || normalized
}

/** 远端路径恒为远端主机上的 POSIX 绝对路径，与本地平台无关。 */
function normalizeRemoteBindingPath(path: string): string {
  const normalized = posix.normalize(path)
  const trimmed = normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
  return trimmed || normalized
}

function parseBindings(content: string): WorkspaceBinding[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error('Invalid JSON in workspace-bindings.json')
  }
  if (!Array.isArray(parsed)) throw new Error('workspace-bindings.json must contain an array')
  return parsed.map((value): WorkspaceBinding => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Invalid workspace binding entry')
    }
    const binding = value as Record<string, unknown>
    if (typeof binding.mirrorPath !== 'string' || !binding.mirrorPath ||
      typeof binding.nodeId !== 'string' || !binding.nodeId ||
      typeof binding.remotePath !== 'string' || !binding.remotePath ||
      (binding.workspaceId !== undefined && typeof binding.workspaceId !== 'string')) {
      throw new Error('Invalid workspace binding entry')
    }
    return {
      mirrorPath: normalizeMirrorPath(binding.mirrorPath),
      nodeId: binding.nodeId,
      remotePath: normalizeRemoteBindingPath(binding.remotePath),
      ...(binding.workspaceId === undefined ? {} : { workspaceId: binding.workspaceId }),
    }
  })
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

export class WorkspaceBindingsStore {
  private bindings: WorkspaceBinding[] = []
  private loaded = false

  private file(): string {
    return join(dshHome(), 'dshb', 'workspace-bindings.json')
  }

  private load(): void {
    if (this.loaded) return
    // 只有「文件不存在」才视为空存储。任何其他读失败（IO 错误、半写入、
    // 权限、损坏 JSON）都必须抛出：一旦静默当作空列表，导出侧的会话资格
    // 清点会把所有会话判为已删除并生成墓碑传播给对端，随后任何一次
    // save() 还会把清空结果写回磁盘，造成不可恢复的数据丢失。
    // 失败不置 loaded：后续调用重试读取，错误持续可见。
    let content: string
    try {
      content = readFileSync(this.file(), 'utf8')
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') {
        this.loaded = true
        this.bindings = []
        return
      }
      throw error
    }
    const bindings = parseBindings(content)
    this.loaded = true
    this.bindings = bindings
  }

  private save(): void {
    const file = this.file()
    mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 })
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(this.bindings, null, 2), { mode: 0o600 })
    renameSync(tmp, file)
    chmodSync(file, 0o600)
  }

  add(binding: Omit<WorkspaceBinding, 'mirrorPath'> & { mirrorPath: string }): void {
    this.load()
    const mirrorPath = normalizeMirrorPath(binding.mirrorPath)
    this.bindings = this.bindings.filter((b) => normalizeMirrorPath(b.mirrorPath) !== mirrorPath)
    this.bindings.push({ ...binding, mirrorPath, remotePath: normalizeRemoteBindingPath(binding.remotePath) })
    this.save()
  }

  remove(mirrorPath: string): void {
    this.load()
    const target = normalizeMirrorPath(mirrorPath)
    this.bindings = this.bindings.filter((b) => normalizeMirrorPath(b.mirrorPath) !== target)
    this.save()
  }

  list(): WorkspaceBinding[] {
    this.load()
    return this.bindings.map((b) => ({ ...b }))
  }

  resolve(path: string): BindingHit | undefined {
    this.load()
    const target = normalizeMirrorPath(path)
    let best: WorkspaceBinding | undefined
    for (const b of this.bindings) {
      const root = normalizeMirrorPath(b.mirrorPath)
      if (target === root || target.startsWith(root + sep)) {
        if (!best || root.length > normalizeMirrorPath(best.mirrorPath).length) best = b
      }
    }
    if (!best) return undefined
    const root = normalizeMirrorPath(best.mirrorPath)
    const remoteRoot = normalizeRemoteBindingPath(best.remotePath)
    // 镜像侧后缀统一转成 POSIX 分隔符：远端路径是远端主机上的 POSIX 路径。
    const relative = target.slice(root.length).split(sep).filter(Boolean).join('/')
    return { nodeId: best.nodeId, remotePath: normalizeRemoteBindingPath(`${remoteRoot}/${relative}`) }
  }

  mirrorRoot(nodeId: string, slug: string): string {
    return join(dshHome(), 'dshb', 'mirrors', nodeId, slug)
  }
}
