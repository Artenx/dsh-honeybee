import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import {
  isRemoteNodeType,
  nodeBadgeDetails,
  nodeBadgeTone,
  resolveWorkspaceNodeBadge,
  type NodeBadgeBinding,
  type NodeBadgeNode,
  type NodeBadgeTone,
  type NodeBadgeWorkspace,
  type WorkspaceNodeBadgeState,
} from './workspace-node-badge-model.js'

const BADGE_ATTRIBUTE = 'data-dshb-workspace-node-badge'
const SIGNATURE_ATTRIBUTE = 'data-dshb-workspace-node-badge-signature'
const TOOLTIP_ID = 'dshb-workspace-node-tooltip'

interface WorkspaceSnapshotLike {
  items: readonly NodeBadgeWorkspace[]
}

interface WorkspacesLike {
  list: {
    getSnapshot(): WorkspaceSnapshotLike
    subscribe(listener: () => void): () => void
  }
}

interface NodesResponse {
  nodes?: NodeBadgeNode[]
}

interface BindingsResponse {
  bindings?: NodeBadgeBinding[]
}

const NODE_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 12.5h7a2.5 2.5 0 0 0 .35-4.97A4 4 0 0 0 4.2 6.6 3 3 0 0 0 4.5 12.5Z" fill="currentColor" fill-opacity=".18"/></svg>'

const WARNING_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.75 14.25 13H1.75L8 2.75Z"/><path d="M8 6.25v3.25M8 11.5v.25"/></svg>'

function ensureStyle(): HTMLStyleElement {
  const existing = document.querySelector<HTMLStyleElement>('style[data-dshb-workspace-node-badge-style]')
  if (existing) return existing
  const style = document.createElement('style')
  style.dataset.dshbWorkspaceNodeBadgeStyle = ''
  style.textContent = `
.dshb-workspace-node-badge{--dshb-node-accent:var(--dsw-alias-label-secondary);display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;padding:0;border:0;background:transparent;color:var(--dshb-node-accent);cursor:default;user-select:none;vertical-align:middle;opacity:.9;transition:opacity .12s ease}
.dshb-workspace-node-badge[data-node-type="local-host"]{--dshb-node-accent:var(--dsw-alias-label-tertiary)}
.dshb-workspace-node-badge[data-node-type="local-docker"]{--dshb-node-accent:var(--dsw-alias-state-business-primary)}
.dshb-workspace-node-badge[data-node-type="remote-ssh"]{--dshb-node-accent:var(--dsw-alias-state-success-primary)}
.dshb-workspace-node-badge[data-node-type="remote-docker"]{--dshb-node-accent:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary))}
.dshb-workspace-node-badge svg{width:15px;height:15px;flex:none}
.dshb-workspace-node-badge:hover{opacity:1}
.dshb-workspace-node-badge[data-tone="muted"]{--dshb-node-accent:var(--dsw-alias-label-tertiary)}
.dshb-workspace-node-badge[data-tone="warning"]{--dshb-node-accent:var(--dsw-alias-state-warn-label)}
.dshb-workspace-node-badge[data-tone="error"]{--dshb-node-accent:var(--dsw-alias-state-error-primary)}
.dshb-workspace-node-badge:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;border-radius:4px}
.dshb-workspace-node-tooltip{position:fixed;z-index:1200;display:none;max-width:min(320px,calc(100vw - 16px));padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 4px 16px rgba(0,0,0,.28);font-size:12px;line-height:1.5;white-space:pre-line;pointer-events:none}
.dshb-workspace-node-tooltip[aria-hidden="false"]{display:block}
`
  document.head.appendChild(style)
  return style
}

async function fetchJson<T>(url: string): Promise<T | undefined> {
  try {
    const response = await fetch(url, { cache: 'no-store' })
    if (!response.ok) return undefined
    return await response.json() as T
  } catch {
    return undefined
  }
}

function isNode(value: unknown): value is NodeBadgeNode {
  if (value === null || typeof value !== 'object') return false
  const node = value as Partial<NodeBadgeNode>
  return typeof node.id === 'string' && typeof node.name === 'string' &&
    (node.type === 'local-host' || node.type === 'local-docker' || node.type === 'remote-ssh' || node.type === 'remote-docker')
}

