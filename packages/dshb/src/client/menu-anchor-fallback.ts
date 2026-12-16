import { MOBILE_QUERY } from './mobile-layout.js'
import { computeFittedMenuPosition, computeMenuPosition, shouldForceMenuPosition, type MenuAlign, type MenuRect, type MenuSide } from './menu-position.js'

const POSITIONED_ATTRIBUTE = 'data-dshb-menu-positioned'
const HOVER_CARD_POSITIONED_ATTRIBUTE = 'data-dshb-hover-card-positioned'
const MODEL_MENU_POSITIONED_ATTRIBUTE = 'data-dshb-model-menu-positioned'
const ANCHORED_POPUP_POSITIONED_ATTRIBUTE = 'data-dshb-anchored-popup-positioned'
/** 通用 anchored 固定弹层（Usage/上下文统计/Toast 等 dialog 或面板）。 */
export const ANCHORED_POPUP_SELECTOR = '[style*="position-anchor"]'

/**
 * 上游 portal 菜单（含带搜索框的变体）。带搜索的菜单 `role` 为空，
 * 只会带 data-anchor-side；按 role 选会漏掉工作区选择器等弹层。
 */
export const MENU_PORTAL_SELECTOR = '[data-anchor-side]'

function supportsAnchorPositioning(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' &&
    CSS.supports('anchor-name: --dshb-test') &&
    CSS.supports('position-anchor: --dshb-test') &&
    CSS.supports('top: anchor(top)') &&
    CSS.supports('position-area', 'inline-end span-block-end') &&
    CSS.supports('position-try-fallbacks', 'flip-inline')
}

function isSafariBrowser(): boolean {
  if (typeof navigator === 'undefined') return false
  return /Apple/.test(navigator.vendor) && !/Chrome|Chromium|Edg|OPR/.test(navigator.userAgent)
}

function toRect(element: Element): MenuRect {
  const rect = element.getBoundingClientRect()
  return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height }
}

function setStyleIfChanged(element: HTMLElement, property: string, value: string, priority = ''): void {
  if (element.style.getPropertyValue(property) === value && element.style.getPropertyPriority(property) === priority) return
  element.style.setProperty(property, value, priority)
}

const HEIGHT_LIMITED_ATTRIBUTE = 'data-dshb-menu-height-limited'
const upstreamMaxHeights = new WeakMap<HTMLElement, number>()

/** 读取并缓存菜单自身的 max-height，避免把我们写入的滚动上限当成上游值。 */
function readUpstreamMaxHeight(element: HTMLElement): number {
  const cached = upstreamMaxHeights.get(element)
  if (cached !== undefined) return cached
  const raw = getComputedStyle(element).maxHeight
  const parsed = Number.parseFloat(raw)
  const value = raw.endsWith('px') && Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY
  upstreamMaxHeights.set(element, value)
  return value
}

/** 清除我们为高菜单写入的滚动高度（不影响上游自己的 max-height）。 */
function clearMenuHeightLimit(element: HTMLElement): void {
  if (!element.hasAttribute(HEIGHT_LIMITED_ATTRIBUTE)) return
  element.style.removeProperty('max-height')
  element.style.removeProperty('overflow-y')
  element.style.removeProperty('overscroll-behavior')
  element.removeAttribute(HEIGHT_LIMITED_ATTRIBUTE)
}

/** 把高菜单限制在锚点旁的可用空间内，内部滚动，避免整块被钳到屏幕顶部。 */
function applyMenuHeightLimit(element: HTMLElement, maxHeight: number | undefined): void {
  clearMenuHeightLimit(element)
  if (maxHeight === undefined) return
  element.setAttribute(HEIGHT_LIMITED_ATTRIBUTE, '')
  setStyleIfChanged(element, 'max-height', `${Math.max(0, Math.floor(maxHeight))}px`)
  setStyleIfChanged(element, 'overflow-y', 'auto')
  setStyleIfChanged(element, 'overscroll-behavior', 'contain')
}

