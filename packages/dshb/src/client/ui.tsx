import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { CSSProperties, ReactElement } from 'react'
import { useCallback, useEffect, useState } from 'react'
import { DirectoryFlowOccupant } from './directory-flow.js'
import { installMobile } from './mobile.js'
import { installMenuAnchorFallback } from './menu-anchor-fallback.js'
import { registerWorkspaceInstructionMenu } from './workspace-instruction-menu.js'
import { installRemoteCatalogEntry } from './remote-catalog.js'
import { installRemoteSessionEntry } from './remote-session.js'
import { installRemoteWorkspacesSection } from './remote-workspaces.js'
import { installWorkspaceNodeBadges } from './workspace-node-badge.js'
import { openRemoteSessionFromHash } from './remote-session-bootstrap.js'
import { SyncPeersSection } from './sync-peers.js'
import { SyncOfflineSection } from './sync-offline.js'
import { EMPTY_FORM, buildNodePayload, type FormState } from './node-form.js'

export const inject = ['connection', 'workspaces', 'slots', 'layout', 'conversation', 'sessions', 'uiWorkspace']

const SECTION_ID = 'dshb-nodes'

interface NodeProfileView {
  id: string
  name: string
  type: 'local-host' | 'local-docker' | 'remote-ssh' | 'remote-docker'
  connection?: { kind: 'local' } | { kind: 'ssh'; host: string; port: number; username: string; auth: { kind: 'password' | 'key' | 'agent'; keyPath?: string } }
  runtime?: { kind: 'host' } | { kind: 'docker'; mode: string; containerId?: string; image?: string; resources?: { cpus?: number; memoryMB?: number }; restart?: 'no' | 'always' | 'unless-stopped' | 'on-failure' }
  ssh?: {
    host: string
    port: number
    username: string
    auth: { kind: 'password' | 'key' | 'agent'; keyPath?: string }
  }
  docker?: {
    image?: string
    containerId?: string
    mode?: string
    resources?: { cpus?: number; memoryMB?: number }
    restart?: 'no' | 'always' | 'unless-stopped' | 'on-failure'
  }
  hasSecret: { hasPassword: boolean; hasKey: boolean; hasPassphrase: boolean }
  status?: { reachable?: boolean; lastCheckedAt?: string; error?: string }
  provision?: { state: 'provisioning' | 'ready' | 'failed' | 'stopped'; error?: string; containerId?: string; updatedAt: string }
  sync?: { importedVia?: 'peer' | 'offline'; sourceName?: string; pendingRemoval: boolean; credentialsRequired?: boolean }
}

interface SshConfigEntryView {
  host: string
  port: number
  username: string
  identityFile?: string
  hasIdentityFile: boolean
  hasProxyJump: boolean
}

function nodeConnectionKind(node: NodeProfileView): 'local' | 'ssh' {
  if (node.connection) return node.connection.kind
  return node.type === 'remote-ssh' || node.type === 'remote-docker' ? 'ssh' : 'local'
}

function nodeRuntimeKind(node: NodeProfileView): 'host' | 'docker' {
  if (node.runtime) return node.runtime.kind
  return node.type === 'local-docker' || node.type === 'remote-docker' ? 'docker' : 'host'
}

function nodeKindLabel(node: NodeProfileView): string {
  const type = nodeConnectionKind(node) === 'ssh' ? 'remote' : 'local'
  const runtime = nodeRuntimeKind(node) === 'docker' ? 'docker' : 'host'
  return type === 'local' && runtime === 'host'
    ? '默认环境（本地）'
    : type === 'remote' && runtime === 'host'
      ? '远程宿主机'
      : type === 'local' && runtime === 'docker'
        ? '本地 Docker'
        : '远程 Docker'
}

type Notice = { kind: 'ok' | 'error'; text: string } | undefined

