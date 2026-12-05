import { describe, expect, it } from 'vitest'
import { computeMenuPosition, shouldForceMenuPosition, type MenuRect } from '../../src/client/menu-position.js'

const anchor: MenuRect = { top: 700, bottom: 732, left: 20, right: 180, width: 160, height: 32 }
const menu: MenuRect = { top: 0, bottom: 120, left: 0, right: 140, width: 140, height: 120 }
const viewport = { width: 800, height: 900 }

describe('menu position fallback', () => {
  it('forces JavaScript placement for top menus even when CSS anchors are supported', () => {
    expect(shouldForceMenuPosition('top', true)).toBe(true)
    expect(shouldForceMenuPosition('bottom', true)).toBe(false)
    expect(shouldForceMenuPosition('right', true)).toBe(false)
    expect(shouldForceMenuPosition('bottom', false)).toBe(true)
  })

  it('forces all menu placement on mobile when anchor support is partial', () => {
    expect(shouldForceMenuPosition('bottom', true, true)).toBe(true)
    expect(shouldForceMenuPosition('right', true, true)).toBe(true)
    expect(shouldForceMenuPosition('left', true, true)).toBe(true)
  })

  it('places a top menu directly above its anchor', () => {
    expect(computeMenuPosition(anchor, menu, 'top', 'start', viewport)).toEqual({ left: 20, top: 572 })
  })

  it('aligns a top menu to the anchor end edge', () => {
    expect(computeMenuPosition(anchor, menu, 'top', 'end', viewport)).toEqual({ left: 40, top: 572 })
  })

  it('flips below when the top placement would overflow', () => {
    const highAnchor = { ...anchor, top: 40, bottom: 72 }
    expect(computeMenuPosition(highAnchor, menu, 'top', 'start', viewport)).toEqual({ left: 20, top: 80 })
  })

  it('clamps menus inside the viewport', () => {
    const edgeAnchor = { ...anchor, left: 780, right: 795 }
    expect(computeMenuPosition(edgeAnchor, menu, 'bottom', 'start', viewport)).toEqual({ left: 652, top: 740 })
  })

  it('supports horizontal placement', () => {
    expect(computeMenuPosition(anchor, menu, 'right', 'start', viewport)).toEqual({ left: 188, top: 700 })
  })
})
