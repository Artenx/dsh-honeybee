export interface RemoteCatalogPeer {
  id: string
  name: string
  enabled: boolean
  mode?: 'full' | 'metadata'
  syncSessions?: boolean
}

export function eligibleRemoteCatalogPeers<T extends RemoteCatalogPeer>(peers: readonly T[]): T[] {
  return peers.filter((peer) => peer.enabled && !(peer.mode === 'full' && peer.syncSessions))
}
