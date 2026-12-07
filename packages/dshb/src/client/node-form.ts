export interface FormState {
  name: string
  connectionKind: 'local' | 'ssh'
  runtimeKind: 'host' | 'docker'
  host: string
  port: string
  username: string
  authKind: 'password' | 'key' | 'agent'
  password: string
  privateKey: string
  passphrase: string
  keyPath: string
  dockerImage: string
  dockerCpus: string
  dockerMemory: string
  autoRestart: boolean
}

export function buildNodePayload(form: FormState): Record<string, unknown> {
  const isRemote = form.connectionKind === 'ssh'
  const isDocker = form.runtimeKind === 'docker'
  const resources = form.dockerCpus || form.dockerMemory
    ? {
        ...(form.dockerCpus ? { cpus: Number(form.dockerCpus) || undefined } : {}),
        ...(form.dockerMemory ? { memoryMB: Number(form.dockerMemory) || undefined } : {}),
      }
    : undefined
  return {
    name: form.name.trim(),
    connection: isRemote
      ? {
          kind: 'ssh',
          host: form.host.trim(),
          port: Number(form.port) || 22,
          username: form.username.trim(),
          auth: { kind: form.authKind, ...(form.keyPath.trim() ? { keyPath: form.keyPath.trim() } : {}) },
        }
      : { kind: 'local' },
    runtime: isDocker
      ? {
          kind: 'docker',
          mode: 'managed' as const,
          ...(form.dockerImage.trim() ? { image: form.dockerImage.trim() } : {}),
          ...(resources ? { resources } : {}),
          restart: form.autoRestart ? 'always' : 'no',
        }
      : { kind: 'host' },
    secrets: isRemote
      ? {
          ...(form.password ? { password: form.password } : {}),
          ...(form.privateKey ? { privateKey: form.privateKey } : {}),
          ...(form.passphrase ? { passphrase: form.passphrase } : {}),
        }
      : undefined,
  }
}

export const EMPTY_FORM: FormState = {
  name: '',
  connectionKind: 'ssh',
  runtimeKind: 'host',
  host: '',
  port: '22',
  username: '',
  authKind: 'password',
  password: '',
  privateKey: '',
  passphrase: '',
  keyPath: '',
  dockerImage: '',
  dockerCpus: '',
  dockerMemory: '',
  autoRestart: false,
}
