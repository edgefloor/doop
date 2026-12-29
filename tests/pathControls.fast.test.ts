import { describe, expect, it } from 'vitest'
import { controlPosition, moveControl } from '../src/lib/pathControls'
import { IDENTITY, type Matrix } from '../src/lib/svgPath'

describe('path controls', () => {
  const corner = { x: 8, y: 1, handleIn: { x: -40, y: 0 }, handleOut: { x: 20, y: 0 } }
  const matrix: Matrix = [0, 2, -3, 0, 100, 200]
  it('uses the canvas axes for a constrained drag and a fractional step inside a turned, stretched path', () => {
    const moved = moveControl(corner, undefined, { x: 9, y: 4 }, matrix, true, false)
    expect(controlPosition(moved, matrix)).toEqual({ x: 106, y: 216 })
    const step = moveControl(moved, undefined, { x: 0, y: -0.1 }, matrix, false, false)
    expect(controlPosition(step, matrix)).toEqual({ x: 106, y: 215.9 })
    expect(step.handleIn).toEqual(corner.handleIn)
  })
  it('keeps the reach of a smooth asymmetric arm and snaps the visible tangent to 45°', () => {
    const moved = moveControl(corner, 'handleOut', { x: 39, y: 0 }, matrix, true, false)
    const end = controlPosition(moved, matrix, 'handleOut')
    expect(end.x - 97).toBeCloseTo(end.y - 216)
    expect(Math.hypot(moved.handleIn!.x, moved.handleIn!.y)).toBeCloseTo(40)
  })
  it('does not rejoin a broken tangent or invent a second arm on an open end', () => {
    const delta = { x: 10, y: 10 }
    const broken = moveControl(corner, 'handleIn', delta, IDENTITY, false, true)
    expect(broken.handleOut).toEqual(corner.handleOut)
    expect(moveControl(broken, 'handleOut', delta, IDENTITY, false, false).handleIn).toEqual(broken.handleIn)
    expect(
      moveControl({ ...corner, handleIn: undefined }, 'handleOut', delta, IDENTITY, false, false).handleIn,
    ).toBeUndefined()
  })
})
