import { frameWorldPoint, rotatedBounds, rotateVector } from '../../shared/frameRotation'
import type { CanvasGuide } from '../../shared/types'
import type { ResizeHandle } from './elementResize'
import { MIN_FRAME_SIZE, movingEdges, keepAnchorTurned } from './frameResize'

/**
 * Alignment snapping: while a frame moves or resizes, its edges and centers
 * pull onto the matching edges/centers of the other frames on the canvas,
 * and onto the page's ruler guides. Pure math — the Stage draws the returned
 * guides, FrameView applies the snapped rect. Elements and drawings snap to
 * their frame, their sibling elements and the ruler guides through the same
 * tolerance.
 */

/* how close (in screen px) an edge must be before it locks on */
const SNAP_PX = 8

export interface SnapGuide {
  /** 'v': vertical line at x=`at` spanning `from`..`to` in y; 'h': the converse */
  axis: 'v' | 'h'
  at: number
  from: number
  to: number
}

export interface Rect {
  rotation?: number
  x: number
  y: number
  width: number
  height: number
}

interface Point {
  x: number
  y: number
}

/** A line something can snap onto, with the span it covers along the other
 *  axis (empty for a ruler guide: it crosses the whole canvas, so the drawn
 *  snap line only needs to cover the dragged rect). */
interface Target {
  at: number
  from: number
  to: number
}

/* start / center / end of a span */
const lines = (pos: number, size: number) => [pos, pos + size / 2, pos + size]
/* the one edge a resize drags, as an offset from the rect's start */
const edgeOffset = (edge: 'start' | 'end' | null, size: number) =>
  edge === 'start' ? [0] : edge === 'end' ? [size] : []

function frameTargets(others: readonly Rect[], key: 'x' | 'y'): Target[] {
  return others.flatMap((o) =>
    lines(o[key], key === 'x' ? o.width : o.height).map((at) =>
      key === 'x' ? { at, from: o.y, to: o.y + o.height } : { at, from: o.x, to: o.x + o.width },
    ),
  )
}

function guideTargets(guides: readonly CanvasGuide[], axis: 'v' | 'h'): Target[] {
  return guides.filter((g) => g.axis === axis).map((g) => ({ at: g.at, from: Infinity, to: -Infinity }))
}

function closest(ownOffsets: number[], base: number, targets: readonly Target[], tol: number) {
  let hit: { delta: number; target: Target } | null = null
  for (const target of targets) {
    for (const offset of ownOffsets) {
      const delta = target.at - (base + offset)
      if (Math.abs(delta) <= tol && (!hit || Math.abs(delta) < Math.abs(hit.delta))) hit = { delta, target }
    }
  }
  return hit
}

function boundsOf(rect: Rect) {
  return rect.rotation ? rotatedBounds(rect, rect.rotation) : rect
}

/** A turned edge has no single world x or y. Align the grip under the
 * pointer, then convert the correction back to local size changes. */
function snapTurnedGrip(rect: Rect, handle: ResizeHandle, keepRatio: boolean, xs: Target[], ys: Target[], tol: number) {
  const turn = rect.rotation!
  const edges = movingEdges(handle)
  const direction = (edge: typeof edges.x) => (edge === 'start' ? -1 : edge === 'end' ? 1 : 0)
  const sx = direction(edges.x)
  const sy = direction(edges.y)
  const grip = frameWorldPoint({ x: ((1 + sx) * rect.width) / 2, y: ((1 + sy) * rect.height) / 2 }, rect)
  let gx = closest([0], grip.x, xs, tol)
  let gy = closest([0], grip.y, ys, tol)
  const unchanged = { x: rect.x, y: rect.y, width: rect.width, height: rect.height, guides: [] as SnapGuide[] }
  if (!gx && !gy) return unchanged
  let width = rect.width
  let height = rect.height
  if (keepRatio || !sx || !sy) {
    // An edge or a proportional corner has only one degree of freedom.
    // Pick the reachable guide requiring the least travel along that line.
    const axis = rotateVector({ x: sx * width, y: sy * height }, turn)
    const tx = gx && Math.abs(axis.x) > 1e-8 ? gx.delta / axis.x : Infinity
    const ty = gy && Math.abs(axis.y) > 1e-8 ? gy.delta / axis.y : Infinity
    const t = Math.abs(tx) <= Math.abs(ty) ? tx : ty
    if (Math.abs(t) * Math.hypot(axis.x, axis.y) > tol) return unchanged
    if (t !== tx) gx = null
    if (t !== ty) gy = null
    if (sx || keepRatio) width *= 1 + t
    if (sy || keepRatio) height *= 1 + t
  } else {
    const delta = rotateVector({ x: gx?.delta ?? 0, y: gy?.delta ?? 0 }, -turn)
    width += sx * delta.x
    height += sy * delta.y
  }
  width = Math.round(width)
  height = Math.round(height)
  if (width < MIN_FRAME_SIZE || height < MIN_FRAME_SIZE) return unchanged
  const next = keepAnchorTurned(handle, rect, { x: rect.x, y: rect.y, width, height }, turn)
  const bounds = rotatedBounds(next, turn)
  return { ...next, guides: alignmentGuides(bounds, gx?.target, gy?.target) }
}

