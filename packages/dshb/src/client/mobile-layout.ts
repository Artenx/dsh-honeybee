export const MOBILE_QUERY = '(max-width: 1023px) and (any-pointer: coarse), (max-width: 767px) and (hover: none)'
export const UPSTREAM_DRAWER_QUERY = '(max-width: 767px)'

export function shouldUseMobileLayout(
  viewportWidth: number,
  hasCoarsePointer: boolean,
  canHover: boolean,
): boolean {
  return viewportWidth <= 1023 && (hasCoarsePointer || (viewportWidth <= 767 && !canHover))
}

export function shouldUseUpstreamDrawer(viewportWidth: number, stylesAvailable: boolean): boolean {
  return stylesAvailable && viewportWidth < 768
}