/**
 * Safari 不支持 CSS anchor positioning，上游工作区悬浮卡片的尺寸在 Safari 下
 * 会退回普通块级布局：卡片带有 `height/min-height:100%`，或作为 grid/flex
 * 子项被 `stretch`，于是被拉成整列高度。
 *
 * 尺寸覆盖必须走样式表 `!important`：上游对这些属性也用了 `!important` 时，
 * 内联的非 important 声明会被压过去。每张卡片不同的 top/left 仍在 JS 里
 * 以 inline `!important` 写入。
 */
export const HOVER_CARD_LAYOUT_CSS =
  '[data-dshb-hover-card-positioned]{' +
  'position:fixed!important;inset:auto!important;' +
  'height:auto!important;block-size:auto!important;min-height:0!important;' +
  'max-height:360px!important;max-height:min(360px,calc(100dvh - 16px))!important;' +
  'overflow:auto!important;margin:0!important;' +
  'align-self:auto!important;justify-self:auto!important;place-self:auto!important;' +
  'position-area:none!important;position-try-fallbacks:none!important}'

/**
 * 悬浮卡片的最大高度：内容再多也不超过 360px，并给视口上下留 16px。
 * 这是 Safari 尺寸回退的安全上限，正常卡片按内容收缩后远小于该值。
 */
export function hoverCardMaxHeight(viewportHeight: number): number {
  return Math.min(360, Math.max(0, viewportHeight - 16))
}

