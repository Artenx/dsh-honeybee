import { describe, expect, it } from 'vitest'
import { MOBILE_QUERY, UPSTREAM_DRAWER_QUERY, shouldUseMobileLayout, shouldUseUpstreamDrawer } from '../../src/client/mobile-layout.js'

describe('mobile layout breakpoints', () => {
  it('uses touch capability and a no-hover narrow fallback', () => {
    expect(MOBILE_QUERY).toContain('any-pointer: coarse')
    expect(MOBILE_QUERY).toContain('hover: none')
    expect(shouldUseMobileLayout(390, true, false)).toBe(true)
    expect(shouldUseMobileLayout(767, false, false)).toBe(true)
    expect(shouldUseMobileLayout(844, true, false)).toBe(true)
    expect(shouldUseMobileLayout(1023, true, false)).toBe(true)
  })

  it('keeps desktop narrow windows on the compact desktop layout', () => {
    expect(shouldUseMobileLayout(800, false, true)).toBe(false)
    expect(shouldUseMobileLayout(1024, true, false)).toBe(false)
    expect(shouldUseMobileLayout(1440, false, true)).toBe(false)
  })

  it('matches the upstream native drawer breakpoint', () => {
    expect(UPSTREAM_DRAWER_QUERY).toBe('(max-width: 767px)')
    expect(shouldUseUpstreamDrawer(390, true)).toBe(true)
    expect(shouldUseUpstreamDrawer(767, true)).toBe(true)
    expect(shouldUseUpstreamDrawer(768, true)).toBe(false)
    expect(shouldUseUpstreamDrawer(844, true)).toBe(false)
    expect(shouldUseUpstreamDrawer(390, false)).toBe(false)
  })
})
