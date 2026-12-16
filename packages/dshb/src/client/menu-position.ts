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

export interface FittedMenuPosition extends MenuPosition {
  side: MenuSide
  /** 菜单自然高度超过可用空间时的滚动高度。 */
  maxHeight?: number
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

/**
 * 在锚点旁放置菜单，并保证放在视口内。
 *
 * 普通菜单等价于 {@link computeMenuPosition}；高菜单（例如预设列表）不能
 * 直接钳到视口顶部——那会脱离触发按钮并盖住整屏。此时选择上下可用空间
 * 更大的一侧，把 maxHeight 限制在该侧空间并让菜单内部滚动，菜单仍然贴着
 * 触发按钮。
 * @param anchor - 触发按钮的视口矩形。
 * @param menu - 菜单的视口矩形（应为未施加高度限制时的自然尺寸）。
 * @param side - 首选方向。
 * @param align - 与锚点的对齐方式。
 * @param viewport - 视口尺寸。
 * @param gap - 菜单与锚点间距。
 * @param margin - 视口边距。
 * @param maxHeightCap - 上游自身的 max-height（无限制传 Infinity）。
 * @returns 视口内位置、实际采用的方向及必要时的滚动高度。
 */
export function computeFittedMenuPosition(
  anchor: MenuRect,
  menu: MenuRect,
  side: MenuSide,
  align: MenuAlign,
  viewport: MenuViewport,
  gap = 8,
  margin = 8,
  maxHeightCap = Number.POSITIVE_INFINITY,
): FittedMenuPosition {
  if (side !== 'top' && side !== 'bottom') {
    const viewportCap = Math.max(0, viewport.height - margin * 2)
    const limit = Math.min(menu.height, viewportCap, maxHeightCap)
    const effectiveHeight = Math.max(0, limit)
    const fittedHeight = effectiveHeight < menu.height ? effectiveHeight : menu.height
    const position = computeMenuPosition(
      anchor,
      { ...menu, height: fittedHeight, bottom: menu.top + fittedHeight },
      side,
      align,
      viewport,
      gap,
      margin,
    )
    return {
      ...position,
      side,
      ...(effectiveHeight < menu.height ? { maxHeight: effectiveHeight } : {}),
    }
  }

  const above = anchor.top - margin - gap
  const below = viewport.height - margin - anchor.bottom - gap
  const preferredFits = side === 'bottom' ? menu.height <= below : menu.height <= above
  const fittedSide = preferredFits ? side : below >= above ? 'bottom' : 'top'
  const space = Math.max(0, fittedSide === 'bottom' ? below : above)
  const limit = Math.min(menu.height, space, maxHeightCap)
  const effectiveHeight = Math.max(0, limit)
  const left = align === 'end'
    ? anchor.right - menu.width
    : align === 'center'
      ? anchor.left + (anchor.width - menu.width) / 2
      : anchor.left
  const top = fittedSide === 'bottom'
    ? anchor.bottom + gap
    : anchor.top - gap - effectiveHeight
  return {
    left: Math.max(margin, Math.min(left, viewport.width - menu.width - margin)),
    top: Math.max(margin, Math.min(top, viewport.height - effectiveHeight - margin)),
    side: fittedSide,
    ...(effectiveHeight < menu.height ? { maxHeight: effectiveHeight } : {}),
  }
}
