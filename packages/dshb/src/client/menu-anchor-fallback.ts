import { MOBILE_QUERY } from './mobile-layout.js'
import { computeMenuPosition, shouldForceMenuPosition, type MenuAlign, type MenuRect, type MenuSide } from './menu-position.js'

const POSITIONED_ATTRIBUTE = 'data-dshb-menu-positioned'
const HOVER_CARD_POSITIONED_ATTRIBUTE = 'data-dshb-hover-card-positioned'
const MODEL_MENU_POSITIONED_ATTRIBUTE = 'data-dshb-model-menu-positioned'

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

function setStyleIfChanged(element: HTMLElement, property: string, value: string): void {
  if (element.style.getPropertyValue(property) === value) return
  element.style.setProperty(property, value)
}

export function installMenuAnchorFallback(): () => void {
  const anchorPositioningSupported = supportsAnchorPositioning() && !isSafariBrowser()
  const hoverCardStyle = anchorPositioningSupported ? undefined : document.createElement('style')
  if (hoverCardStyle) {
    hoverCardStyle.textContent = '[class*="_compact"][class*="_card"]:not([data-dshb-hover-card-positioned]){visibility:hidden!important}[data-model-menu]{right:auto!important;bottom:auto!important}'
    document.head.appendChild(hoverCardStyle)
  }
  const mobile = window.matchMedia(MOBILE_QUERY)
  const anchors = new WeakMap<HTMLElement, HTMLElement>()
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
    setStyleIfChanged(menu, 'position', 'fixed')
    setStyleIfChanged(menu, 'top', '0px')
    setStyleIfChanged(menu, 'left', '0px')
    setStyleIfChanged(menu, 'right', 'auto')
    setStyleIfChanged(menu, 'bottom', 'auto')
    const position = computeMenuPosition(toRect(trigger), toRect(menu), 'top', 'end', {
      width: window.innerWidth,
      height: window.innerHeight,
    }, 8, 12)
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

  const positionHoverCard = (card: HTMLElement): void => {
    const anchor = findHoverCardAnchor(card)
    if (!anchor) return
    setStyleIfChanged(card, 'position', 'fixed')
    setStyleIfChanged(card, 'top', '0px')
    setStyleIfChanged(card, 'left', '0px')
    setStyleIfChanged(card, 'right', 'auto')
    setStyleIfChanged(card, 'bottom', 'auto')
    setStyleIfChanged(card, 'height', 'fit-content')
    setStyleIfChanged(card, 'max-height', `${Math.max(0, window.innerHeight - 16)}px`)
    setStyleIfChanged(card, 'overflow', 'auto')
    const position = computeMenuPosition(toRect(anchor), toRect(card), 'right', 'start', {
      width: window.innerWidth,
      height: window.innerHeight,
    })
    setStyleIfChanged(card, 'left', `${position.left}px`)
    setStyleIfChanged(card, 'top', `${position.top}px`)
    setStyleIfChanged(card, 'bottom', 'auto')
    setStyleIfChanged(card, 'right', 'auto')
    setStyleIfChanged(card, 'position-anchor', 'none')
    setStyleIfChanged(card, 'position-area', 'none')
    setStyleIfChanged(card, 'position-try-fallbacks', 'none')
    setStyleIfChanged(card, 'align-self', 'auto')
    setStyleIfChanged(card, 'justify-self', 'auto')
    setStyleIfChanged(card, 'place-self', 'auto')
    setStyleIfChanged(card, 'margin', '0')
    card.setAttribute(HOVER_CARD_POSITIONED_ATTRIBUTE, '')
  }

  const positionAll = (): void => {
    for (const menu of Array.from(document.querySelectorAll<HTMLElement>('[role="menu"][data-anchor-side]'))) {
      const side = (menu.dataset.anchorSide ?? 'bottom') as MenuSide
      if (!shouldForceMenuPosition(side, anchorPositioningSupported, mobile.matches)) continue
      resizeObserver?.observe(menu)
      positionMenu(menu)
    }
    if (anchorPositioningSupported) return
    for (const menu of Array.from(document.querySelectorAll<HTMLElement>('[data-model-menu]'))) {
      resizeObserver?.observe(menu)
      positionModelMenu(menu)
    }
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
      menu.style.removeProperty('position')
      menu.style.removeProperty('left')
      menu.style.removeProperty('top')
      menu.style.removeProperty('position-anchor')
      menu.removeAttribute(POSITIONED_ATTRIBUTE)
    }
    for (const menu of Array.from(document.querySelectorAll<HTMLElement>(`[${MODEL_MENU_POSITIONED_ATTRIBUTE}]`))) {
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
    for (const card of Array.from(document.querySelectorAll<HTMLElement>(`[${HOVER_CARD_POSITIONED_ATTRIBUTE}]`))) {
      card.style.removeProperty('position')
      card.style.removeProperty('inset')
      card.style.removeProperty('height')
      card.style.removeProperty('max-height')
      card.style.removeProperty('overflow')
      card.style.removeProperty('left')
      card.style.removeProperty('top')
      card.style.removeProperty('bottom')
      card.style.removeProperty('right')
      card.style.removeProperty('position-area')
      card.style.removeProperty('position-try-fallbacks')
      card.style.removeProperty('align-self')
      card.style.removeProperty('justify-self')
      card.removeAttribute(HOVER_CARD_POSITIONED_ATTRIBUTE)
    }
  }
}