const inputStyle: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '0 10px',
  height: 32,
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 8,
  fontSize: 14,
  fontFamily: 'inherit',
  background: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  outline: 'none',
}
const buttonStyle: CSSProperties = {
  boxSizing: 'border-box',
  height: 36,
  padding: '0 14px',
  borderRadius: 18,
  fontSize: 14,
  lineHeight: '22px',
  fontFamily: 'inherit',
  cursor: 'pointer',
  border: 'none',
  display: 'inline-flex',
  justifyContent: 'center',
  alignItems: 'center',
  gap: 4,
}
const primaryButtonStyle: CSSProperties = {
  ...buttonStyle,
  background: 'var(--dsw-alias-button-primary-fill)',
  color: 'var(--dsw-alias-label-primary-foreground)',
}
const secondaryButtonStyle: CSSProperties = {
  ...buttonStyle,
  border: '1px solid var(--dsw-alias-border-l2)',
  color: 'var(--dsw-alias-label-primary)',
  background: 'transparent',
}
const dangerOutlineButtonStyle: CSSProperties = {
  ...buttonStyle,
  border: '1px solid var(--dsw-alias-state-error-primary)',
  color: 'var(--dsw-alias-state-error-primary)',
  background: 'transparent',
}
const compactButtonStyle: CSSProperties = {
  ...buttonStyle,
  height: 32,
  padding: '0 14px',
  borderRadius: 8,
  fontSize: 13,
  lineHeight: '18px',
}
const compactPrimaryButtonStyle: CSSProperties = {
  ...compactButtonStyle,
  background: 'var(--dsw-alias-button-primary-fill)',
  color: 'var(--dsw-alias-label-primary-foreground)',
}
const compactSecondaryButtonStyle: CSSProperties = {
  ...compactButtonStyle,
  border: '1px solid var(--dsw-alias-border-l2)',
  color: 'var(--dsw-alias-label-primary)',
  background: 'transparent',
}
const compactDangerButtonStyle: CSSProperties = {
  ...compactButtonStyle,
  border: '1px solid var(--dsw-alias-state-error-primary)',
  color: 'var(--dsw-alias-state-error-primary)',
  background: 'transparent',
}
const segmentedControlStyle: CSSProperties = {
  display: 'flex',
  gap: 2,
  padding: 2,
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 8,
  background: 'var(--dsw-alias-bg-layer-1)',
}
const segmentButtonStyle = (active: boolean, disabled: boolean): CSSProperties => ({
  ...buttonStyle,
  flex: 1,
  minWidth: 0,
  height: 32,
  padding: '0 10px',
  borderRadius: 6,
  border: active ? '1px solid var(--dsw-alias-border-l2)' : '1px solid transparent',
  background: active ? 'var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover))' : 'transparent',
  color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary, var(--dsw-alias-label-tertiary))',
  fontWeight: active ? 600 : 400,
  whiteSpace: 'nowrap',
  opacity: disabled ? 0.55 : 1,
  cursor: disabled ? 'not-allowed' : 'pointer',
})

function useNodes(reloadKey: number): NodeProfileView[] {
  const [nodes, setNodes] = useState<NodeProfileView[]>([])
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch('/api/dshb/nodes')
        if (!res.ok) return
        const data = (await res.json()) as { nodes?: NodeProfileView[] }
        if (!cancelled) setNodes(data.nodes ?? [])
      } catch {}
    })()
    return () => {
      cancelled = true
    }
  }, [reloadKey])
  return nodes
}