function isBinding(value: unknown): value is NodeBadgeBinding {
  if (value === null || typeof value !== 'object') return false
  const binding = value as Partial<NodeBadgeBinding>
  return typeof binding.mirrorPath === 'string' && typeof binding.nodeId === 'string' &&
    typeof binding.remotePath === 'string' && (binding.workspaceId === undefined || typeof binding.workspaceId === 'string')
}

function badgeTone(state: WorkspaceNodeBadgeState): NodeBadgeTone {
  if (state.kind === 'bound') return nodeBadgeTone(state.node)
  if (state.kind === 'conflict') return 'warning'
  if (state.kind === 'missing-node') return 'error'
  return 'muted'
}

function badgeContent(state: WorkspaceNodeBadgeState): { icon: string; label: string } {
  if (state.kind === 'bound') return { icon: NODE_ICON, label: '' }
  if (state.kind === 'missing-node') return { icon: WARNING_ICON, label: '' }
  if (state.kind === 'conflict') return { icon: WARNING_ICON, label: '' }
  return { icon: '', label: '' }
}

function directRowChild(row: HTMLElement, classPart: string): HTMLElement | undefined {
  return Array.from(row.children).find(
    (child): child is HTMLElement => child instanceof HTMLElement && child.className.includes(classPart),
  )
}

function replaceWorkspaceFolder(state: WorkspaceNodeBadgeState): boolean {
  return state.kind === 'bound' && isRemoteNodeType(state.node.type)
}

function hideWorkspaceFolder(row: HTMLElement): void {
  const folder = directRowChild(row, 'folder')
  if (!folder) return
  folder.setAttribute('data-dshb-workspace-folder-hidden', '')
  folder.style.setProperty('display', 'none', 'important')
}

function restoreWorkspaceFolder(row: HTMLElement): void {
  const folder = directRowChild(row, 'folder')
  if (!folder) return
  folder.removeAttribute('data-dshb-workspace-folder-hidden')
  // 其他侧栏主题插件可能用 display:none 隐藏目录槽位；本地/未绑定行显式恢复。
  folder.style.setProperty('display', 'flex', 'important')
}

function badgeKeepsFolderHidden(badge: HTMLElement): boolean {
  const type = badge.dataset.nodeType
  return badge.dataset.state === 'bound' && (type === 'remote-ssh' || type === 'remote-docker')
}

function badgeSignature(state: WorkspaceNodeBadgeState): string {
  if (state.kind === 'unbound') return 'unbound'
  if (state.kind === 'missing-node') return JSON.stringify(['missing-node', state.nodeId, state.binding.mirrorPath, state.binding.remotePath])
  if (state.kind === 'conflict') {
    return JSON.stringify([
      'conflict',
      state.bindings.map((binding) => [binding.nodeId, binding.mirrorPath, binding.remotePath, binding.workspaceId]),
      state.nodes.map((node) => [node.id, node.name]),
    ])
  }
  return JSON.stringify([
    'bound',
    state.node.id,
    state.node.name,
    state.node.type,
    state.node.status?.reachable,
    state.node.status?.error,
    state.node.sync?.pendingRemoval,
    state.node.sync?.credentialsRequired,
    state.node.sync?.sourceName,
    state.node.provision?.state,
    state.node.provision?.error,
    state.binding.mirrorPath,
    state.binding.remotePath,
    state.binding.workspaceId,
  ])
}

