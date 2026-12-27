/* Fitting world boxes into the part of the stage nothing covers. The stage
   spans the whole window, but the top bar and the floating panels sit over
   its edges; a fit measured against the full stage centres the selection
   under them. The insets say how far in from each edge the open canvas
   begins. */

export interface StageInsets {
  top: number
  right: number
  bottom: number
  left: number
}

export const NO_INSETS: StageInsets = { top: 0, right: 0, bottom: 0, left: 0 }

export interface WorldBox {
  x: number
  y: number
  width: number
  height: number
}

/** the room the fitted box keeps from the visible area's edges, in screen px */
export const FIT_PAD = 80

// Keep enough of a narrow editing area for the design when panels open.
function fitPadding(stage: { width: number }, insets: StageInsets) {
  const openWidth = stage.width - insets.left - insets.right
  // Preserve span's full-width fallback for a completely obstructed stage.
  return openWidth <= FIT_PAD * 2 ? FIT_PAD : Math.min(FIT_PAD, openWidth / 7)
}

/** the room left between two insets along one axis: where it starts and how
 *  long it is. A window too narrow for the panels falls back to the whole
 *  axis rather than fitting into nothing. */
function span(size: number, start: number, end: number, pad: number): { from: number; length: number } {
  const length = size - start - end
  return length > pad * 2 ? { from: start, length } : { from: 0, length: size }
}

/** the camera that fits `box` into the stage's uncovered area, centred there,
 *  with its zoom clamped to `limits` */
export function fitBox(
  box: WorldBox,
  stage: { width: number; height: number },
  insets: StageInsets,
  limits: { min: number; max: number },
  pad = fitPadding(stage, insets),
): { x: number; y: number; zoom: number } {
  const across = span(stage.width, insets.left, insets.right, pad)
  const down = span(stage.height, insets.top, insets.bottom, pad)
  const fits = Math.min(
    (across.length - pad * 2) / Math.max(1, box.width),
    (down.length - pad * 2) / Math.max(1, box.height),
  )
  const zoom = Math.min(limits.max, Math.max(limits.min, fits))
  return {
    x: across.from + (across.length - box.width * zoom) / 2 - box.x * zoom,
    y: down.from + (down.length - box.height * zoom) / 2 - box.y * zoom,
    zoom,
  }
}

/** For a long column, fit the width and show the start instead of shrinking
 * the whole page into an overview. Compact pages still use the normal fit. */
export function fitColumnStart(
  box: WorldBox,
  stage: { width: number; height: number },
  insets: StageInsets,
  limits: { min: number; max: number },
  pad = fitPadding(stage, insets),
) {
  const across = span(stage.width, insets.left, insets.right, pad)
  const down = span(stage.height, insets.top, insets.bottom, pad)
  const zoom = Math.min(limits.max, Math.max(limits.min, (across.length - pad * 2) / Math.max(1, box.width)))
  // A short landscape window can make even a slide span several screen
  // heights. Only anchor to the top when the content itself is a long column.
  if (box.height <= box.width * 2 || box.height * zoom <= down.length * 2) return null
  return {
    x: across.from + (across.length - box.width * zoom) / 2 - box.x * zoom,
    y: down.from + Math.min(pad, down.length / 4) - box.y * zoom,
    zoom,
  }
}