export function installMenuAnchorFallback(): () => void {
  const anchorPositioningSupported = supportsAnchorPositioning() && !isSafariBrowser()
  const hoverCardStyle = anchorPositioningSupported ? undefined : document.createElement('style')
  if (hoverCardStyle) {
    hoverCardStyle.textContent = '[class*="_compact"][class*="_card"]:not([data-dshb-hover-card-positioned]){visibility:hidden!important}'
      + HOVER_CARD_LAYOUT_CSS
      + '[data-model-menu]{right:auto!important;bottom:auto!important}'
    document.head.appendChild(hoverCardStyle)
  }
  const mobile = window.matchMedia(MOBILE_QUERY)
  const anchors = new WeakMap<HTMLElement, HTMLElement>()
  const popupAnchors = new WeakMap<HTMLElement, HTMLElement>()
  let lastPointerTarget: HTMLElement | undefined
  const rememberPointerTarget = (event: Event): void => {
    if (event.target instanceof HTMLElement) lastPointerTarget = event.target
  }
  const resizeObserver = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => schedule())
  let raf = 0

  const findFallbackTrigger = (side: MenuSide): HTMLElement | undefined => {
    const expanded = Array.from(document.querySelectorAll<HTMLElement>('button[aria-haspopup="menu"][aria-expanded="true"]'))
      .filter((element) => element.getClientRects().length > 0)
    const outsideMenu = expanded.filter((element) => element.closest('[role="menu"]') === null)
    const insideMenu = expanded.filter((element) => element.closest('[role="menu"]') !== null)
    if (side === 'left' || side === 'right') return insideMenu.at(-1) ?? outsideMenu.at(-1)
    return outsideMenu.at(-1) ?? insideMenu.at(-1)
  }

  const findAnchor = (menu: HTMLElement, side: MenuSide): HTMLElement | undefined => {
    const name = menu.style.getPropertyValue('position-anchor').trim()
    const cached = anchors.get(menu)
    if (cached?.isConnected && (!name || cached.style.getPropertyValue('anchor-name').trim() === name)) return cached
    if (name) {
      for (const element of Array.from(document.querySelectorAll<HTMLElement>('[style]'))) {
        if (element.style.getPropertyValue('anchor-name').trim() !== name) continue
        anchors.set(menu, element)
        return element
      }
    }
    const trigger = findFallbackTrigger(side)
    if (trigger) anchors.set(menu, trigger)
    return trigger
  }

  const findHoverCardAnchor = (card: HTMLElement): HTMLElement | undefined => {
    const name = card.style.getPropertyValue('position-anchor').trim()
    const cached = anchors.get(card)
    if (cached?.isConnected && (!name || cached.style.getPropertyValue('anchor-name').trim() === name)) return cached
    if (name) {
      for (const element of Array.from(document.querySelectorAll<HTMLElement>('[style]'))) {
        if (element.style.getPropertyValue('anchor-name').trim() !== name) continue
        anchors.set(card, element)
        return element
      }
    }
    const candidates: HTMLElement[] = []
    if (lastPointerTarget) candidates.push(lastPointerTarget)
    candidates.push(...Array.from(document.querySelectorAll<HTMLElement>(':hover')))
    if (document.activeElement instanceof HTMLElement) candidates.push(document.activeElement)
    for (const candidate of candidates) {
      for (let element: HTMLElement | null = candidate; element && element !== document.body; element = element.parentElement) {
        if (element.tagName === 'SPAN' && element.className.includes('_root') && getComputedStyle(element).position === 'relative') {
          anchors.set(card, element)
          return element
        }
      }
    }
    return undefined
  }

  const findModelMenuTrigger = (menu: HTMLElement): HTMLElement | undefined => {
    if (menu.id) {
      for (const trigger of Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-controls]'))) {
        if (trigger.getAttribute('aria-controls') === menu.id) return trigger
      }
    }
    const anchorName = menu.style.getPropertyValue('--dsh-model-anchor').trim()
    if (anchorName) {
      for (const trigger of Array.from(document.querySelectorAll<HTMLButtonElement>('button[style]'))) {
        if (trigger.style.getPropertyValue('--dsh-model-anchor').trim() === anchorName) return trigger
      }
    }
    return undefined
  }

  const positionModelMenu = (menu: HTMLElement): void => {
    const trigger = findModelMenuTrigger(menu)
    if (!trigger) return
    clearMenuHeightLimit(menu)
    setStyleIfChanged(menu, 'position', 'fixed')
    setStyleIfChanged(menu, 'top', '0px')
    setStyleIfChanged(menu, 'left', '0px')
    setStyleIfChanged(menu, 'right', 'auto')
    setStyleIfChanged(menu, 'bottom', 'auto')
    const position = computeFittedMenuPosition(
      toRect(trigger),
      toRect(menu),
      'top',
      'end',
      { width: window.innerWidth, height: window.innerHeight },
      8,
      12,
      readUpstreamMaxHeight(menu),
    )
    applyMenuHeightLimit(menu, position.maxHeight)
    setStyleIfChanged(menu, 'left', `${position.left}px`)
    setStyleIfChanged(menu, 'top', `${position.top}px`)
    setStyleIfChanged(menu, 'position-anchor', 'none')
    setStyleIfChanged(menu, 'position-area', 'none')
    setStyleIfChanged(menu, 'position-try-fallbacks', 'none')
    setStyleIfChanged(menu, 'align-self', 'end')
    setStyleIfChanged(menu, 'justify-self', 'end')
    menu.setAttribute(MODEL_MENU_POSITIONED_ATTRIBUTE, '')
  }

  const positionMenu = (menu: HTMLElement): void => {
    if (menu.getAttribute('aria-hidden') === 'true') return
    const side = (menu.dataset.anchorSide ?? 'bottom') as MenuSide
    const anchor = findAnchor(menu, side)
    if (!anchor) return
    const target = anchor.matches('button') ? anchor : anchor.querySelector('button') ?? anchor
    const align = (menu.dataset.anchorAlign ?? 'start') as MenuAlign
    clearMenuHeightLimit(menu)
    const position = computeFittedMenuPosition(
      toRect(target),
      toRect(menu),
      side,
      align,
      { width: window.innerWidth, height: window.innerHeight },
      8,
      8,
      readUpstreamMaxHeight(menu),
    )
    applyMenuHeightLimit(menu, position.maxHeight)
    setStyleIfChanged(menu, 'position', 'fixed')
    setStyleIfChanged(menu, 'left', `${position.left}px`)
    setStyleIfChanged(menu, 'top', `${position.top}px`)
    setStyleIfChanged(menu, 'bottom', 'auto')
    setStyleIfChanged(menu, 'right', 'auto')
    setStyleIfChanged(menu, 'position-anchor', 'none')
    setStyleIfChanged(menu, 'position-area', 'none')
    setStyleIfChanged(menu, 'position-try-fallbacks', 'none')
    setStyleIfChanged(menu, 'align-self', 'auto')
    setStyleIfChanged(menu, 'justify-self', 'auto')
    menu.setAttribute(POSITIONED_ATTRIBUTE, '')
  }

  const findAnchoredPopupAnchor = (popup: HTMLElement): HTMLElement | undefined => {
    const cached = popupAnchors.get(popup)
    if (cached?.isConnected) return cached
    const name = popup.style.getPropertyValue('position-anchor').trim()
    if (name !== '' && name !== 'none') {
      for (const element of Array.from(document.querySelectorAll<HTMLElement>('[style]'))) {
        if (element.style.getPropertyValue('anchor-name').trim() !== name) continue
        popupAnchors.set(popup, element)
        return element
      }
    }
    const trigger = Array.from(document.querySelectorAll<HTMLElement>('button[aria-haspopup][aria-expanded="true"]'))
      .filter((element) => element.getClientRects().length > 0
        && element.closest('[role="dialog"], [role="menu"], [role="listbox"]') === null)
      .at(-1)
    if (trigger) popupAnchors.set(popup, trigger)
    return trigger
  }

  /**
   * 通用 anchored 固定弹层（Usage、上下文统计、ContextMeter 等）的兜底：
   * 按锚点名称找到触发元素，在手机/不支持 CSS anchor 时改用 fixed + top/left，
   * 高弹层限制高度滚动，避免落到 position-try 的 viewport 回退顶部。
   */
  const positionAnchoredPopup = (popup: HTMLElement): void => {
    if (popup.getAttribute('aria-hidden') === 'true') return
    const anchor = findAnchoredPopupAnchor(popup)
    if (!anchor) return
    clearMenuHeightLimit(popup)
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const anchorRect = toRect(anchor)
    const popupRect = toRect(popup)
    const side: MenuSide = anchorRect.top + anchorRect.height / 2 > viewport.height / 2 ? 'top' : 'bottom'
    // 宽面板（统计/用量）沿视口左边展开；小面板靠锚点对齐。
    const wide = popupRect.width >= viewport.width * 0.75
    const align: MenuAlign = wide
      ? 'start'
      : anchorRect.left + anchorRect.width / 2 > viewport.width / 2 ? 'end' : 'start'
    const position = computeFittedMenuPosition(
      anchorRect,
      popupRect,
      side,
      align,
      viewport,
      8,
      8,
      readUpstreamMaxHeight(popup),
    )
    applyMenuHeightLimit(popup, position.maxHeight)
    setStyleIfChanged(popup, 'position', 'fixed')
    setStyleIfChanged(popup, 'left', `${wide ? 8 : position.left}px`)
    setStyleIfChanged(popup, 'top', `${position.top}px`)
    setStyleIfChanged(popup, 'bottom', 'auto')
    setStyleIfChanged(popup, 'right', 'auto')
    setStyleIfChanged(popup, 'position-anchor', 'none')
    setStyleIfChanged(popup, 'position-area', 'none')
    setStyleIfChanged(popup, 'position-try-fallbacks', 'none')
    setStyleIfChanged(popup, 'align-self', 'auto')
    setStyleIfChanged(popup, 'justify-self', 'auto')
    popup.setAttribute(ANCHORED_POPUP_POSITIONED_ATTRIBUTE, '')
  }

  const positionHoverCard = (card: HTMLElement): void => {
    const anchor = findHoverCardAnchor(card)
    if (!anchor) return
    // 先落尺寸约束再测量：Safari 下卡片可能是被拉伸的 grid/flex 子项，
    // 不先收缩会把整列高度带进 computeMenuPosition，top 被钳到视口顶部。
    setStyleIfChanged(card, 'position', 'fixed', 'important')
    setStyleIfChanged(card, 'inset', 'auto', 'important')
    setStyleIfChanged(card, 'top', '0px', 'important')
    setStyleIfChanged(card, 'left', '0px', 'important')
    setStyleIfChanged(card, 'right', 'auto', 'important')
    setStyleIfChanged(card, 'bottom', 'auto', 'important')
    setStyleIfChanged(card, 'height', 'auto', 'important')
    setStyleIfChanged(card, 'block-size', 'auto', 'important')
    setStyleIfChanged(card, 'min-height', '0', 'important')
    setStyleIfChanged(card, 'max-height', `${hoverCardMaxHeight(window.innerHeight)}px`, 'important')
    setStyleIfChanged(card, 'overflow', 'auto', 'important')
    setStyleIfChanged(card, 'margin', '0', 'important')
    setStyleIfChanged(card, 'align-self', 'auto', 'important')
    setStyleIfChanged(card, 'justify-self', 'auto', 'important')
    setStyleIfChanged(card, 'place-self', 'auto', 'important')
    const position = computeMenuPosition(toRect(anchor), toRect(card), 'right', 'start', {
      width: window.innerWidth,
      height: window.innerHeight,
    })
    setStyleIfChanged(card, 'left', `${position.left}px`, 'important')
    setStyleIfChanged(card, 'top', `${position.top}px`, 'important')
    setStyleIfChanged(card, 'position-anchor', 'none', 'important')
    setStyleIfChanged(card, 'position-area', 'none', 'important')
    setStyleIfChanged(card, 'position-try-fallbacks', 'none', 'important')
    card.setAttribute(HOVER_CARD_POSITIONED_ATTRIBUTE, '')
  }

  const positionAll = (): void => {
    for (const menu of Array.from(document.querySelectorAll<HTMLElement>(MENU_PORTAL_SELECTOR))) {
      const side = (menu.dataset.anchorSide ?? 'bottom') as MenuSide
      if (!shouldForceMenuPosition(side, anchorPositioningSupported, mobile.matches)) continue
      resizeObserver?.observe(menu)
      positionMenu(menu)
    }
    // 手机端即使浏览器声称支持 anchor positioning，也强制 JS 定位模型菜单：
    // 部分浏览器 CSS.supports 通过但 anchor()/position-try 组合实际失效。
    if (!anchorPositioningSupported || mobile.matches) {
      for (const menu of Array.from(document.querySelectorAll<HTMLElement>('[data-model-menu]'))) {
        resizeObserver?.observe(menu)
        positionModelMenu(menu)
      }
      for (const popup of Array.from(document.querySelectorAll<HTMLElement>(ANCHORED_POPUP_SELECTOR))) {
        if (popup.hasAttribute('data-anchor-side')
          || popup.hasAttribute('data-model-menu')
          || popup.hasAttribute(HOVER_CARD_POSITIONED_ATTRIBUTE)
          || popup.hasAttribute('data-menu-backing')
          || popup.getAttribute('aria-modal') === 'true'
          || String(popup.className).includes('_compact')) continue
        if (getComputedStyle(popup).position !== 'fixed') continue
        const rect = popup.getBoundingClientRect()
        if (rect.width <= 2 || rect.height <= 2) continue
        resizeObserver?.observe(popup)
        positionAnchoredPopup(popup)
      }
    }
    if (anchorPositioningSupported) return
    for (const card of Array.from(document.querySelectorAll<HTMLElement>('[class*="_compact"][style*="position-anchor"]'))) {
      resizeObserver?.observe(card)
      positionHoverCard(card)
    }
  }

  const schedule = (): void => {
    if (raf !== 0) return
    raf = requestAnimationFrame(() => {
      raf = 0
      positionAll()
    })
  }

  const observer = new MutationObserver(schedule)
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['style', 'data-anchor-side', 'data-anchor-align', 'data-model-menu', 'role', 'aria-hidden', 'aria-expanded', 'aria-haspopup', 'aria-controls'],
  })
  window.addEventListener('scroll', schedule, true)
  window.addEventListener('resize', schedule)
  document.addEventListener('transitionend', schedule, true)
  document.addEventListener('animationend', schedule, true)
  document.addEventListener('pointerover', rememberPointerTarget, true)
  document.addEventListener('focusin', rememberPointerTarget, true)
  mobile.addEventListener('change', schedule)
  schedule()

  return () => {
    observer.disconnect()
    resizeObserver?.disconnect()
    if (raf !== 0) cancelAnimationFrame(raf)
    window.removeEventListener('scroll', schedule, true)
    window.removeEventListener('resize', schedule)
    document.removeEventListener('transitionend', schedule, true)
    document.removeEventListener('animationend', schedule, true)
    document.removeEventListener('pointerover', rememberPointerTarget, true)
    document.removeEventListener('focusin', rememberPointerTarget, true)
    mobile.removeEventListener('change', schedule)
    hoverCardStyle?.remove()
    for (const menu of Array.from(document.querySelectorAll<HTMLElement>(`[${POSITIONED_ATTRIBUTE}]`))) {
      clearMenuHeightLimit(menu)
      menu.style.removeProperty('position')
      menu.style.removeProperty('left')
      menu.style.removeProperty('top')
      menu.style.removeProperty('position-anchor')
      menu.removeAttribute(POSITIONED_ATTRIBUTE)
    }
    for (const menu of Array.from(document.querySelectorAll<HTMLElement>(`[${MODEL_MENU_POSITIONED_ATTRIBUTE}]`))) {
      clearMenuHeightLimit(menu)
      menu.style.removeProperty('position')
      menu.style.removeProperty('top')
      menu.style.removeProperty('left')
      menu.style.removeProperty('right')
      menu.style.removeProperty('bottom')
      menu.style.removeProperty('position-anchor')
      menu.style.removeProperty('position-area')
      menu.style.removeProperty('position-try-fallbacks')
      menu.style.removeProperty('align-self')
      menu.style.removeProperty('justify-self')
      menu.removeAttribute(MODEL_MENU_POSITIONED_ATTRIBUTE)
    }
    for (const popup of Array.from(document.querySelectorAll<HTMLElement>(`[${ANCHORED_POPUP_POSITIONED_ATTRIBUTE}]`))) {
      clearMenuHeightLimit(popup)
      popup.style.removeProperty('position')
      popup.style.removeProperty('left')
      popup.style.removeProperty('top')
      popup.style.removeProperty('right')
      popup.style.removeProperty('bottom')
      popup.style.removeProperty('position-anchor')
      popup.style.removeProperty('position-area')
      popup.style.removeProperty('position-try-fallbacks')
      popup.style.removeProperty('align-self')
      popup.style.removeProperty('justify-self')
      popup.removeAttribute(ANCHORED_POPUP_POSITIONED_ATTRIBUTE)
    }
    for (const card of Array.from(document.querySelectorAll<HTMLElement>(`[${HOVER_CARD_POSITIONED_ATTRIBUTE}]`))) {
      card.style.removeProperty('position')
      card.style.removeProperty('inset')
      card.style.removeProperty('height')
      card.style.removeProperty('block-size')
      card.style.removeProperty('min-height')
      card.style.removeProperty('max-height')
      card.style.removeProperty('overflow')
      card.style.removeProperty('margin')
      card.style.removeProperty('left')
      card.style.removeProperty('top')
      card.style.removeProperty('bottom')
      card.style.removeProperty('right')
      card.style.removeProperty('position-anchor')
      card.style.removeProperty('position-area')
      card.style.removeProperty('position-try-fallbacks')
      card.style.removeProperty('align-self')
      card.style.removeProperty('justify-self')
      card.style.removeProperty('place-self')
      card.removeAttribute(HOVER_CARD_POSITIONED_ATTRIBUTE)
    }
  }
}