function alignmentGuides({ x, y, width, height }: Rect, vertical?: Target, horizontal?: Target) {
  const guides: SnapGuide[] = []
  if (vertical)
    guides.push({ axis: 'v', at: vertical.at, from: Math.min(y, vertical.from), to: Math.max(y + height, vertical.to) })
  if (horizontal)
    guides.push({
      axis: 'h',
      at: horizontal.at,
      from: Math.min(x, horizontal.from),
      to: Math.max(x + width, horizontal.to),
    })
  return guides
}

/** Snap a dragged rect against the other frames and the ruler guides.
 *  Moving considers the frame's start/center/end on both axes; resizing only
 *  the edges the handle drags (the right/bottom ones by default). `zoom`
 *  converts the screen-px tolerance to world units. */
export function snapFrame(
  mode: 'move' | 'resize',
  rect: Rect,
  others: readonly Rect[],
  zoom: number,
  guides: readonly CanvasGuide[] = [],
  handle: ResizeHandle = 'se',
  keepRatio = false,
): Rect & { guides: SnapGuide[] } {
  const tol = SNAP_PX / zoom
  const targets = others.map(boundsOf)
  const xTargets = [...frameTargets(targets, 'x'), ...guideTargets(guides, 'v')]
  const yTargets = [...frameTargets(targets, 'y'), ...guideTargets(guides, 'h')]
  if (rect.rotation && mode === 'resize') return snapTurnedGrip(rect, handle, keepRatio, xTargets, yTargets, tol)
  const bounds = boundsOf(rect)
  let { x, y, width, height } = bounds
  const edges = movingEdges(handle)
  let gx = closest(mode === 'move' ? lines(0, width) : edgeOffset(edges.x, width), x, xTargets, tol)
  let gy = closest(mode === 'move' ? lines(0, height) : edgeOffset(edges.y, height), y, yTargets, tol)
  if (mode === 'move') {
    if (gx) x += gx.delta
    if (gy) y += gy.delta
  } else {
    /* a snap that would shrink past the minimum loses to the clamp; a
       start edge that snaps carries the position with it */
    const w = edges.x === 'start' ? width - (gx?.delta ?? 0) : width + (gx?.delta ?? 0)
    if (gx && w >= MIN_FRAME_SIZE) {
      if (edges.x === 'start') x += gx.delta
      width = w
    } else gx = null
    const h = edges.y === 'start' ? height - (gy?.delta ?? 0) : height + (gy?.delta ?? 0)
    if (gy && h >= MIN_FRAME_SIZE) {
      if (edges.y === 'start') y += gy.delta
      height = h
    } else gy = null
  }
  const shown = alignmentGuides({ x, y, width, height }, gx?.target, gy?.target)
  // Only the translation belongs in the model. The projected width and
  // height are for hit testing and drawing the guides.
  if (rect.rotation)
    return {
      x: rect.x + (x - bounds.x),
      y: rect.y + (y - bounds.y),
      width: rect.width,
      height: rect.height,
      guides: shown,
    }
  return { x, y, width, height, guides: shown }
}

/** How far `value` has to travel to land on the nearest guide of `axis`
 *  within the snap tolerance, or 0 when none is that close. */
export function guideDelta(value: number, guides: readonly CanvasGuide[], axis: 'v' | 'h', zoom: number): number {
  const hit = closest([0], value, guideTargets(guides, axis), SNAP_PX / zoom)
  return hit?.delta ?? 0
}

/** A point pulled onto the nearest vertical and horizontal guides — where a
 *  drawing tool starts, ends or places an anchor. */
export function snapPointToGuides(point: Point, guides: readonly CanvasGuide[], zoom: number): Point {
  return {
    x: point.x + guideDelta(point.x, guides, 'v', zoom),
    y: point.y + guideDelta(point.y, guides, 'h', zoom),
  }
}
