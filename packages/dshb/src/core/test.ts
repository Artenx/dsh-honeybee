import { createConnection } from 'node:net'
import type { NodeProfile, NodeRegistry, NodeSsh, NodeTestReport } from './node-registry.js'
import { legacyNodeFields, normalizeNodeProfile } from './node-model.js'

export interface SshHandshakeTester {
  test(
    target: { host: string; port: number; username: string; auth: NodeSsh['auth']; jump?: NodeSsh['jump'] },
    secrets: { password?: string; privateKey?: string; passphrase?: string },
  ): Promise<{ ok: boolean; error?: string; category?: string }>
}

export function testReachability(host: string, port: number, timeoutMs = 5000): Promise<NodeTestReport> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (report: NodeTestReport) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(report)
    }
    const socket = createConnection({ host, port })
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish({ ok: true, reachable: true }))
    socket.once('timeout', () => finish({ ok: false, reachable: false, error: 'connection timed out' }))
    socket.once('error', (err) =>
      finish({ ok: false, reachable: false, error: err instanceof Error ? err.message : String(err) }),
    )
  })
}

export interface NodeTestOverrides {
  ssh?: NodeSsh
  secrets?: { password?: string; privateKey?: string; passphrase?: string }
}

export interface DockerNodeTester {
  test(node: NodeProfile): Promise<NodeTestReport>
}

export async function testNode(
  registry: NodeRegistry,
  id: string,
  sshTester?: SshHandshakeTester,
  overrides?: NodeTestOverrides,
  dockerTester?: DockerNodeTester,
): Promise<NodeTestReport> {
  const node = registry.get(id)
  if (!node) return { ok: false, error: `node ${id} not found` }
  const model = normalizeNodeProfile(node)
  const legacy = legacyNodeFields(model)
  if (model.connection.kind === 'local' && model.runtime.kind === 'host') {
    registry.setStatus(id, { reachable: true, lastCheckedAt: new Date().toISOString() })
    return { ok: true, reachable: true }
  }
  if (model.connection.kind === 'local') {
    let report: NodeTestReport
    if (dockerTester) {
      report = await dockerTester.test(node)
    } else {
      report = { ok: true, reachable: true }
    }
    registry.setStatus(id, {
      reachable: report.reachable,
      lastCheckedAt: new Date().toISOString(),
      error: report.error,
    })
    return report
  }
  {
    const ssh = overrides?.ssh ?? legacy.ssh
    if (!ssh) return { ok: false, error: 'node has no ssh config' }
    let report: NodeTestReport
    if (sshTester) {
      const savedSecrets = (await registry.getSecrets(id)) ?? {}
      const secrets = overrides?.secrets
        ? {
            password: overrides.secrets.password || savedSecrets.password,
            privateKey: overrides.secrets.privateKey || savedSecrets.privateKey,
            passphrase: overrides.secrets.passphrase || savedSecrets.passphrase,
          }
        : savedSecrets
      const t = await sshTester.test(
        { host: ssh.host, port: ssh.port, username: ssh.username, auth: ssh.auth, jump: ssh.jump },
        secrets,
      )
      report = { ok: t.ok, reachable: t.ok, error: t.error, ...(t.category ? { category: t.category } : {}) }
    } else {
      report = await testReachability(ssh.host, ssh.port)
    }
    if (report.ok && model.runtime.kind === 'docker' && dockerTester) {
      report = await dockerTester.test({ ...node, ssh })
    }
    registry.setStatus(id, {
      reachable: report.reachable,
      lastCheckedAt: new Date().toISOString(),
      error: report.error,
    })
    return report
  }
}
