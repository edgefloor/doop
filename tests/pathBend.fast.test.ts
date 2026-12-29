import { describe, expect, it } from 'vitest'
import type { Point } from '../src/lib/drawing'
import { bendSegment, segmentTarget } from '../src/lib/pathBend'
import { apply, IDENTITY, pointOnSegment, type Matrix } from '../src/lib/svgPath'

function expectPoint(actual: Point, expected: Point) {
  expect(actual.x).toBeCloseTo(expected.x, 7)
  expect(actual.y).toBeCloseTo(expected.y, 7)
}

describe('bendSegment', () => {
  const from = { x: 10, y: 20, handleIn: { x: -9, y: 8 } }
  const to = { x: 130, y: 80, handleOut: { x: 30, y: 12 } }

  it('keeps linear timing when bending a straight segment off centre', () => {
    const [start, end] = bendSegment(from, to, 0.25, { x: 5, y: -30 })
    expectPoint(pointOnSegment(start, end, 0.25), { x: 45, y: 5 })
    expect(start).toMatchObject(from)
    expect(end).toMatchObject(to)
    expect(start.handleOut!.x - 40).toBeGreaterThan(end.handleIn!.x + 40)
    expect(from).not.toHaveProperty('handleOut')
    expect(to).not.toHaveProperty('handleIn')
  })

  it('moves both controls equally at the midpoint, including for collinear drags', () => {
    const [start, end] = bendSegment(from, to, 0.5, { x: -12, y: -6 })
    expectPoint(start.handleOut!, { x: 24, y: 12 })
    expectPoint(end.handleIn!, { x: -56, y: -28 })
    expectPoint(pointOnSegment(start, end, 0.5), { x: 58, y: 44 })
  })

  it('preserves the other sides of mirrored pen handles and existing independent handles', () => {
    const a = { ...from, handle: { x: 40, y: 70 }, handleOut: { x: 25, y: 5 } }
    const b = { x: 130, y: 80, handle: { x: 20, y: 45 } }
    const before = pointOnSegment(a, b, 0.7)
    const [start, end] = bendSegment(a, b, 0.7, { x: -11, y: 27 })
    expectPoint(pointOnSegment(start, end, 0.7), { x: before.x - 11, y: before.y + 27 })
    expectPoint(pointOnSegment(to, start, 0.3), pointOnSegment(to, a, 0.3))
    expectPoint(pointOnSegment(end, from, 0.3), pointOnSegment(b, from, 0.3))
  })

  it('bends a one-sided cubic without introducing a jump at the missing handle', () => {
    const a = { ...from, handleOut: { x: 65, y: 0 } }
    const before = pointOnSegment(a, to, 0.2)
    const [start, end] = bendSegment(a, to, 0.2, { x: 0, y: 32 })
    expectPoint(pointOnSegment(start, end, 0.2), { x: before.x, y: before.y + 32 })
    expect(end.handleIn!.x).toBe(0)
  })

  it('leaves zero motion, fixed endpoints and a collapsed segment alone', () => {
    expect(bendSegment(from, to, 0.5, { x: 0, y: 0 })).toEqual([from, to])
    for (const t of [0, 1, NaN]) expect(bendSegment(from, to, t, { x: 4, y: 8 })).toEqual([from, to])
    expect(bendSegment(from, { x: 10, y: 20 }, 0.5, { x: 4, y: 8 })).toEqual([from, { x: 10, y: 20 }])
  })

  it('bounds handle motion close to either fixed endpoint', () => {
    for (const t of [1e-10, 0.01, 0.99, 1 - 1e-10]) {
      const [start, end] = bendSegment(from, to, t, { x: 0, y: 10 })
      expect(Math.hypot(start.handleOut!.y - 20, end.handleIn!.y + 20)).toBeLessThanOrEqual(80)
    }
  })
})

describe('segmentTarget', () => {
  it('projects onto a skewed line in world space and clamps outside the segment', () => {
    const from = { x: 0, y: 0 }
    const to = { x: 10, y: 10 }
    const matrix: Matrix = [2, 0, 1, 1, 4, -7]
    const target = segmentTarget(from, to, matrix, { x: 14, y: 3 })
    expect(target.t).toBeCloseTo(0.4, 9)
    expectPoint(target.point, { x: 16, y: -3 })
    expect(segmentTarget(from, to, matrix, { x: 100, y: 100 })).toEqual({ t: 1, point: { x: 34, y: 3 } })
  })

  it('targets a transformed curve and follows a local drag at that parameter', () => {
    const from = { x: 0, y: 0, handleOut: { x: 0, y: 100 } }
    const to = { x: 100, y: 0, handleIn: { x: 0, y: 100 } }
    const matrix: Matrix = [0, -2, 3, 1, 10, -5]
    // At halfway the local tangent is horizontal, hence vertical after this transform.
    const { t, point } = segmentTarget(from, to, matrix, { x: 240, y: -30 })
    expect(t).toBeCloseTo(0.5, 9)
    expectPoint(point, { x: 235, y: -30 })
    const [start, end] = bendSegment(from, to, t, { x: 3, y: -5 })
    expectPoint(apply(matrix, pointOnSegment(start, end, t)), { x: 220, y: -41 })
  })

  it('keeps the nonlinear timing of a collinear cubic', () => {
    const from = { x: 0, y: 0 }
    const to = { x: 80, y: 0, handleIn: { x: -80, y: 0 } }
    // With both controls on the first anchor, x(t) = 80 t³.
    const { t, point } = segmentTarget(from, to, IDENTITY, { x: 10, y: 4 })
    expect(t).toBeCloseTo(0.5, 9)
    expectPoint(point, { x: 10, y: 0 })
    const [start, end] = bendSegment(from, to, t, { x: 0, y: 13 })
    expectPoint(pointOnSegment(start, end, t), { x: 10, y: 13 })
  })

  it('finds the nearer branch of a folded cubic even close to the other endpoint', () => {
    const from = { x: 0, y: 0, handleOut: { x: 1000, y: 60 } }
    const to = { x: 1, y: 0, handleIn: { x: -1000, y: 60 } }
    const world = pointOnSegment(from, to, 0.985)
    const target = segmentTarget(from, to, IDENTITY, world)
    expect(target.t).toBeCloseTo(0.985, 9)
    expectPoint(target.point, world)
  })

  it('keeps a loop with coincident anchors editable but handles a singular transform', () => {
    const from = { x: 0, y: 0, handleOut: { x: 50, y: 100 } }
    const to = { x: 0, y: 0, handleIn: { x: -50, y: 100 } }
    const { t } = segmentTarget(from, to, IDENTITY, { x: 0, y: 75 })
    const [start, end] = bendSegment(from, to, t, { x: 20, y: -9 })
    expectPoint(pointOnSegment(start, end, t), { x: 20, y: 66 })
    expect(segmentTarget(from, to, [0, 0, 0, 0, 8, 9], { x: 3, y: 4 })).toEqual({ t: 0, point: { x: 8, y: 9 } })
  })
})
