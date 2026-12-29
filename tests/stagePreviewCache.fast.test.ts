import { expect, it } from 'vitest'
import { StagePreviewCache } from '../src/lib/stagePreviewCache'

const image = (size: number) => ({ naturalWidth: size, naturalHeight: size }) as HTMLImageElement

it.each([
  [128, 1024 * 1024],
  [1440, 100],
])('bounds bytes and pixels and evicts the least recently seen first (%i px, %i bytes)', (size, bytes) => {
  const cache = new StagePreviewCache()
  const tile = image(size)
  cache.put('a', tile, bytes)
  cache.put('b', tile, bytes)
  cache.put('b', tile, bytes)
  expect(cache.get('a')).toBe(tile)
  cache.put('c', tile, bytes)
  expect(cache.get('b')).toBeUndefined()
  cache.put('large', image(2100), 1024)
  expect(cache.get('large')).toBeUndefined()
  expect(cache.get('c')).toBe(tile)
  expect(cache.get('a')).toBe(tile)
})

it('bounds the number of tiny previews too', () => {
  const cache = new StagePreviewCache()
  const tiny = image(16)
  for (let i = 0; i <= 256; i++) cache.put(String(i), tiny, 50)
  expect(cache.get('0')).toBeUndefined()
  expect(cache.get('1')).toBe(tiny)
})
