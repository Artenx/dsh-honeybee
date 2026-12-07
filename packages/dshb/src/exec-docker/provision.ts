import type { HostCommandRunner } from './docker-backend.js'

export interface ProvisionConfig {
  image: string
  cpus?: number
  memoryMB?: number
  restart?: 'no' | 'always' | 'unless-stopped' | 'on-failure'
  name?: string
}

export interface ProvisionResult {
  containerId: string
  name: string
}

export type ProvisionStage = 'pull' | 'create' | 'wait' | 'ready'

interface CommandResult {
  code: number
  stdout: string
  stderr: string
}

function commandText(result: CommandResult): string {
  return `${result.stderr}\n${result.stdout}`
}

function isContainerNameConflict(result: CommandResult): boolean {
  return /already in use|container name .* is already in use/i.test(commandText(result))
}

function isMissingContainer(result: CommandResult): boolean {
  return /No such (container|object)/i.test(commandText(result))
}

export async function removeContainer(runner: HostCommandRunner, containerId: string): Promise<void> {
  const result = await runner.run(['docker', 'rm', '-f', containerId])
  if (result.code !== 0 && !isMissingContainer(result)) {
    throw new Error(`删除容器失败: ${result.stderr.trim() || result.stdout.trim()}`)
  }
}

/**
 * 删除节点关联容器：containerId 可能因 provision 中断而未回写，因此同时按
 * 固定容器名 dshb-<nodeId> 兜底。不存在的目标视为已清理。
 */
export async function removeManagedContainers(
  runner: HostCommandRunner,
  nodeId: string,
  containerId?: string,
): Promise<void> {
  const targets = [...new Set([containerId, `dshb-${nodeId}`].filter((value): value is string => Boolean(value)))]
  for (const target of targets) await removeContainer(runner, target)
}

const TOOLS_BOOTSTRAP_TIMEOUT_MS = 90_000

const TOOLS_BOOTSTRAP_SCRIPT = [
  'export DEBIAN_FRONTEND=noninteractive',
  'if command -v apt-get >/dev/null 2>&1; then apt-get update -qq && apt-get install -y -qq ripgrep git',
  'elif command -v apk >/dev/null 2>&1; then apk add --no-cache ripgrep git',
  'elif command -v dnf >/dev/null 2>&1; then dnf install -y ripgrep git',
  'elif command -v yum >/dev/null 2>&1; then yum install -y ripgrep git',
  'else exit 127',
  'fi',
].join('; ')

/**
 * 容器内最好努力安装 rg/git：上游工具层依赖 ripgrep 与 git，但多数基础镜像
 * 不自带。已具备则直接返回；缺失时按发行版包管理器安装，失败或超时都不阻塞
 * 容器就绪，仅影响搜索/git 工具可用性。
 */
export async function ensureContainerTools(
  runner: HostCommandRunner,
  containerId: string,
  onStage?: (stage: ProvisionStage, detail?: string) => void,
): Promise<boolean> {
  const probe = await runner.run(['docker', 'exec', containerId, 'sh', '-c', 'command -v rg >/dev/null 2>&1 && command -v git >/dev/null 2>&1'])
  if (probe.code === 0) return true
  onStage?.('wait', '正在容器内安装 ripgrep 与 git')
  const install = await Promise.race([
    runner.run(['docker', 'exec', containerId, 'sh', '-c', TOOLS_BOOTSTRAP_SCRIPT]),
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      const timer = setTimeout(() => resolve({ code: 124, stdout: '', stderr: 'timeout' }), TOOLS_BOOTSTRAP_TIMEOUT_MS)
      if (typeof timer.unref === 'function') timer.unref()
    }),
  ])
  return install.code === 0
}

