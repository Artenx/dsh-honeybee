export interface MenuRect {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
}

export interface MenuViewport {
  width: number
  height: number
}

export type MenuSide = 'top' | 'bottom' | 'left' | 'right'
export type MenuAlign = 'start' | 'center' | 'end'

export interface MenuPosition {
  left: number
  top: number
}

export function shouldForceMenuPosition(
  side: MenuSide,
  supportsAnchorPositioning: boolean,
  forceAll = false,
): boolean {
  return forceAll || !supportsAnchorPositioning || side === 'top'
}

export function computeMenuPosition(
  anchor: MenuRect,
  menu: MenuRect,
  side: MenuSide,
  align: MenuAlign,
  viewport: MenuViewport,
  gap = 8,
  margin = 8,
): MenuPosition {
  let left = anchor.left
  let top = anchor.top

  if (side === 'top' || side === 'bottom') {
    top = side === 'top' ? anchor.top - menu.height - gap : anchor.bottom + gap
    left = align === 'end'
      ? anchor.right - menu.width
      : align === 'center'
        ? anchor.left + (anchor.width - menu.width) / 2
        : anchor.left
    if (top < margin) top = anchor.bottom + gap
    if (top + menu.height > viewport.height - margin) top = anchor.top - menu.height - gap
  } else {
    left = side === 'left' ? anchor.left - menu.width - gap : anchor.right + gap
    top = align === 'end'
      ? anchor.bottom - menu.height
      : align === 'center'
        ? anchor.top + (anchor.height - menu.height) / 2
        : anchor.top
    if (left < margin) left = anchor.right + gap
    if (left + menu.width > viewport.width - margin) left = anchor.left - menu.width - gap
  }

  return {
    left: Math.max(margin, Math.min(left, viewport.width - menu.width - margin)),
    top: Math.max(margin, Math.min(top, viewport.height - menu.height - margin)),
  }
}
