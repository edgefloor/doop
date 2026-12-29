import type { PathPoint, Point } from './drawing'
import { apply, type Matrix } from './svgPath'

export type Handle = 'handleIn' | 'handleOut'

export function controlPosition(point: PathPoint, matrix: Matrix, handle?: Handle): Point {
  const offset = handle && point[handle]
  return apply(matrix, offset ? { x: point.x + offset.x, y: point.y + offset.y } : point)
}

/** A drag or an arrow step is measured along the canvas axes, even inside a
 *  rotated frame or a stretched SVG. Translation never applies to a vector. */
export function localDelta({ x, y }: Point, [a, b, c, d]: Matrix): Point {
  const determinant = a * d - b * c
  return { x: (d * x - c * y) / determinant, y: (a * y - b * x) / determinant }
}

export function constrainedVector(dx: number, dy: number): Point {
  const step = Math.round(Math.atan2(dy, dx) / (Math.PI / 4))
  const length = Math.hypot(dx, dy)
  // Keep the axes exact, even when the path's bounds round out to whole pixels.
  if (step % 4 === 0) return { x: Math.sign(dx) * length, y: 0 }
  if (step % 2 === 0) return { x: 0, y: Math.sign(dy) * length }
  const side = length / Math.SQRT2
  return { x: Math.sign(dx) * side, y: Math.sign(dy) * side }
}

export function axisLock(delta: Point): Point {
  return Math.abs(delta.x) >= Math.abs(delta.y) ? { x: delta.x, y: 0 } : { x: 0, y: delta.y }
}

export function moveControl(
  point: PathPoint,
  handle: Handle | undefined,
  delta: Point,
  matrix: Matrix,
  constrain: boolean,
  independent: boolean,
): PathPoint {
  if (!handle) {
    const shift = localDelta(constrain ? axisLock(delta) : delta, matrix)
    return { ...point, x: point.x + shift.x, y: point.y + shift.y }
  }
  const original = point[handle]
  if (!original) return point
  const at = controlPosition(point, matrix)
  const tip = controlPosition(point, matrix, handle)
  const x = tip.x - at.x + delta.x
  const y = tip.y - at.y + delta.y
  const vector = localDelta(constrain ? constrainedVector(x, y) : { x, y }, matrix)
  const changed = { ...point, [handle]: vector }
  const other = handle === 'handleIn' ? 'handleOut' : 'handleIn'
  const opposite = point[other]
  if (independent || !opposite) return changed
  // Only collinear, opposing tangents are linked. A split or hand-shaped
  // curve may have unequal arms: turning one must preserve the other's reach.
  const length = Math.hypot(original.x, original.y)
  const reach = Math.hypot(opposite.x, opposite.y)
  const cross = original.x * opposite.y - original.y * opposite.x
  if (original.x * opposite.x + original.y * opposite.y >= 0 || Math.abs(cross) > 0.02 * (length + reach))
    return changed
  const nextLength = Math.hypot(vector.x, vector.y)
  if (Math.abs(length - reach) < 0.02) changed[other] = { x: -vector.x, y: -vector.y }
  else if (nextLength) changed[other] = { x: (-vector.x * reach) / nextLength, y: (-vector.y * reach) / nextLength }
  return changed
}