export async function provisionContainer(
  runner: HostCommandRunner,
  config: ProvisionConfig,
  onStage?: (stage: ProvisionStage, detail?: string) => void,
  timeoutMs = 60_000,
): Promise<ProvisionResult> {
  const name = config.name ?? `dshb-${Date.now()}`
  const desiredNanoCpus = config.cpus ? Math.round(config.cpus * 1_000_000_000) : 0
  const desiredMemoryBytes = config.memoryMB && config.memoryMB >= 6 ? config.memoryMB * 1024 * 1024 : 0
  const desiredRestart = config.restart ?? 'no'
  const createArgs = ['docker', 'run', '-d', '--name', name]
  if (config.cpus) createArgs.push('--cpus', String(config.cpus))
  if (config.memoryMB && config.memoryMB >= 6) createArgs.push('-m', `${config.memoryMB}m`)
  createArgs.push('--restart', desiredRestart)
  createArgs.push(config.image, 'sh', '-c', 'while :; do sleep 3600; done')
  const createContainer = async (): Promise<{ code: number; stdout: string; stderr: string }> => {
    const result = await runner.run(createArgs)
    if (result.code !== 0 && isContainerNameConflict(result)) {
      // 上一轮 provision 中断或 containerId 未回写时可能留下同名容器，
      // 固定名 dshb-<nodeId> 会阻止新容器创建。清理同名残留后重试一次。
      await removeContainer(runner, name)
      return await runner.run(createArgs)
    }
    return result
  }

  const inspectExisting = await runner.run(['docker', 'inspect', '--format', '{{.Id}}\t{{.State.Running}}\t{{.Config.Image}}\t{{.HostConfig.NanoCpus}}\t{{.HostConfig.Memory}}\t{{.HostConfig.RestartPolicy.Name}}', name])
  if (inspectExisting.code === 0) {
    const parts = inspectExisting.stdout.trim().split('\t')
    const [containerId, running] = parts
    const image = parts[2] ?? config.image
    const currentNanoCpus = parts[3] ?? String(desiredNanoCpus)
    const currentMemoryBytes = parts[4] ?? String(desiredMemoryBytes)
    const currentRestart = parts[5] ?? desiredRestart
    if (image !== config.image) {
      await removeContainer(runner, name)
    } else {
      if ((Number(currentNanoCpus) || 0) !== desiredNanoCpus || (Number(currentMemoryBytes) || 0) !== desiredMemoryBytes || currentRestart !== desiredRestart) {
        const update = await runner.run([
          'docker',
          'update',
          '--cpus',
          String(config.cpus ?? 0),
          '--memory',
          String(desiredMemoryBytes),
          '--restart',
          desiredRestart,
          name,
        ])
        if (update.code !== 0) throw new Error(`容器配置更新失败: ${update.stderr.trim() || update.stdout.trim()}`)
      }
      if (running === 'true') {
        await ensureContainerTools(runner, containerId ?? name, onStage)
        onStage?.('ready', `容器 ${name} 已在运行`)
        return { containerId: containerId ?? name, name }
      }
      const startResult = await runner.run(['docker', 'start', name])
      if (startResult.code === 0) {
        await ensureContainerTools(runner, containerId ?? name, onStage)
        onStage?.('ready', `容器 ${name} 已重新启动`)
        return { containerId: containerId ?? name, name }
      }
    }
  }

  const localImage = await runner.run(['docker', 'image', 'inspect', config.image])
  if (localImage.code !== 0) {
    onStage?.('pull', `拉取镜像 ${config.image}`)
    const pull = await runner.run(['docker', 'pull', config.image])
    if (pull.code !== 0) throw new Error(`镜像拉取失败: ${pull.stderr.trim() || pull.stdout.trim()}`)
  }

  onStage?.('create', `创建容器`)
  const create = await createContainer()
  if (create.code !== 0) throw new Error(`容器创建失败: ${create.stderr.trim() || create.stdout.trim()}`)
  const containerId = create.stdout.trim()
  if (!containerId) throw new Error('容器创建失败：无容器 ID')

  onStage?.('wait', `等待容器就绪`)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const inspect = await runner.run(['docker', 'inspect', '--format', '{{.State.Running}}', containerId])
    if (inspect.stdout.trim() === 'true') {
      await ensureContainerTools(runner, containerId, onStage)
      onStage?.('ready', `容器 ${name} 就绪`)
      return { containerId, name }
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(`容器启动超时（${Math.round(timeoutMs / 1000)} 秒）`)
}

export async function listContainers(runner: HostCommandRunner): Promise<Array<{ id: string; name: string; status: string; image: string }>> {
  const result = await runner.run(['docker', 'ps', '--format', '{{.ID}}\t{{.Names}}\t{{.Status}}\t{{.Image}}'])
  if (result.code !== 0) return []
  return result.stdout
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const [id, name, status, image] = line.split('\t')
      return { id: id?.trim() ?? '', name: name?.trim() ?? '', status: status?.trim() ?? '', image: image?.trim() ?? '' }
    })
}
