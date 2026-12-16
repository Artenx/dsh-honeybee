import { describe, expect, it } from 'vitest'
import { ANCHORED_POPUP_SELECTOR, MENU_PORTAL_SELECTOR } from '../../src/client/menu-anchor-fallback.js'

describe('menu portal selector', () => {
  it('covers searchable portal menus that omit role=menu', () => {
    // 0.3.0 的 Menu 在带搜索框时 role 为空，只保留 data-anchor-side；
    // 按 role="menu" 过滤会漏掉工作区选择器等输入框弹层。
    expect(MENU_PORTAL_SELECTOR).toBe('[data-anchor-side]')
    expect(MENU_PORTAL_SELECTOR).not.toContain('role="menu"')
  })

  it('covers generic fixed anchor popups such as Usage and ContextMeter', () => {
    // Usage / 上下文统计 / ContextMeter 是 role=dialog 的 portaled fixed 元素，
    // 只通过 inline position-anchor 声明锚点，不带 data-anchor-side。
    expect(ANCHORED_POPUP_SELECTOR).toBe('[style*="position-anchor"]')
  })
})