export function installWorkspaceNodeBadges(ctx: ClientContext): () => void {
  let disposed = false
  let loaded = false
  let nodes: NodeBadgeNode[] = []
  let bindings: NodeBadgeBinding[] = []
  let refreshToken = 0
  let raf = 0
  let tooltip: HTMLDivElement | undefined
  let activeBadge: HTMLElement | undefined
  const style = ensureStyle()
  const workspaces = (ctx as unknown as { workspaces?: WorkspacesLike }).workspaces

  const hideTooltip = (): void => {
    activeBadge?.removeAttribute('aria-describedby')
    tooltip?.setAttribute('aria-hidden', 'true')
    activeBadge = undefined
  }

  const positionTooltip = (): void => {
    if (!tooltip || !activeBadge) return
    const anchor = activeBadge.getBoundingClientRect()
    const tip = tooltip.getBoundingClientRect()
    const margin = 8
    let top = anchor.bottom + 6
    if (top + tip.height > window.innerHeight - margin) top = anchor.top - tip.height - 6
    if (top < margin) top = anchor.bottom + 6
    const left = Math.max(margin, Math.min(anchor.left, window.innerWidth - tip.width - margin))
    tooltip.style.left = `${left}px`
    tooltip.style.top = `${top}px`
  }

  const showTooltip = (badge: HTMLElement, text: string): void => {
    if (!text) return
    if (!tooltip) {
      tooltip = document.createElement('div')
      tooltip.id = TOOLTIP_ID
      tooltip.className = 'dshb-workspace-node-tooltip'
      tooltip.setAttribute('role', 'tooltip')
      tooltip.setAttribute('aria-hidden', 'true')
      document.body.appendChild(tooltip)
    }
    activeBadge = badge
    tooltip.textContent = text
    tooltip.setAttribute('aria-hidden', 'false')
    badge.setAttribute('aria-describedby', TOOLTIP_ID)
    positionTooltip()
  }

  const applyRowBadge = (row: HTMLElement, state: WorkspaceNodeBadgeState): void => {
    const existing = row.querySelector<HTMLElement>(`:scope > [${BADGE_ATTRIBUTE}]`)
    if (state.kind === 'unbound') {
      restoreWorkspaceFolder(row)
      if (existing && activeBadge === existing) hideTooltip()
      existing?.remove()
      row.removeAttribute(SIGNATURE_ATTRIBUTE)
      return
    }

    const anchor = row.querySelector<HTMLElement>('[class*="projectText"]')
    if (!anchor || anchor.parentElement !== row) {
      restoreWorkspaceFolder(row)
      if (existing && activeBadge === existing) hideTooltip()
      existing?.remove()
      row.removeAttribute(SIGNATURE_ATTRIBUTE)
      return
    }

    const replaceFolder = replaceWorkspaceFolder(state)
    const folder = directRowChild(row, 'folder')
    const chevron = directRowChild(row, 'chevron')
    const before = replaceFolder ? folder ?? chevron ?? anchor : anchor
    if (replaceFolder) hideWorkspaceFolder(row)
    else restoreWorkspaceFolder(row)

    const signature = badgeSignature(state)
    if (existing && row.getAttribute(SIGNATURE_ATTRIBUTE) === signature) {
      if (existing.nextElementSibling !== before) row.insertBefore(existing, before)
      return
    }

    const hadFocus = existing === document.activeElement
    if (existing && activeBadge === existing) hideTooltip()
    existing?.remove()

    const details = nodeBadgeDetails(state)
    const content = badgeContent(state)
    const badge = document.createElement('span')
    badge.className = 'dshb-workspace-node-badge'
    badge.setAttribute(BADGE_ATTRIBUTE, '')
    badge.setAttribute('role', 'img')
    badge.setAttribute('aria-label', details)
    badge.dataset.state = state.kind
    badge.dataset.tone = badgeTone(state)
    if (state.kind === 'bound') badge.dataset.nodeType = state.node.type
    badge.tabIndex = 0

    const icon = document.createElement('span')
    icon.setAttribute('aria-hidden', 'true')
    icon.innerHTML = content.icon
    badge.append(icon)
    if (content.label) {
      const label = document.createElement('span')
      label.textContent = content.label
      badge.append(label)
    }

    badge.addEventListener('click', (event) => event.stopPropagation())
    badge.addEventListener('mouseenter', () => showTooltip(badge, details))
    badge.addEventListener('mouseleave', () => {
      if (activeBadge === badge) hideTooltip()
    })
    badge.addEventListener('focus', () => showTooltip(badge, details))
    badge.addEventListener('blur', () => {
      if (activeBadge === badge) hideTooltip()
    })
    badge.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        hideTooltip()
      }
    })

    row.insertBefore(badge, before)
    row.setAttribute(SIGNATURE_ATTRIBUTE, signature)
    if (hadFocus) badge.focus()
  }

  const scan = (): void => {
    if (!loaded || !workspaces) return
    if (activeBadge && !activeBadge.isConnected) hideTooltip()
    for (const folder of Array.from(document.querySelectorAll<HTMLElement>('[data-dshb-workspace-folder-hidden]'))) {
      const row = folder.parentElement
      if (row === null) {
        folder.removeAttribute('data-dshb-workspace-folder-hidden')
        folder.style.removeProperty('display')
        continue
      }
      const badge = row.querySelector<HTMLElement>(`:scope > [${BADGE_ATTRIBUTE}]`)
      if (!badge || !badgeKeepsFolderHidden(badge)) restoreWorkspaceFolder(row)
    }
    const items = workspaces.list.getSnapshot().items
    const byId = new Map(items.map((workspace) => [workspace.workspaceId, workspace]))
    for (const row of Array.from(document.querySelectorAll<HTMLElement>('[data-row-key^="workspace:"]'))) {
      if (row.closest('[data-dshb-remote-workspaces]')) continue
      const key = row.getAttribute('data-row-key') ?? ''
      const workspaceId = key.slice('workspace:'.length)
      if (!workspaceId) continue
      const workspace = byId.get(workspaceId)
      if (!workspace) {
        restoreWorkspaceFolder(row)
        continue
      }
      applyRowBadge(row, resolveWorkspaceNodeBadge(workspace, bindings, nodes))
    }
  }

  const schedule = (): void => {
    if (disposed || raf !== 0) return
    raf = requestAnimationFrame(() => {
      raf = 0
      scan()
    })
  }

  const refresh = async (): Promise<void> => {
    const token = ++refreshToken
    const [nodeBody, bindingBody] = await Promise.all([
      fetchJson<NodesResponse>('/api/dshb/nodes'),
      fetchJson<BindingsResponse>('/api/dshb/workspaces'),
    ])
    if (disposed || token !== refreshToken || !nodeBody || !bindingBody) return
    if (!Array.isArray(nodeBody.nodes) || !Array.isArray(bindingBody.bindings)) return
    nodes = nodeBody.nodes.filter(isNode)
    bindings = bindingBody.bindings.filter(isBinding)
    loaded = true
    schedule()
  }

  const onRefresh = (): void => { void refresh() }
  const onScroll = (): void => { hideTooltip() }
  const observer = new MutationObserver(schedule)
  observer.observe(document.body, { childList: true, subtree: true })
  const unsubscribe = workspaces?.list.subscribe(schedule)
  window.addEventListener('focus', onRefresh)
  window.addEventListener('dshb:nodes-changed', onRefresh)
  window.addEventListener('dshb:workspace-bindings-changed', onRefresh)
  window.addEventListener('dshb:sync-peers-changed', onRefresh)
  window.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', onScroll)
  const timer = setInterval(onRefresh, 60_000)

  schedule()
  void refresh()

  return () => {
    disposed = true
    refreshToken += 1
    observer.disconnect()
    unsubscribe?.()
    if (raf !== 0) cancelAnimationFrame(raf)
    clearInterval(timer)
    window.removeEventListener('focus', onRefresh)
    window.removeEventListener('dshb:nodes-changed', onRefresh)
    window.removeEventListener('dshb:workspace-bindings-changed', onRefresh)
    window.removeEventListener('dshb:sync-peers-changed', onRefresh)
    window.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', onScroll)
    hideTooltip()
    tooltip?.remove()
    for (const badge of Array.from(document.querySelectorAll(`[${BADGE_ATTRIBUTE}]`))) badge.remove()
    for (const row of Array.from(document.querySelectorAll(`[${SIGNATURE_ATTRIBUTE}]`))) row.removeAttribute(SIGNATURE_ATTRIBUTE)
    for (const folder of Array.from(document.querySelectorAll<HTMLElement>('[data-dshb-workspace-folder-hidden]'))) {
      folder.removeAttribute('data-dshb-workspace-folder-hidden')
      folder.style.removeProperty('display')
    }
    style.remove()
  }
}
