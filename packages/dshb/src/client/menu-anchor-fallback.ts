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

export function installMenuAnchorFallback(): () => void {
  const anchorPositioningSupported = supportsAnchorPositioning()
  const anchors = new WeakMap<HTMLElement, HTMLElement>()
  let raf = 0

  const findAnchor = (menu: HTMLElement): HTMLElement | undefined => {
    const cached = anchors.get(menu)
    if (cached?.isConnected) return cached
    const name = menu.style.getPropertyValue('position-anchor').trim()
    if (!name) return undefined
    for (const element of Array.from(document.querySelectorAll<HTMLElement>('[style]'))) {
      if (element.style.getPropertyValue('anchor-name').trim() !== name) continue
      anchors.set(menu, element)
      return element
    }
    return undefined
  }

  const positionMenu = (menu: HTMLElement): void => {
    if (menu.getAttribute('aria-hidden') === 'true') return
    const anchor = findAnchor(menu)
    if (!anchor) return
    const target = anchor.matches('button') ? anchor : anchor.querySelector('button') ?? anchor
    const side = (menu.dataset.anchorSide ?? 'bottom') as MenuSide
    const align = (menu.dataset.anchorAlign ?? 'start') as MenuAlign
    const position = computeMenuPosition(toRect(target), toRect(menu), side, align, {
      width: window.innerWidth,
      height: window.innerHeight,
    })
    menu.style.position = 'fixed'
    menu.style.left = `${position.left}px`
    menu.style.top = `${position.top}px`
    menu.style.setProperty('position-anchor', 'none')
    menu.setAttribute(POSITIONED_ATTRIBUTE, '')
  }

  const positionAll = (): void => {
    for (const menu of Array.from(document.querySelectorAll<HTMLElement>('[role="menu"][data-anchor-side]'))) {
      const side = (menu.dataset.anchorSide ?? 'bottom') as MenuSide
      if (!shouldForceMenuPosition(side, anchorPositioningSupported)) continue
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
  observer.observe(document.body, { childList: true, subtree: true })
  window.addEventListener('scroll', schedule, true)
  window.addEventListener('resize', schedule)
  schedule()

  return () => {
    observer.disconnect()
    if (raf !== 0) cancelAnimationFrame(raf)
    window.removeEventListener('scroll', schedule, true)
    window.removeEventListener('resize', schedule)
    for (const menu of Array.from(document.querySelectorAll<HTMLElement>(`[${POSITIONED_ATTRIBUTE}]`))) {
      menu.style.removeProperty('position')
      menu.style.removeProperty('left')
      menu.style.removeProperty('top')
      menu.style.removeProperty('position-anchor')
      menu.removeAttribute(POSITIONED_ATTRIBUTE)
    }
  }
}
