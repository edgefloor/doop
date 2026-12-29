import type { PathPoint, Point } from './drawing'
import { nearestT, segmentVectors, pointOnSegment, transformSubpaths, type Matrix } from './svgPath'

/** Move a point on the segment by a path-local delta, keeping both anchors fixed. */
export function bendSegment(from: PathPoint, to: PathPoint, t: number, delta: Point): [PathPoint, PathPoint] {
  if (!(t > 0 && t < 1) || (delta.x === 0 && delta.y === 0)) return [from, to]
  if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) return [from, to]
  const [out, into] = segmentVectors(from, to)
  if (from.x === to.x && from.y === to.y && !out.x && !out.y && !into.x && !into.y) return [from, to]

  // Moving the controls by a and b times the same vector gives the smallest
  // total squared handle motion. Bound the gain near a fixed anchor, where
  // both Bézier weights vanish and an exact solution would run away.
  const u = 1 - t
  const a = 3 * u * u * t
  const b = 3 * u * t * t
  const maxGain = 8
  const divisor = Math.max(a * a + b * b, 1 / (maxGain * maxGain))
  const move = (handle: Point, weight: number) => ({
    x: handle.x + (weight / divisor) * delta.x,
    y: handle.y + (weight / divisor) * delta.y,
  })
  return [
    { ...from, handleOut: move(out, a) },
    { ...to, handleIn: move(into, b) },
  ]
}

/** Project in world space so non-uniform scale and skew preserve the visual hit. */
export function segmentTarget(
  from: PathPoint,
  to: PathPoint,
  matrix: Matrix,
  world: Point,
): { t: number; point: Point } {
  const points = transformSubpaths([{ points: [from, to], closed: false }], matrix)[0]!.points
  const start = points[0]!
  const end = points[1]!
  const { t } = nearestT(start, end, world)
  return { t, point: pointOnSegment(start, end, t) }
}
