import { expect, it } from 'vitest'
import { parseStageEdge, stageEdges, stageScale, STAGE_PIXELS } from '../shared/stagePreview'

const square = (width: number) => ({ width, height: width })

it('matches phone density and permits high-resolution renders of small artboards', () => {
  expect(stageEdges([square(60)], 1)).toEqual([64])
  expect(stageEdges([square(60)], 2)).toEqual([128])
  expect(stageEdges([square(60)], 3)).toEqual([256])
  expect(stageScale(square(60), 256)).toBe(3)
  expect(stageScale(square(4000), 4096)).toBe(2048 / 4000)
  expect(stageEdges([{ width: 1440, height: 6000 }], 0.8)).toEqual([4096])
})

it('budgets by projected area, including portrait and landscape aspect ratios', () => {
  const frames = [{ width: 1440, height: 900 }, ...Array(100).fill(square(50))]
  expect(stageEdges(frames, 1)[0]).toBe(1536)
  expect(
    stageEdges(
      [
        { width: 390, height: 844 },
        { width: 844, height: 390 },
      ],
      2,
    ),
  ).toEqual([2048, 2048])
  expect(stageEdges(Array(20).fill({ width: 432, height: 802 }), 0.3)).toEqual(Array(20).fill(256))
})

it('shares a four-megapixel allowance across a dense view', () => {
  for (const count of [16, 20, 100, 400, 2000, 10000]) {
    const frames = Array.from({ length: count }, (_, i) => ({ width: i % 2 ? 500 : 3000, height: 500 }))
    const edges = stageEdges(frames, 2)
    const total = edges.reduce((sum, edge, i) => sum + edge * Math.ceil((edge * 500) / frames[i]!.width), 0)
    expect(total).toBeLessThanOrEqual(STAGE_PIXELS)
    for (const edge of new Set(edges)) expect(parseStageEdge(String(edge))).toBe(edge)
  }
  expect(parseStageEdge('37')).toBeUndefined()
  expect(parseStageEdge(['128'])).toBeUndefined()
})