export function NodeSection(_props: PropsRuntime<'settings.section'>): ReactElement {
  const [reloadKey, setReloadKey] = useState(0)
  const [panel, setPanel] = useState<'nodes' | 'sync' | 'offline'>('nodes')
  const nodes = useNodes(reloadKey)
  const [selectedId, setSelectedId] = useState<string | 'new'>('new')
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [notice, setNotice] = useState<Notice>(undefined)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<string | undefined>(undefined)
  const [sshConfigEntries, setSshConfigEntries] = useState<SshConfigEntryView[]>([])
  const [dockerBusy, setDockerBusy] = useState(false)

  const flash = useCallback((n: Notice) => {
    setNotice(n)
    if (n) setTimeout(() => setNotice(undefined), 6000)
  }, [])

  const reload = useCallback(() => {
    setReloadKey((k) => k + 1)
    window.dispatchEvent(new Event('dshb:nodes-changed'))
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/dshb/ssh-config')
        if (!res.ok) return
        const data = (await res.json()) as { entries?: SshConfigEntryView[] }
        setSshConfigEntries(data.entries ?? [])
      } catch {}
    })()
  }, [])

  const selectNode = useCallback(
    (id: string | 'new') => {
      setSelectedId(id)
      setTestResult(undefined)
      setTesting(false)
      setDockerBusy(false)
      if (id === 'new') {
        setForm(EMPTY_FORM)
        return
      }
      const node = nodes.find((n) => n.id === id)
      if (!node) return
      const ssh = node.connection?.kind === 'ssh' ? node.connection : node.ssh
      const docker = node.runtime?.kind === 'docker' ? node.runtime : node.docker
      setForm({
        name: node.name,
        connectionKind: nodeConnectionKind(node),
        runtimeKind: nodeRuntimeKind(node),
        host: ssh?.host ?? '',
        port: String(ssh?.port ?? 22),
        username: ssh?.username ?? '',
        authKind: ssh?.auth.kind ?? 'password',
        password: '',
        privateKey: '',
        passphrase: '',
        keyPath: ssh?.auth.keyPath ?? '',
        dockerImage: docker?.image ?? '',
        dockerCpus: docker?.resources?.cpus != null ? String(docker?.resources?.cpus) : '',
        dockerMemory: docker?.resources?.memoryMB != null ? String(docker?.resources?.memoryMB) : '',
        autoRestart: docker?.restart !== undefined && docker.restart !== 'no',
      })
    },
    [nodes],
  )

  const importSshConfig = useCallback((entry: SshConfigEntryView) => {
    setForm((f) => ({
      ...f,
      connectionKind: 'ssh',
      host: entry.host,
      port: String(entry.port),
      username: entry.username,
      authKind: entry.hasIdentityFile ? 'key' : f.authKind,
      keyPath: entry.identityFile ?? f.keyPath,
      name: f.name || entry.host,
    }))
    setTestResult(undefined)
    flash({ kind: 'ok', text: `已从 ~/.ssh/config 导入 ${entry.host}` })
  }, [flash])

  const save = useCallback(async () => {
    if (!form.name.trim()) {
      flash({ kind: 'error', text: '请填写节点名称' })
      return
    }
    setBusy(true)
    try {
      const payload = buildNodePayload(form)
      const url = selectedId === 'new' ? '/api/dshb/nodes' : `/api/dshb/nodes/${selectedId}`
      const res = await fetch(url, {
        method: selectedId === 'new' ? 'POST' : 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = (await res.json()) as { ok?: boolean; error?: string; node?: NodeProfileView }
      if (res.ok && data.ok) {
        flash({ kind: 'ok', text: selectedId === 'new' ? '节点已创建' : '节点已保存' })
        reload()
        if (data.node) setSelectedId(data.node.id)
      } else {
        flash({ kind: 'error', text: data.error ?? '保存失败' })
      }
    } catch {
      flash({ kind: 'error', text: '网络错误' })
    } finally {
      setBusy(false)
    }
  }, [form, selectedId, flash, reload])

  const remove = useCallback(async () => {
    if (selectedId === 'new') return
    setBusy(true)
    try {
      const res = await fetch(`/api/dshb/nodes/${selectedId}`, { method: 'DELETE' })
      const data = (await res.json()) as { ok?: boolean; error?: string }
      if (res.ok && data.ok) {
        flash({ kind: 'ok', text: '节点已删除' })
        setSelectedId('new')
        setForm(EMPTY_FORM)
        reload()
      } else {
        flash({ kind: 'error', text: data.error ?? '删除失败' })
      }
    } catch {
      flash({ kind: 'error', text: '删除失败' })
    } finally {
      setBusy(false)
    }
  }, [selectedId, flash, reload])

  const test = useCallback(async () => {
    if (form.connectionKind === 'local' && form.runtimeKind === 'host') {
      flash({ kind: 'error', text: '本地节点无需测试连接' })
      return
    }
    const isRemote = form.connectionKind === 'ssh'
    if (isRemote && !form.host.trim()) {
      flash({ kind: 'error', text: '请填写宿主机地址' })
      return
    }
    setTesting(true)
    setTestResult(undefined)
    try {
      const payload = isRemote ? {
        ssh: {
          host: form.host.trim(),
          port: Number(form.port) || 22,
          username: form.username.trim(),
          auth: { kind: form.authKind, ...(form.keyPath.trim() ? { keyPath: form.keyPath.trim() } : {}) },
        },
        secrets: {
          ...(form.password ? { password: form.password } : {}),
          ...(form.privateKey ? { privateKey: form.privateKey } : {}),
          ...(form.passphrase ? { passphrase: form.passphrase } : {}),
        },
      } : {}
      const url = selectedId === 'new' ? '/api/dshb/nodes/test-unsaved' : `/api/dshb/nodes/${selectedId}/test`
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = (await res.json()) as { ok?: boolean; report?: { ok?: boolean; reachable?: boolean; error?: string; category?: string } }
      const r = data.report
      if (r?.ok && r.reachable) {
        setTestResult('连接成功')
      } else {
        const cat = r?.category ? `（${r.category}）` : ''
        setTestResult(`${r?.error ?? '连接失败'}${cat}`)
      }
      reload()
    } catch {
      setTestResult('网络错误')
    } finally {
      setTesting(false)
    }
  }, [form, selectedId, reload])

  const dockerAction = useCallback(async (action: 'restart' | 'stop' | 'start' | 'provision') => {
    if (selectedId === 'new') return
    if (action === 'provision') {
      setDockerBusy(true)
      try {
        const res = await fetch(`/api/dshb/docker/${selectedId}/provision`, { method: 'POST' })
        const data = (await res.json()) as { ok?: boolean; error?: string; containerId?: string }
        if (res.ok && data.ok) {
          flash({ kind: 'ok', text: `容器已就绪：${data.containerId?.slice(0, 12) ?? ''}` })
        } else {
          flash({ kind: 'error', text: data.error ?? '拉起失败' })
        }
        reload()
      } catch {
        flash({ kind: 'error', text: '网络错误' })
      } finally {
        setDockerBusy(false)
      }
      return
    }
    setDockerBusy(true)
    try {
      const res = await fetch(`/api/dshb/docker/${selectedId}/${action}`, { method: 'POST' })
      const data = (await res.json()) as { ok?: boolean; error?: string }
      if (res.ok && data.ok) {
        flash({ kind: 'ok', text: action === 'restart' ? '容器已重启' : action === 'stop' ? '容器已停止' : '容器已启动' })
      } else {
        flash({ kind: 'error', text: data.error ?? '操作失败' })
      }
      reload()
    } catch {
      flash({ kind: 'error', text: '网络错误' })
    } finally {
      setDockerBusy(false)
    }
  }, [selectedId, flash, reload])

  const selectedNode = selectedId === 'new' ? undefined : nodes.find((n) => n.id === selectedId)

  return (
    <>
    <style>{`
      @media (max-width:767px){
        .dshb-node-section{flex-direction:column!important}
        .dshb-node-section>div:first-child{width:100%!important;border-right:none!important;border-bottom:1px solid var(--dsw-alias-border-l2);padding-right:0!important;padding-bottom:12px;margin-bottom:12px}
        .dshb-node-section>div:last-child{max-width:100%!important}
        .dshb-form-row{flex-direction:column!important;gap:8px!important}
        .dshb-form-row>label{width:100%!important;flex:none!important}
      }
    `}</style>
    <div className="dshb-node-section" style={{ display: 'flex', gap: 20, minHeight: 320, overflow: 'hidden', maxWidth: '100%', width: '100%', boxSizing: 'border-box' }}>
      <div style={{ width: 200, flexShrink: 0, borderRight: '1px solid var(--dsw-alias-border-l2)', paddingRight: 16, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <button type="button" onClick={() => { setPanel('nodes'); selectNode('new') }} style={{ ...secondaryButtonStyle, width: '100%', marginBottom: 10, borderRadius: 8, background: panel !== 'offline' ? 'var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover))' : 'transparent' }}>
          节点列表
        </button>
        <div style={{ flex: '0 1 auto', minHeight: 0, maxHeight: 'min(60vh, 480px)', overflowY: 'auto' }}>
        {nodes.map((n) => (
          <div
            key={n.id}
            onClick={() => { setPanel('nodes'); selectNode(n.id) }}
            style={{
              padding: '8px 10px',
              borderRadius: 6,
              cursor: 'pointer',
              marginBottom: 4,
              background: selectedId === n.id ? 'var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover))' : 'transparent',
              fontSize: 13,
            }}
          >
            <div style={{ fontWeight: 500, display: 'flex', alignItems: 'center', gap: 4 }}>
              {n.name}
              {n.sync?.importedVia === 'peer' && <span aria-label={`同步自 ${n.sync.sourceName ?? 'peer'}`} title={`同步自 ${n.sync.sourceName ?? 'peer'}`} style={{ fontSize: 12, opacity: 0.7 }}>↗</span>}
            </div>
            <div style={{ fontSize: 11, opacity: 0.7, display: 'flex', alignItems: 'center', gap: 4 }}>
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: n.status?.reachable === true ? 'var(--dsw-alias-state-success-primary)' : n.status?.reachable === false ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-dimmed)',
                }}
              />
              {nodeKindLabel(n)}
              <span style={{ marginLeft: 4, color: n.status?.reachable === true ? 'var(--dsw-alias-state-success-primary)' : n.status?.reachable === false ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-dimmed)' }}>
                {n.status?.reachable === true ? '在线' : n.status?.reachable === false ? '离线' : '未知'}
              </span>
            </div>
            {n.provision && (
              <div style={{ fontSize: 11, marginTop: 2, color: n.provision.state === 'ready' ? 'var(--dsw-alias-state-success-primary)' : n.provision.state === 'failed' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-warn-label)' }}>
                {n.provision.state === 'provisioning' ? '容器拉起中…' : n.provision.state === 'ready' ? '容器已就绪' : n.provision.state === 'stopped' ? '容器已停止' : `容器拉起失败：${n.provision.error ?? '未知错误'}`}
              </div>
            )}
            {n.sync?.pendingRemoval && <div style={{ fontSize: 11, marginTop: 2, color: 'var(--dsw-alias-state-warn-label)' }}>等待工作区解绑后删除</div>}
            {n.sync?.credentialsRequired && <div style={{ fontSize: 11, marginTop: 2, color: 'var(--dsw-alias-state-warn-label)' }}>同步源未包含可迁移凭据</div>}
          </div>
        ))}
        {nodes.length === 0 && <div style={{ fontSize: 12, opacity: 0.6 }}>暂无节点</div>}
        </div>
      </div>

      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingBottom: 8, marginBottom: 10, borderBottom: '1px solid var(--dsw-alias-border-l2)' }}>
          <button type="button" onClick={() => { setPanel('nodes'); selectNode('new') }} style={{ ...(panel === 'nodes' ? primaryButtonStyle : secondaryButtonStyle), height: 32, padding: '0 16px', borderRadius: 8 }}>
            新建
          </button>
          <button type="button" onClick={() => setPanel('sync')} style={{ ...(panel === 'sync' ? primaryButtonStyle : secondaryButtonStyle), height: 32, padding: '0 16px', borderRadius: 8 }}>
            同步
          </button>
          <button type="button" onClick={() => setPanel('offline')} style={{ ...(panel === 'offline' ? primaryButtonStyle : secondaryButtonStyle), height: 32, padding: '0 12px', borderRadius: 8 }}>
            导入/导出
          </button>
        </div>
      <div style={{ flex: 1, minWidth: 0, overflowY: 'auto', overflowX: 'hidden' }}>
      {panel === 'sync' ? <>
        <div role="note" style={{ padding: '10px 12px', marginBottom: 12, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-1)' }}>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>节点与会话同步</div>
          <div style={{ fontSize: 12, lineHeight: 1.45, opacity: 0.72 }}>
            通过 SSH 在安装了本插件的DSH实例间同步远端节点配置，支持单向拉取和双向同步，也可选择同步工作区的会话记录。
          </div>
        </div>
        <SyncPeersSection />
      </> : panel === 'offline' ? <SyncOfflineSection onImported={reload} /> : <div style={{ flex: 1, maxWidth: 480, minWidth: 0, overflow: 'hidden' }}>
        {sshConfigEntries.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <label style={{ fontSize: 12, opacity: 0.75, display: 'block', marginBottom: 4 }}>从 ~/.ssh/config 导入</label>
            <select
              style={inputStyle}
              value=""
              onChange={(e) => {
                const entry = sshConfigEntries[Number(e.target.value)]
                if (entry) importSshConfig(entry)
                e.target.value = ''
              }}
            >
              <option value="">选择主机…</option>
              {sshConfigEntries.map((entry, i) => (
                <option key={entry.host} value={i}>
                  {entry.host}:{entry.port}{entry.username ? ` (${entry.username})` : ''}{entry.hasProxyJump ? ' 跳板' : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            节点名称
            <input style={inputStyle} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="例如：构建机" />
          </label>
          <div className="dshb-form-row" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, width: '100%', minWidth: 0 }}>
              <span>节点位置</span>
              <div role="group" aria-label="节点位置" style={segmentedControlStyle}>
                <button
                  type="button"
                  aria-pressed={form.connectionKind === 'local'}
                  disabled={selectedId === 'local'}
                  onClick={() => setForm((f) => ({ ...f, connectionKind: 'local' }))}
                  style={segmentButtonStyle(form.connectionKind === 'local', selectedId === 'local')}
                >
                  本地
                </button>
                <button
                  type="button"
                  aria-pressed={form.connectionKind === 'ssh'}
                  disabled={selectedId === 'local'}
                  onClick={() => setForm((f) => ({ ...f, connectionKind: 'ssh' }))}
                  style={segmentButtonStyle(form.connectionKind === 'ssh', selectedId === 'local')}
                >
                  远程
                </button>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, width: '100%', minWidth: 0 }}>
              <span>运行环境</span>
              <div role="group" aria-label="运行环境" style={segmentedControlStyle}>
                <button
                  type="button"
                  aria-pressed={form.runtimeKind === 'host'}
                  disabled={selectedId === 'local'}
                  onClick={() => setForm((f) => ({ ...f, runtimeKind: 'host' }))}
                  style={segmentButtonStyle(form.runtimeKind === 'host', selectedId === 'local')}
                >
                  宿主机
                </button>
                <button
                  type="button"
                  aria-pressed={form.runtimeKind === 'docker'}
                  disabled={selectedId === 'local'}
                  onClick={() => setForm((f) => ({ ...f, runtimeKind: 'docker' }))}
                  style={segmentButtonStyle(form.runtimeKind === 'docker', selectedId === 'local')}
                >
                  Docker 容器
                </button>
              </div>
              {form.runtimeKind === 'docker' && (
                <div role="note" style={{ fontSize: 11, lineHeight: 1.45, color: 'var(--dsw-alias-label-secondary, var(--dsw-alias-label-tertiary))' }}>
                  宿主机上的 docker 环境需要提前备好，本应用承担容器的创建、启动、停止等操作。
                </div>
              )}
            </div>
          </div>

          {form.connectionKind === 'ssh' && (
            <>
              <div className="dshb-form-row" style={{ display: 'flex', gap: 10 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, flex: 1, minWidth: 0 }}>
                  宿主机地址
                  <input style={inputStyle} value={form.host} onChange={(e) => setForm((f) => ({ ...f, host: e.target.value }))} placeholder="192.168.1.10" />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, width: 90 }}>
                  端口
                  <input style={inputStyle} value={form.port} onChange={(e) => setForm((f) => ({ ...f, port: e.target.value }))} />
                </label>
              </div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                用户名
                <input style={inputStyle} value={form.username} onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))} placeholder="root" />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                认证方式
                <select style={inputStyle} value={form.authKind} onChange={(e) => setForm((f) => ({ ...f, authKind: e.target.value as FormState['authKind'] }))}>
                  <option value="password">密码</option>
                  <option value="key">私钥</option>
                  <option value="agent">ssh-agent</option>
                </select>
              </label>
              {form.authKind === 'password' && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                  密码{selectedNode?.hasSecret.hasPassword ? '（已保存，留空保持不变）' : ''}
                  <input style={inputStyle} type="password" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} autoComplete="new-password" />
                </label>
              )}
              {form.authKind === 'key' && (
                <>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                    私钥内容{selectedNode?.hasSecret.hasKey ? '（已保存，留空保持不变）' : ''}
                    <textarea style={{ ...inputStyle, minHeight: 90, resize: 'vertical' }} value={form.privateKey} onChange={(e) => setForm((f) => ({ ...f, privateKey: e.target.value }))} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                    私钥 passphrase（可选）
                    <input style={inputStyle} type="password" value={form.passphrase} onChange={(e) => setForm((f) => ({ ...f, passphrase: e.target.value }))} autoComplete="new-password" />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                    或私钥文件路径（可选，优先使用内容）
                    <input style={inputStyle} value={form.keyPath} onChange={(e) => setForm((f) => ({ ...f, keyPath: e.target.value }))} placeholder="~/.ssh/id_ed25519" />
                  </label>
                </>
              )}
            </>
          )}

          {form.runtimeKind === 'docker' && (
            <>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                镜像地址
                <input style={inputStyle} value={form.dockerImage} onChange={(e) => setForm((f) => ({ ...f, dockerImage: e.target.value }))} placeholder="alpine:latest" />
              </label>
              <div className="dshb-form-row" style={{ display: 'flex', gap: 10 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, flex: 1, minWidth: 0 }}>
                  CPU 核数（可选）
                  <input style={inputStyle} value={form.dockerCpus} onChange={(e) => setForm((f) => ({ ...f, dockerCpus: e.target.value }))} placeholder="2" />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, flex: 1, minWidth: 0 }}>
                  内存 MB（可选）
                  <input style={inputStyle} value={form.dockerMemory} onChange={(e) => setForm((f) => ({ ...f, dockerMemory: e.target.value }))} placeholder="512" />
                </label>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ fontSize: 13 }}>自动重启</span>
                  <span style={{ fontSize: 12, opacity: 0.65 }}>使用 Docker restart=always</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={form.autoRestart}
                  onClick={() => setForm((f) => ({ ...f, autoRestart: !f.autoRestart }))}
                  style={{ position: 'relative', width: 38, height: 22, flexShrink: 0, padding: 0, border: 'none', borderRadius: 11, cursor: 'pointer', background: form.autoRestart ? 'var(--dsw-alias-button-primary-fill)' : 'var(--dsw-alias-border-l2)' }}
                >
                  <span style={{ position: 'absolute', top: 3, left: 3, width: 16, height: 16, borderRadius: 8, background: 'var(--dsw-alias-label-primary-foreground)', transform: form.autoRestart ? 'translateX(16px)' : 'translateX(0)' }} />
                </button>
              </div>
            </>
          )}

          {testResult !== undefined && (
            <div style={{ fontSize: 13, color: testResult === '连接成功' ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-error-primary)' }}>{testResult}</div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 6, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2)' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600, opacity: 0.7 }}>节点操作</span>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" onClick={() => void save()} disabled={busy} style={compactPrimaryButtonStyle}>
                  {selectedId === 'new' ? '创建节点' : '保存'}
                </button>
                {(form.connectionKind === 'ssh' || (selectedId !== 'new' && form.runtimeKind === 'docker')) && (
                  <button type="button" onClick={() => void test()} disabled={busy || testing} style={compactSecondaryButtonStyle}>
                    {testing ? '测试中…' : '测试连接'}
                  </button>
                )}
              </div>
            </div>
            {selectedId !== 'new' && form.runtimeKind === 'docker' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 600, opacity: 0.7 }}>容器操作</span>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => void dockerAction('provision')} disabled={busy || dockerBusy} style={compactPrimaryButtonStyle}>
                    {dockerBusy ? '操作中…' : '拉起容器'}
                  </button>
                  <button type="button" onClick={() => void dockerAction('restart')} disabled={busy || dockerBusy} style={compactSecondaryButtonStyle}>
                    {dockerBusy ? '操作中…' : '重启容器'}
                  </button>
                  <button type="button" onClick={() => void dockerAction('stop')} disabled={busy || dockerBusy} style={compactSecondaryButtonStyle}>
                    {dockerBusy ? '操作中…' : '停止容器'}
                  </button>
                </div>
              </div>
            )}
            {selectedId !== 'new' && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 8, borderTop: '1px solid var(--dsw-alias-border-l2)' }}>
                <button type="button" onClick={() => void remove()} disabled={busy} style={compactDangerButtonStyle}>
                  删除
                </button>
              </div>
            )}
            {notice && <div style={{ fontSize: 13, color: notice.kind === 'ok' ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-error-primary)' }}>{notice.text}</div>}
          </div>
        </div>
      </div>}
      </div>
      </div>
    </div>
    </>
  )
}

