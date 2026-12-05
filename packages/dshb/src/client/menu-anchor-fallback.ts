import { MOBILE_QUERY } from './mobile-layout.js'
import { computeMenuPosition, shouldForceMenuPosition, type MenuAlign, type MenuRect, type MenuSide } from './menu-position.js'

const POSITIONED_ATTRIBUTE = 'data-dshb-menu-positioned'

function supportsAnchorPositioning(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' &&
    CSS.supports('anchor-name: --dshb-test') &&
    CSS.supports('position-anchor: --dshb-test') &&
    CSS.supports('top: anchor(top)')
}

function toRect(element: Element): MenuRect {
  const rect = element.getBoundingClientRect()
  return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height }
}

function setStyleIfChanged(element: HTMLElement, property: string, value: string): void {
  if (element.style.getPropertyValue(property) === value) return
  element.style.setProperty(property, value)
}

export function installMenuAnchorFallback(): () => void {
  const anchorPositioningSupported = supportsAnchorPositioning()
  const mobile = window.matchMedia(MOBILE_QUERY)
  const anchors = new WeakMap<HTMLElement, HTMLElement>()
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

  const positionMenu = (menu: HTMLElement): void => {
    if (menu.getAttribute('aria-hidden') === 'true') return
    const side = (menu.dataset.anchorSide ?? 'bottom') as MenuSide
    const anchor = findAnchor(menu, side)
    if (!anchor) return
    const target = anchor.matches('button') ? anchor : anchor.querySelector('button') ?? anchor
    const align = (menu.dataset.anchorAlign ?? 'start') as MenuAlign
    const position = computeMenuPosition(toRect(target), toRect(menu), side, align, {
      width: window.innerWidth,
      height: window.innerHeight,
    })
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

  const positionAll = (): void => {
    for (const menu of Array.from(document.querySelectorAll<HTMLElement>('[role="menu"][data-anchor-side]'))) {
      const side = (menu.dataset.anchorSide ?? 'bottom') as MenuSide
      if (!shouldForceMenuPosition(side, anchorPositioningSupported, mobile.matches)) continue
      resizeObserver?.observe(menu)
      positionMenu(menu)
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
    attributeFilter: ['style', 'data-anchor-side', 'data-anchor-align', 'role', 'aria-hidden', 'aria-expanded', 'aria-haspopup', 'aria-controls'],
  })
  window.addEventListener('scroll', schedule, true)
  window.addEventListener('resize', schedule)
  document.addEventListener('transitionend', schedule, true)
  document.addEventListener('animationend', schedule, true)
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
    mobile.removeEventListener('change', schedule)
    for (const menu of Array.from(document.querySelectorAll<HTMLElement>(`[${POSITIONED_ATTRIBUTE}]`))) {
      menu.style.removeProperty('position')
      menu.style.removeProperty('left')
      menu.style.removeProperty('top')
      menu.style.removeProperty('position-anchor')
      menu.removeAttribute(POSITIONED_ATTRIBUTE)
    }
  }
}
