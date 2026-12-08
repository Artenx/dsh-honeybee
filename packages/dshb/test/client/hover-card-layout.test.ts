import { describe, expect, it } from 'vitest'
import { HOVER_CARD_LAYOUT_CSS, hoverCardMaxHeight } from '../../src/client/menu-anchor-fallback.js'

describe('Safari hover card layout fallback', () => {
  it('pins hover cards to content height with important overrides', () => {
    // Safari 不支持 anchor positioning；上游对卡片高度的 !important 声明
    // 必须用更高优先级的 inline/样式表 !important 覆盖，否则卡片会被
    // grid/flex 的 stretch 或 height:100% 拉成整列高度。
    expect(HOVER_CARD_LAYOUT_CSS).toContain('position:fixed!important')
    expect(HOVER_CARD_LAYOUT_CSS).toContain('inset:auto!important')
    expect(HOVER_CARD_LAYOUT_CSS).toContain('height:auto!important')
    expect(HOVER_CARD_LAYOUT_CSS).toContain('block-size:auto!important')
    expect(HOVER_CARD_LAYOUT_CSS).toContain('min-height:0!important')
    expect(HOVER_CARD_LAYOUT_CSS).toContain('align-self:auto!important')
    expect(HOVER_CARD_LAYOUT_CSS).toContain('justify-self:auto!important')
    expect(HOVER_CARD_LAYOUT_CSS).toContain('max-height:360px!important')
  })

  it('caps the height at 360px and leaves a 16px viewport margin', () => {
    expect(hoverCardMaxHeight(1454)).toBe(360)
    expect(hoverCardMaxHeight(400)).toBe(360)
    expect(hoverCardMaxHeight(300)).toBe(284)
    expect(hoverCardMaxHeight(16)).toBe(0)
  })
})