export function apply(ctx: ClientContext): void {
  const globalStyle = document.createElement('style')
  globalStyle.textContent = `
    /* 仅在页面根阻止整页横向滚动。绝对定位浮层（模型菜单、上下文统计面板等）
       依赖祖先 overflow:visible 才能展开到输入框之外，禁止给任何中间祖先加裁剪。 */
    html, body { overflow-x: hidden !important; max-width: 100vw !important }
    * { min-width: 0 !important; }
    /* 表格不设 display:block：上游 markdown 表格已自带滚动容器（tableScroll），
       display:block 会破坏 caption/sticky 语义且与上游 width:max-content 冲突；
       这里仅保留溢出约束，宽表由上游 wrapper 横向滚动。 */
    table { max-width: 100% !important; overflow-x: auto !important; }
    img, video, canvas, svg { max-width: 100% !important; height: auto !important }
    pre, code { white-space: pre-wrap !important; word-break: break-all !important }
    input, select, textarea { max-width: 100% !important; }
    /* 上下文用量弹窗 .JObwrW_panel（ContextMeter）：解除宽度塌缩并允许溢出显示。
       JObwrW_ 为上游 CSS 模块 hash，上游升级需同步。 */
    .JObwrW_panel { max-width: none !important; overflow: visible !important; }
    /* 子代理切换弹窗（dsh-client-ui-subagent）：menu 是 flex column + max-height + overflow:auto，
       position:fixed 经 portal 渲染。子代理很多时 flex 压缩 node（flex-shrink:1 默认），
       文字挤压且不触发滚动。给 node flex-shrink:0 让 menu 整体 overflow:auto 滚动。 */
    [class*="_menu"] [class*="_node"] { flex-shrink: 0 !important; }
    /* 模型选择菜单（dsh-client-ui-model-selection）：上游对模型名/描述默认 ellipsis 截断，
       桌面端也会被省略号截断成只显示前几个字母。解除截断让完整名称换行显示。
       菜单本身 max-width:min(420px,100vw-32px) 且 overflow-y:auto，长名换行不会撑破布局。
       选择器同时覆盖当前 hash（htuFrW_）与语义名（modelName/description/itemLabel），
       上游升级换 hash 后仍生效。 */
    [class*="_modelName"], [class*="_itemLabel"], [class*="_description"], [class*="_cellValue"], [class*="_triggerLabel"] {
      white-space: normal !important;
      overflow-wrap: break-word !important;
      text-overflow: clip !important;
      overflow: visible !important;
    }
    /* 模型名前的徽标/前缀：flex 收缩会把前缀压成 0 宽。保持徽标可见并让
       badgedName 至少按内容宽度渲染，超长时由菜单右侧裁剪而不是吞掉前缀。 */
    [class*="_badgedName"] {
      display: inline-flex !important;
      min-width: max-content !important;
      max-width: 100% !important;
      white-space: nowrap !important;
    }
    [class*="_badgedNameText"] {
      overflow: visible !important;
      text-overflow: clip !important;
    }
    [class*="_badge"] {
      flex: none !important;
      visibility: visible !important;
      opacity: 1 !important;
    }
    /* 终端组件（dsh-web-frontend，CSS 模块前缀 1gdtu_）桌面端修复：上游 _command_ 默认
       overflow:hidden+text-overflow:ellipsis，LLM 调 bash 的长命令在桌面端被省略号
       截断、看不到完整内容（输出区 _output_ 本就可横向滚动，唯命令区不行）。宽屏与
       mobile.tsx 的窄屏规则等效：行链 _prompt_/_promptLine_/_command_ 撑到 max-content、
       overflow 可见，长行溢出传入 _header_（本就 overflow-y:auto）的 scrollWidth，整个
       命令区随 _header_ 横向滚动；copyButton 贴右缘保持可见。与窄屏规则共用 1gdtu_
       hash，上游升级需同步。桌面保留可见滚动条（不隐藏、不加 touch-action）。 */
    @media (min-width: 1024px) {
      [data-phase] [class*="_header_1gdtu_"] {
        min-width: 0 !important;
        max-width: 100% !important;
        overflow-x: auto !important;
      }
      [data-phase] [class*="_prompt_1gdtu_"],
      [data-phase] [class*="_promptLine_1gdtu_"],
      [data-phase] [class*="_command_1gdtu_"] {
        min-width: max-content !important;
        max-width: none !important;
        overflow: visible !important;
      }
      [data-phase] [class*="_command_1gdtu_"] {
        display: inline-block;
        text-overflow: clip !important;
        white-space: pre !important;
      }
      [data-phase] [class*="_copyButton_1gdtu_"] { position: sticky !important; right: 0; top: 0; }
    }
  `
   document.head.appendChild(globalStyle)

  installMobile(ctx)
  installMenuAnchorFallback()

  // 远端会话定位引导：本地端经 relay 以 #dshb-session=<id> 打开远端首页时，
  // 对端 dshb 在自己的客户端里读取 hash 并调用 uiWorkspace.openSession。
  openRemoteSessionFromHash(ctx)

  registerWorkspaceInstructionMenu(ctx)
  installWorkspaceNodeBadges(ctx)

  ctx.plugin({
    inject: ['slots'],
    apply: (sub: ClientContext): void => {
      sub.slots.inject('settings.section', () =>
        sub.slots.register({ name: 'settings.section', id: SECTION_ID, order: 110, label: () => '工作节点' }, NodeSection),
      )
      /* 上游 dsh-client-ui-directory-picker-browse 以默认 priority 0 注册同一 slot；
         priority 升序遮蔽（lowest renders），用 -10 抢占渲染，避免同优先级抛错。 */
      sub.slots.inject('conversation.hero.workspace.directoryFlow', () =>
        sub.slots.register({ name: 'conversation.hero.workspace.directoryFlow', priority: -10 }, DirectoryFlowOccupant),
      )
      sub.slots.inject('sidebar.workspaces.directoryFlow', () =>
        sub.slots.register({ name: 'sidebar.workspaces.directoryFlow', priority: -10 }, DirectoryFlowOccupant),
      )
      try {
        const pickerSlot = 'workspace.picker.directoryFlow' as 'sidebar.workspaces.directoryFlow'
        sub.slots.inject(pickerSlot, () =>
          sub.slots.register({ name: pickerSlot, priority: -10 }, DirectoryFlowOccupant),
        )
      } catch {}
      installRemoteSessionEntry(sub)
      installRemoteWorkspacesSection(sub)
      installRemoteCatalogEntry(sub)
    },
  })

  const ICON_SVG: Record<string, string> = {
    auth: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8 7C9.3807 7 10.5 5.8807 10.5 4.5C10.5 3.1193 9.3807 2 8 2C6.6193 2 5.5 3.1193 5.5 4.5C5.5 5.8807 6.6193 7 8 7Z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 14C3 11.2386 5.2386 9 8 9C10.7614 9 13 11.2386 13 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    'dshb-nodes': `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="3.5" cy="4" r="2" stroke="currentColor" stroke-width="1.5"/><circle cx="12.5" cy="4" r="2" stroke="currentColor" stroke-width="1.5"/><circle cx="8" cy="12" r="2" stroke="currentColor" stroke-width="1.5"/><path d="M3.5 6V8C3.5 9.1 4.4 10 5.5 10H8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M12.5 6V8C12.5 9.1 11.6 10 10.5 10H8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  }
  const ICON_LABELS: Record<string, string> = { '认证': 'auth', '工作节点': 'dshb-nodes' }

  // 流式输出期间 MutationObserver 每秒几十批变更；rAF 合帧把每批的
  // 全文档 navCell 查询收敛到每帧一次。
  let raf = 0
  const observer = new MutationObserver(() => {
    if (raf !== 0) return
    raf = requestAnimationFrame(() => {
      raf = 0
      const cells = document.querySelectorAll('button[class*="navCell"]')
      for (const cell of Array.from(cells)) {
        const label = cell.querySelector('span[class*="navLabel"]')
        if (!label) continue
        const text = label.textContent ?? ''
        const iconKey = ICON_LABELS[text]
        if (!iconKey) continue
        const iconSlot = cell.querySelector('[class*="navIcon"]')
        if (!iconSlot) continue
        if (iconSlot.getAttribute('data-dshb-icon') === iconKey) continue
        iconSlot.innerHTML = ICON_SVG[iconKey] ?? ''
        iconSlot.setAttribute('data-dshb-icon', iconKey)
      }
    })
  })
  observer.observe(document.body, { childList: true, subtree: true })
}
