import { describe, expect, it } from 'vitest'
import { eligibleRemoteCatalogPeers } from '../../src/client/remote-catalog-model.js'

describe('remote catalog eligibility', () => {
  it('keeps metadata and node-only peers while hiding full session sync peers', () => {
    const peers = [
      { id: 'metadata', name: 'Metadata', enabled: true, mode: 'metadata' as const, syncSessions: true },
      { id: 'nodes', name: 'Nodes', enabled: true, mode: 'full' as const, syncSessions: false },
      { id: 'full', name: 'Full', enabled: true, mode: 'full' as const, syncSessions: true },
      { id: 'disabled', name: 'Disabled', enabled: false, mode: 'metadata' as const },
    ]

    expect(eligibleRemoteCatalogPeers(peers).map((peer) => peer.id)).toEqual(['metadata', 'nodes'])
  })

  it('returns no entry when all peers are disabled or fully synchronized', () => {
    expect(eligibleRemoteCatalogPeers([
      { id: 'full', name: 'Full', enabled: true, mode: 'full', syncSessions: true },
      { id: 'disabled', name: 'Disabled', enabled: false, mode: 'metadata' },
    ])).toEqual([])
  })
})
