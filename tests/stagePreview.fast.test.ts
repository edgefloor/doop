import { expect, it } from 'vitest'
import { parseStageEdge, stageEdge } from '../shared/stagePreview'

it('sizes overview images to the screen and limits density on phones', () => {
  expect(stageEdge(60, 1, 20)).toBe(64)
  expect(stageEdge(60, 2, 20)).toBe(128)
  expect(stageEdge(60, 3, 20)).toBe(128)
  expect(stageEdge(2000, 2, 1)).toBe(512)
})

it('shares a four-megapixel allowance across a dense view', () => {
  for (const count of [16, 20, 100, 400, 2000, 10000]) {
    const edge = stageEdge(500, 2, count)
    expect(edge ** 2 * count).toBeLessThanOrEqual(4 * 1024 * 1024)
    expect(parseStageEdge(String(edge))).toBe(edge)
  }
  expect(parseStageEdge('37')).toBeUndefined()
  expect(parseStageEdge(['128'])).toBeUndefined()
})
